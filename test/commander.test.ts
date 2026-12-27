import { describe, expect, it } from "vitest";
import { AiDirector } from "../shared/ai";
import { buildMap } from "../shared/map-build";
import { sketch } from "../shared/maps/sketch";
import { angleDelta, distance2d, seededRandom } from "../shared/math";
import { MAX_MESSAGE_BYTES, MAX_ORDERS, type Mode, NOBODY, ORDERS, parseClientMessage } from "../shared/protocol";
import { Life } from "../shared/soldier";
import { World } from "../shared/world";

const field = (foe = { x: -110, z: -110 }) =>
  buildMap(sketch({
    name: "Test", biome: "desert", hour: 12, size: 240, relief: 20, water: null, height: () => 5,
    zones: [{ ...foe, radius: 1, count: 1 }],
    spawns: [{ x: 0, z: 40, yaw: 0 }, { x: 0, z: -80, yaw: 3.1 }],
    vehicles: [{ kind: "jeep", x: 10, z: 30, yaw: 0, team: 0 }],
  }));

function setup(mode: Mode = "coop", commanders = true) {
  const w = new World(mode, seededRandom(5), field(), false, undefined, "normal", commanders);
  w.addPlayer(1, "A");
  const ai = new AiDirector(w.map, seededRandom(7));
  const run = (seconds: number) => {
    for (let i = 0; i < seconds * 30; i++) {
      if (i % 3 === 0) w.setAiInputs(1, ai.think(0.1, w.roster(), w.rows(), w.orderRows(1), w.fleet.rows(), [], [0], [], w.arms().guns, w.playerList()));
      w.step();
    }
  };
  return { w, run, squad: w.soldiers.filter((s) => s.team === 0) };
}
/** The squad someone commands, or null. */
const commands = (w: World, id: number) => {
  const { commands, leads } = w.playerList().find((p) => p.id === id)!;
  expect(leads).toHaveLength(commands ? 1 : 0);
  return leads[0] ?? null;
};

describe("commanding from above", () => {
  it("leaves all four soldiers to AI, who stay put until they are sent somewhere", () => {
    const { w, run, squad } = setup();
    expect(w.command(1, true)).toBe(true);
    const start = squad.map((s) => ({ x: s.body.x, z: s.body.z }));
    run(4);
    expect(commands(w, 1)).toBe(0);
    expect(w.ownState(1)).toBeNull();
    expect(squad.every((s) => s.controller === NOBODY && s.order.kind === "hold")).toBe(true);
    squad.forEach((s, i) => expect(distance2d(s.body, start[i])).toBeLessThan(4));
    squad.forEach((s, i) => {
      w.setPath(1, s.id, [{ x: -20 + i * 3, y: 5, z: 10 }]);
      w.setFacing(1, { x: 100, z: 10 }, s.id);
    });
    run(12);
    squad.forEach((s, i) => {
      expect(distance2d(s.body, { x: -20 + i * 3, z: 10 })).toBeLessThan(2.5);
      expect(Math.abs(angleDelta(s.body.yaw, -Math.PI / 2))).toBeLessThan(0.3);
    });
  });

  it("goes back to one of them, whose order then waits", () => {
    const { w, squad } = setup();
    w.command(1, true);
    w.step();
    expect(w.switchSoldier(1, squad[2].id)).toBe(true);
    expect([commands(w, 1), w.ownState(1)?.id]).toEqual([null, squad[2].id]);
    w.command(1, true);
    expect(w.command(1, false)).toBe(true);
    expect(w.ownState(1)).not.toBeNull();
  });

  it("is refused when the host turned it off", () => {
    const { w } = setup("coop", false);
    expect(w.command(1, true)).toBe(false);
    expect([commands(w, 1), w.ownState(1) !== null]).toEqual([null, true]);
  });

  it("allows one commander per squad, beside people who keep their soldiers", () => {
    const { w, squad } = setup();
    w.addPlayer(2, "B");
    expect([w.command(1, true), w.command(2, true)]).toEqual([true, false]);
    const theirs = squad.find((s) => s.controller === 2)!;
    w.setPath(1, theirs.id, [{ x: 0, y: 5, z: 0 }]);
    expect(theirs.order.kind).not.toBe("go");
    w.removePlayer(1);
    expect(w.command(2, true)).toBe(true);
  });

  it.each(["coop", "versus"] as const)("obeys nobody from another squad or side in %s", (mode) => {
    const { w } = setup(mode);
    w.addPlayer(2, "B", null, true);
    w.addPlayer(3, "C", mode === "versus" ? 1 : null, mode === "coop");
    w.command(1, true);
    w.step();
    const mine = (s: (typeof w.soldiers)[number]) => s.team === 0 && s.squad === commands(w, 1);
    const before = w.soldiers.map((s) => s.order);
    for (const { id } of w.soldiers.filter((s) => !mine(s))) {
      w.setPath(1, id, [{ x: 0, y: 5, z: 0 }]);
      w.placeMark(1, { x: 0, y: 5, z: 0 }, id);
      w.setOrder(1, "hold", id);
      w.setFacing(1, { x: 3, z: 3 }, id);
    }
    w.placeMark(1, { x: 0, y: 5, z: 0 }, null);
    for (const s of w.soldiers) {
      if (mine(s)) expect(ORDERS.indexOf(s.order.kind)).toBe(ORDERS.indexOf("go"));
      else expect(s.order).toBe(before[s.id]);
    }
  });

  it("goes on in the next round, and keeps the score of the squad", () => {
    const { w } = setup();
    w.command(1, true);
    const foe = w.soldiers.find((s) => s.team === 1)!;
    w.explode({ ...foe.body }, w.soldiers[0]);
    expect(w.playerList()[0].kills).toBe(1);
    for (let i = 0; i < 400 && w.round === 1; i++) w.step();
    w.step();
    expect(w.round).toBe(2);
    expect(commands(w, 1)).toBe(0);
    expect(w.soldiers.every((s) => s.controller === NOBODY)).toBe(true);
  });

  it("tells commanders nothing from further off because they look there", () => {
    const { w, squad } = setup("versus");
    w.addPlayer(2, "B", 1);
    w.command(1, true);
    w.setLook(1, { x: 0, z: -110 });
    const eye = w.viewpoint(1);
    expect(Math.min(...squad.map((s) => distance2d(s.body, eye)))).toBeLessThanOrEqual(60.01);
    for (const s of w.soldiers) if (s.team === 1) s.body.x = 0;
    w.step();
    const foes = w.rows(w.viewOf(1)).filter((r) => w.soldiers[r[0]].team === 1 && r[7] === Life.Active);
    for (const r of foes) if (r[21] === 0) expect([r[1], r[3]]).toEqual([0, 0]);
    expect(w.viewOf(1)).toBe(0);
  });

  it("takes many orders at once, and none if one of them is bad", () => {
    const list = [{ t: "path", to: 1, stops: [{ x: 1, y: 2, z: 3 }], fast: true }, { t: "face", x: 1, z: 2, to: 1 }, { t: "order", order: "hold", to: 2 }];
    const parse = (list: unknown) => parseClientMessage(JSON.stringify({ t: "orders", list }));
    expect(parse(list)).toEqual({ t: "orders", list });
    for (const bad of [[], {}, [...list, { t: "switch", id: 1 }], [{ t: "orders", list }], Array(MAX_ORDERS + 1).fill(list[1])]) expect(parse(bad)).toBeNull();
    const stops = Array(12).fill({ x: -239.99, y: 100.01, z: -239.99 });
    expect(JSON.stringify({ t: "orders", list: Array(MAX_ORDERS / 2).fill([{ t: "path", to: 115, stops, fast: false }, list[1]]).flat() }).length).toBeLessThan(MAX_MESSAGE_BYTES);
  });

  it("checks what clients send", () => {
    expect(parseClientMessage('{"t":"command","on":true}')).toEqual({ t: "command", on: true });
    expect(parseClientMessage('{"t":"look","x":1,"z":-2}')).toEqual({ t: "look", x: 1, z: -2 });
    for (const bad of ['{"t":"command","on":1}', '{"t":"command"}', '{"t":"look","x":1}', '{"t":"look","x":1e9,"z":0}']) expect(parseClientMessage(bad)).toBeNull();
  });
});
