import { describe, expect, it } from "vitest";
import { isRestOf } from "../client/orders";
import { AiDirector } from "../shared/ai";
import { levelMap } from "../shared/level";
import { buildMap } from "../shared/map-build";
import { sketch } from "../shared/maps/sketch";
import { distance2d, seededRandom, type Vec3 } from "../shared/math";
import type { GameMap } from "../shared/map";
import { MAX_STOPS, parseClientMessage } from "../shared/protocol";
import { Stance } from "../shared/soldier";
import { World } from "../shared/world";
import { tunnelPieces } from "./tunnel";

const flat = () => buildMap(sketch({
  name: "Test", biome: "desert", hour: 12, size: 240, relief: 20, water: null, height: () => 5,
  zones: [{ x: -90, z: -90, radius: 1, count: 1 }],
  spawns: [{ x: 0, z: 40, yaw: 0 }, { x: 0, z: -80, yaw: 3.1 }],
  vehicles: [{ kind: "jeep", x: 10, z: 30, yaw: 0, team: 0 }],
}));

/** Player 1 has soldier 0, and AI has the other three. */
function setup(map: GameMap = flat()) {
  const w = new World("coop", seededRandom(5), map);
  w.addPlayer(1, "A");
  const ai = new AiDirector(w.map, seededRandom(7));
  let seq = 0;
  /** Runs until `until`, and returns how close soldier 2 came to each of `places`, in the order they got there. */
  const run = (seconds: number, until = () => false, places: Vec3[] = []) => {
    const passed: number[] = [];
    for (let i = 0; i < seconds * 30 && !until(); i++) {
      if (i % 3 === 0) w.setAiInputs(1, ai.think(0.1, w.roster(), w.rows(), w.orderRows(1), w.fleet.rows(), [], [0]));
      w.queueInput(1, { seq: ++seq, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0, stance: Stance.Stand }, w.tick);
      w.step();
      places.forEach((p, n) => {
        const { body } = w.soldiers[2];
        if (!passed.includes(n) && distance2d(body, p) < 2.6 && Math.abs(body.y - p.y) < 1) passed.push(n);
      });
    }
    return passed;
  };
  return { w, run, order: () => w.soldiers[2].order };
}
const at = (x: number, z: number, y = 5): Vec3 => ({ x, y, z });

describe("paths with several waypoints", () => {
  it("leads a teammate past each one in order, to stop at the last and look the way that was chosen", () => {
    const { w, run, order } = setup();
    const places = [at(-20, 40), at(-20, 10), at(20, 10)];
    w.setPath(1, 2, places);
    w.setFacing(1, { x: 60, z: 10 }, 2);
    expect(w.marksFor(1)).toMatchObject([{ to: [2], x: 20, z: 10, yaw: expect.closeTo(-Math.PI / 2, 1) }]);
    expect(run(50, undefined, places)).toEqual([0, 1, 2]);
    expect(order()).toMatchObject({ kind: "go", x: 20, z: 10, later: [] });
    expect(distance2d(w.soldiers[2].body, places[2])).toBeLessThan(2);
    expect(w.soldiers[2].body.yaw).toBeCloseTo(-Math.PI / 2, 1);
    expect(w.soldiers[1].order.kind).toBe("follow");
  });

  it("keeps the direction to watch while only the way there changes, and replaces the marker", () => {
    const { w, order } = setup();
    w.setPath(1, 2, [at(-20, 40), at(20, 10)]);
    w.setFacing(1, { x: 60, z: 10 }, 2);
    const { yaw } = order();
    w.setPath(1, 2, [at(0, 20), at(20, 10)]);
    expect(order().yaw).toBe(yaw);
    w.setPath(1, 2, [at(0, 20)]);
    expect(order().yaw).toBeNull();
    expect(w.marksFor(1)).toMatchObject([{ to: [2], x: 0, z: 20 }]);
  });

  it("goes on with the rest after the player has switched through that teammate", () => {
    const { w, run, order } = setup();
    const end = at(20, 10);
    w.setPath(1, 2, [at(-20, 40), at(-20, 10), end]);
    run(3);
    w.switchSoldier(1, 2);
    run(0.2);
    w.switchSoldier(1, 0);
    run(50, () => order().later.length === 0 && distance2d(w.soldiers[2].body, end) < 2);
    expect(distance2d(w.soldiers[2].body, end)).toBeLessThan(2);
  });

  it("counts the waypoints a player passes with that teammate, and tells the browser which are left", () => {
    const { w, run, order } = setup();
    const [first, second, end] = [at(-20, 40), at(-20, 10), at(20, 10)];
    w.setPath(1, 2, [first, second, end]);
    // Standing at the first of several isn't having got there, so steering doesn't end the order.
    Object.assign(w.soldiers[2].body, { x: -20, z: 36 });
    w.switchSoldier(1, 2);
    expect(w.marksFor(1)).toMatchObject([{ to: [2], ...end, via: [first, second] }]);
    Object.assign(w.soldiers[2].body, { x: -20, z: 39 });
    w.soldiers[2].steered = 1000;
    run(0.1);
    expect(w.marksFor(1)).toMatchObject([{ to: [2], ...end, via: [second] }]);
    w.switchSoldier(1, 0);
    expect(order()).toMatchObject({ kind: "go", ...second, later: [end] });
  });

  it("skips a waypoint that can't be reached", () => {
    const { w, run, order } = setup();
    w.setPath(1, 2, [at(0, 20), at(20, 10)]);
    Object.assign(order(), { x: 500 });
    run(100, () => order().later.length === 0);
    expect(order()).toMatchObject({ x: 20, z: 10, later: [] });
  });

  it("has a driver go through them without stopping", () => {
    const { w, run } = setup();
    w.placeMark(1, at(10, 30), 2, null, { kind: "ride", on: 0, seat: 0 });
    run(10, () => w.fleet.vehicles[0].seats[0] === 2);
    const places = [at(10, -20), at(50, -30), at(60, 20)];
    w.setPath(1, 2, places);
    const car = w.fleet.vehicles[0].state;
    const closest = places.map(() => Infinity);
    run(60, () => {
      places.forEach((p, i) => (closest[i] = Math.min(closest[i], distance2d(car, p))));
      return closest[2] < 5;
    });
    for (const d of closest) expect(d).toBeLessThan(7.5);
    expect(w.fleet.vehicles[0].seats[0]).toBe(2);
  });

  it("tells floors above each other apart", () => {
    const map = levelMap(tunnelPieces().level({ covers: [] }));
    const { w, run } = setup(map);
    const below = at(0, 0, 0);
    w.setPath(1, 2, [below, at(0, -16, 0)]);
    expect(w.soldiers[2].order.y).toBeCloseTo(0);
    Object.assign(w.soldiers[2].body, { x: 0, y: 4, z: 0 });
    w.step();
    expect(w.soldiers[2].order.later).toHaveLength(1);
    Object.assign(w.soldiers[2].body, { x: 0.5, y: 0, z: 16 });
    expect(run(30, () => w.soldiers[2].order.later.length === 0, [below])).toEqual([0]);
  });

  it("only reaches AI in the player's own squad", () => {
    const { w } = setup();
    w.setPath(1, 0, [at(0, 0)]);
    w.setPath(1, 99, [at(0, 0)]);
    const foe = w.soldiers.find((s) => s.team === 1)!;
    w.setPath(1, foe.id, [at(0, 0)]);
    expect(w.soldiers.every((s) => s.order.kind === "follow")).toBe(true);
  });
});

describe("path messages", () => {
  const send = (stops: unknown, to: unknown = 2) => parseClientMessage(JSON.stringify({ t: "path", to, stops }));

  it("takes a list of places, and nothing malformed", () => {
    expect(send([at(1, 2), at(3, 4)])).toEqual({ t: "path", to: 2, stops: [at(1, 2), at(3, 4)], fast: false });
    for (const bad of [[], "x", null, [at(1, 2), null], [{ x: 1, z: 2 }], [{ x: 1e9, y: 0, z: 0 }], Array(MAX_STOPS + 1).fill(at(0, 0))]) {
      expect(send(bad)).toBeNull();
    }
    expect(send([at(1, 2)], null)).toBeNull();
  });
});

describe("a path the server hasn't confirmed yet", () => {
  it("is confirmed by the same places, or by those left after passing some", () => {
    const path = [at(1, 1), at(2, 2), at(3, 3)];
    expect(isRestOf(path, path)).toBe(true);
    expect(isRestOf(path.slice(1), path)).toBe(true);
    expect(isRestOf(path.slice(0, 2), path)).toBe(false);
    expect(isRestOf([], path)).toBe(false);
    expect(isRestOf(path, path.slice(1))).toBe(false);
    expect(isRestOf([], [])).toBe(true);
  });
});
