import { describe, expect, it } from "vitest";
import { AiDirector } from "../shared/ai";
import { VehicleStatus } from "../shared/fleet";
import { hasLineOfSight, type GameMap } from "../shared/map";
import { buildMap } from "../shared/map-build";
import { BUILT_IN, sandboxMap } from "../shared/maps";
import { distance2d, seededRandom } from "../shared/math";
import { parseClientMessage } from "../shared/protocol";
import { PROP_KINDS, Props, SANDBOX, type Spawnable } from "../shared/sandbox";
import { Scenery } from "../shared/scenery";
import { Life } from "../shared/soldier";
import { World } from "../shared/world";

const RIFLEMAN: Spawnable = { as: "foe", role: "assault", radio: false };

function setup() {
  const w = new World("coop", seededRandom(5), buildMap(sandboxMap()), false, 1, "normal", true, undefined, 1, true);
  w.addPlayer(1, "A");
  const ai = new AiDirector(w.map, seededRandom(7));
  w.scenery.listen((area) => ai.mapChanged(area));
  const run = (seconds: number) => {
    for (let i = 0; i < seconds * 30; i++) {
      if (i % 3 === 0) w.setAiInputs(1, ai.think(0.1, w.roster(), w.rows(), w.orderRows(1), w.fleet.rows(), [], [0, 1], w.awareness.rows(), w.arms().guns, w.playerList(), [], w.jobRows(), w.postureRows()));
      w.step();
      w.rowsDue(1, w.viewpoint(1));
    }
  };
  const put = (what: Spawnable, x: number, z: number, yaw = 0) => w.spawn(1, what, { x, z, yaw });
  return { w, run, put };
}
const prop = (kind: (typeof PROP_KINDS)[number]): Spawnable => ({ as: "prop", kind, turn: 0 });

describe("the debug map", () => {
  it("starts empty with the player in command, and goes on with nobody there", () => {
    const { w, run } = setup();
    expect(w.soldiers).toHaveLength(0);
    expect([w.map.boxes.length, w.map.foliage.length, w.fleet.vehicles.length]).toEqual([0, 0, 0]);
    expect(new Set(w.map.heights).size).toBe(1);
    expect(w.playerList()[0].commands).toBe(true);
    run(12);
    expect([w.phase, w.round, w.over]).toEqual(["playing", 1, false]);
  });

  it("never gives the player a soldier", () => {
    const { w, put } = setup();
    expect(put({ as: "mate", role: "medic" }, 0, 0)).toBeNull();
    expect(w.command(1, false)).toBe(false);
    expect(w.switchSoldier(1, 0)).toBe(false);
    w.step();
    expect(w.ownState(1)).toBeNull();
  });

  it("goes on when either side is wiped out", () => {
    const { w, run, put } = setup();
    put({ as: "mate", role: "sniper" }, 0, 0);
    for (let i = 0; i < 6; i++) put(RIFLEMAN, -5 + i * 2, -20, Math.PI);
    run(40);
    expect(w.soldiers.some((s) => s.life !== Life.Active)).toBe(true);
    w.unspawn("soldier", 0);
    run(10);
    expect([w.phase, w.round]).toEqual(["playing", 1]);
  });

  it("puts enemies where they were asked for, who guard that place and fight", () => {
    const { w, run, put } = setup();
    expect(put({ as: "foe", role: "gunner", radio: true }, 10, -12, 1)).toBeNull();
    const [foe] = w.soldiers;
    expect(foe).toMatchObject({ team: 1, role: "gunner", radio: true, zone: { x: 10, z: -12 } });
    expect(foe.body.yaw).toBeCloseTo(1);
    expect(w.takeRecruits().map((r) => r.id)).toEqual([0]);
    run(5);
    expect(distance2d(foe.body, { x: 10, z: -12 })).toBeLessThan(6);
    put({ as: "mate", role: "assault" }, 10, 8);
    run(12);
    expect(w.soldiers.some((s) => s.firedAt > 0)).toBe(true);
  });

  it("fills squads of four and lets the dead make way", () => {
    const { w, put } = setup();
    for (let i = 0; i < 16; i++) expect(put({ as: "mate", role: "assault" }, i * 2 - 16, 0)).toBeNull();
    expect(w.soldiers.map((s) => s.squad)).toEqual([0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3]);
    expect(new Set(w.soldiers.map((s) => s.name)).size).toBe(16);
    expect(w.playerList()[0].leads).toEqual([0, 1, 2, 3]);
    expect(put({ as: "mate", role: "assault" }, 0, 5)).toMatch(/most/);
    w.soldiers[5].life = Life.Dead;
    expect(put({ as: "mate", role: "medic" }, 0, 5)).toBeNull();
    expect(w.soldiers[16].squad).toBe(1);
    expect(w.soldiers[5]).toMatchObject({ gone: true, squad: undefined });
  });

  it("takes orders for squad mates", () => {
    const { w, run, put } = setup();
    put({ as: "mate", role: "assault" }, 0, 0);
    w.setPath(1, 0, [{ x: 15, y: 6, z: 10 }]);
    run(10);
    expect(distance2d(w.soldiers[0].body, { x: 15, z: 10 })).toBeLessThan(2);
  });

  it("puts every kind of prop on the map, and takes it off without a trace", () => {
    const { w, run, put } = setup();
    put(RIFLEMAN, 0, 60);
    PROP_KINDS.forEach((kind, i) => expect(put(prop(kind), -90 + (i % 7) * 28, -80 + Math.floor(i / 7) * 28), kind).toBeNull());
    expect(w.takePropChanges()).toHaveLength(PROP_KINDS.length);
    expect(w.map.boxes.length).toBeGreaterThan(PROP_KINDS.length);
    expect(w.map.foliage).toHaveLength(2);
    expect(w.map.lamps).toHaveLength(2);
    run(1);
    PROP_KINDS.forEach((_, id) => w.unspawn("prop", id));
    expect([w.map.boxes.length, w.map.foliage.length, w.map.lamps.length]).toEqual([0, 0, 0]);
    expect(w.scenery.state()).toEqual([]);
    // Loading damage again doesn't bring them back.
    w.scenery.reset();
    expect(w.map.boxes).toHaveLength(0);
    run(1);
  });

  it("blocks sight and falls to explosions like any other wall", () => {
    const { w, put } = setup();
    const see = () => hasLineOfSight(w.map, { x: 0, y: 7, z: -5 }, { x: 0, y: 7, z: 5 });
    expect(see()).toBe(true);
    put(prop("brickwall"), 0, 0);
    put(prop("house"), 0, 20);
    expect(see()).toBe(false);
    expect(w.scenery.blast({ x: 0, y: 6.5, z: 1 }, 6, 1000).length).toBeGreaterThan(0);
    expect(see()).toBe(true);
  });

  it("gives the browser the same map from the same changes", () => {
    const { w, put } = setup();
    const map: GameMap = { ...buildMap(sandboxMap()) };
    const scenery = new Scenery(map);
    const props = new Props(map, scenery);
    const follow = () => {
      for (const c of w.takePropChanges()) {
        if (c === "clear") props.clear();
        else if ("add" in c) props.add(c.add);
        else props.remove(c.remove);
      }
      expect(map.boxes).toEqual(w.map.boxes);
      expect([...props.all.keys()]).toEqual([0, 1, 2, 3].slice(0, props.all.size));
    };
    put(prop("house"), 0, 0);
    put(prop("oak"), 20, 0);
    put(prop("crate"), 30, 0);
    follow();
    w.unspawn("prop", 2);
    follow();
    const breaks = w.scenery.blast({ x: 4, y: 7, z: 0 }, 6, 1000);
    for (const b of breaks) scenery.apply(b);
    follow();
    w.clearSandbox();
    put(prop("fence"), 0, 0);
    follow();
    expect(scenery.pieces).toHaveLength(1);
  });

  it("refuses what would stand in something else", () => {
    const { put } = setup();
    expect(put(prop("house"), 0, 0)).toBeNull();
    expect(put(prop("crate"), 3, 0)).toMatch(/in the way/);
    expect(put({ as: "vehicle", kind: "t72", crew: 0 }, 4, 0)).toMatch(/in the way/);
    expect(put({ as: "vehicle", kind: "jeep", crew: 0 }, 30, 0)).toBeNull();
    expect(put(prop("wall"), 30, 0)).toMatch(/in the way/);
    expect(put(RIFLEMAN, 60, 0)).toBeNull();
    expect(put(prop("rock"), 60, 0)).toMatch(/standing/);
    // Walls may meet in a corner.
    expect(put(prop("wall"), -40, 0)).toBeNull();
    expect(put({ as: "prop", kind: "wall", turn: 1 }, -44, 4)).toBeNull();
  });

  it("brings vehicles with or without a crew, who get out when it is taken away", () => {
    const { w, run, put } = setup();
    expect(put({ as: "vehicle", kind: "uaz", crew: 2 }, 0, 0)).toBeNull();
    expect(put({ as: "vehicle", kind: "m1", crew: 0 }, 20, 0)).toBeNull();
    expect(w.fleet.vehicles[0].seats.filter((s) => s !== null)).toEqual([0, 1]);
    put({ as: "mate", role: "assault" }, 24, 6);
    run(2);
    w.unspawn("vehicle", 0);
    expect(w.fleet.vehicles[0].status).toBe(VehicleStatus.Gone);
    expect(w.fleet.rideOf(0)).toBeNull();
    expect(w.soldiers[0]).toMatchObject({ crew: undefined, life: Life.Active });
    expect(distance2d(w.soldiers[0].body, { x: 0, z: 0 })).toBeLessThan(5);
    run(5);
  });

  it("sets up guns that a squad mate can man", () => {
    const { w, run, put } = setup();
    expect(put({ as: "gun", kind: "turret" }, 0, -6)).toBeNull();
    put({ as: "mate", role: "gunner" }, 0, 0);
    const [gun] = w.arsenal.guns;
    w.placeMark(1, gun, 0, null, { kind: "man", on: gun.id });
    run(6);
    expect(w.arsenal.guns[0].gunner).toBe(0);
    w.unspawn("gun", gun.id);
    expect(w.arsenal.guns).toHaveLength(0);
    run(1);
  });

  it("clears everything at once", () => {
    const { w, run, put } = setup();
    put(RIFLEMAN, 0, 0);
    put({ as: "mate", role: "assault" }, 5, 20);
    put({ as: "vehicle", kind: "truck", crew: 2 }, 20, 0);
    put({ as: "gun", kind: "mortar" }, -10, 0);
    put(prop("block"), -40, 0);
    run(3);
    w.clearSandbox();
    expect([w.soldiers.length, w.fleet.vehicles.length, w.arsenal.guns.length, w.map.boxes.length, w.scenery.pieces.length]).toEqual([0, 0, 0, 0, 0]);
    expect(w.playerList()[0].commands).toBe(true);
    put(RIFLEMAN, 0, 0);
    run(2);
    expect(w.soldiers).toHaveLength(1);
  });

  it("stops at its limits", () => {
    const { w, put } = setup();
    for (let i = 0; i < SANDBOX.foes; i++) expect(put(RIFLEMAN, (i % 8) * 3, Math.floor(i / 8) * 3)).toBeNull();
    expect(put(RIFLEMAN, 50, 0)).toMatch(/most/);
    expect(put({ as: "vehicle", kind: "jeep", crew: 2 }, 50, 0)).toMatch(/most/);
    expect(w.fleet.vehicles).toHaveLength(0);
  });

  it("does nothing in other matches", () => {
    const w = new World("coop", seededRandom(5), buildMap(BUILT_IN.desert()), false, 1);
    w.addPlayer(1, "A");
    const count = w.soldiers.length;
    expect(w.spawn(1, RIFLEMAN, { x: 0, z: 0, yaw: 0 })).toBeTruthy();
    w.unspawn("soldier", 0);
    w.clearSandbox();
    expect(w.soldiers).toHaveLength(count);
    expect(w.soldiers.every((s) => !s.gone)).toBe(true);
    expect(w.round).toBe(1);
  });
});

describe("messages about the debug map", () => {
  const parse = (m: object) => parseClientMessage(JSON.stringify(m));
  const at = { t: "spawn", x: 1, z: 2, yaw: 0 };

  it("accepts what the menu sends", () => {
    for (const what of [RIFLEMAN, { as: "mate", role: "medic" }, { as: "vehicle", kind: "bmp", crew: 2 }, { as: "gun", kind: "mortar" }, prop("lamp")]) {
      expect(parse({ ...at, what })).toEqual({ ...at, what });
    }
    expect(parse({ t: "unspawn", kind: "prop", id: 3 })).toEqual({ t: "unspawn", kind: "prop", id: 3 });
    expect(parse({ t: "clear" })).toEqual({ t: "clear" });
  });

  it("refuses anything else", () => {
    for (const what of [null, {}, { as: "foe", role: "medic", radio: false }, { as: "foe", role: "assault" }, { as: "vehicle", kind: "bmp", crew: 50 }, { as: "prop", kind: "road", turn: 0 }, { as: "prop", kind: "oak", turn: 4 }, { as: "gun", kind: "toString" }]) {
      expect(parse({ ...at, what }), JSON.stringify(what)).toBeNull();
    }
    expect(parse({ ...at, what: RIFLEMAN, x: 1e9 })).toBeNull();
    expect(parse({ t: "unspawn", kind: "map", id: 0 })).toBeNull();
    expect(parse({ t: "unspawn", kind: "soldier", id: -1 })).toBeNull();
  });
});
