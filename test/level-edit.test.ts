import { describe, expect, it } from "vitest";
import { AiDirector } from "../shared/ai";
import { roadsOf } from "../shared/driver";
import { usualItem } from "../shared/items";
import { crateInReach } from "../shared/kits";
import { levelMap } from "../shared/level";
import { contentsOf, levelProblems } from "../shared/level-edit";
import { type LevelEdit, parseSaved } from "../shared/map-file";
import { seededRandom } from "../shared/math";
import { navFor } from "../shared/nav";
import { Scenery } from "../shared/scenery";
import { TICK_RATE } from "../shared/soldier";
import { createVehicle, PARKED, stepVehicle } from "../shared/vehicle";
import { findVault } from "../shared/vault";
import { findEntries } from "../shared/waves";
import { World } from "../shared/world";
import { tunnelPieces } from "./tunnel";

const level = tunnelPieces().level({ guards: [{ x: 5, y: 0, z: -25, yaw: 0 }] });
const edited = (more: Partial<LevelEdit> = {}): LevelEdit => ({ ...contentsOf(level), ...more });
const gas = { throttle: 1, steer: 0, handbrake: false };

describe("an edited level", () => {
  it("starts as a copy of what the level comes with, and doesn't change it", () => {
    const edit = contentsOf(level);
    expect(edit).toMatchObject({ level: "gr-test", name: "Tunnel copy", items: [], guards: level.info.guards });
    edit.guards[0].x = 1;
    expect(level.info.guards[0].x).toBe(5);
    expect(levelProblems(level, contentsOf(level))).toEqual([]);
  });

  it("survives being saved, and holds nothing of the level itself", () => {
    const edit = edited({
      spawns: [{ x: 0, y: 0, z: 20, yaw: 0 }, { x: 0, y: 0, z: -20, yaw: 3.142 }],
      items: [{ ...usualItem("sandbags", 3, 0), y: 4 }, { ...usualItem("supply", 0, 0), y: 0 }],
      vehicles: [{ kind: "jeep", team: 1, crew: 2, route: 0, x: 0, y: 0, z: -22, yaw: 0 }],
      routes: [{ end: "return", points: [{ x: 0, y: 0, z: -20 }, { x: 5, z: -30 }] }],
    });
    expect(parseSaved(JSON.parse(JSON.stringify({ ...edit, mesh: [1], boxes: [] })))).toEqual({ file: edit });
  });

  it("is refused when it isn't one", () => {
    for (const [change, error] of [
      [{ level: "../../etc" }, "Unknown level"],
      [{ level: 3 }, "Unknown level"],
      [{ name: "  " }, "needs a name"],
      [{ guards: [{ x: 0, y: Infinity, z: 0, yaw: 0 }] }, "outside the map"],
      [{ guards: [{ x: 0, y: 0, z: 0, yaw: 0, route: 0 }] }, "Bad route"],
      [{ items: [usualItem("house", 0, 0)] }, "Buildings"],
      [{ items: Array.from({ length: 601 }, () => usualItem("crate", 0, 0)) }, "Too many objects"],
    ] as const) expect(parseSaved({ ...edited(), ...change })).toEqual({ error: expect.stringContaining(error) });
  });

  it("puts things on the floor they were placed on", () => {
    const on = levelMap(level, edited({ items: [{ ...usualItem("supply", 0, 0), y: 0 }, { ...usualItem("crate", 0, 0), y: 4 }, { ...usualItem("bush", 5, 0), y: 4 }] }));
    const [supply, crate] = on.boxes;
    expect(supply.y - supply.hy).toBeCloseTo(-0.15);
    expect(crate.y - crate.hy).toBeCloseTo(3.85);
    expect(on.foliage[0].y).toBeCloseTo(4);
    expect(crateInReach(on, { x: 1, y: 0, z: 0 })).toBe(0);
    expect(crateInReach(on, { x: 1, y: 4, z: 0 })).toBe(-1);
    // Nothing hangs through the ceiling of the storey below.
    expect(Math.min(...new Scenery(levelMap(level, edited({ items: [{ ...usualItem("brickwall", 0, 0), y: 4 }] }))).map.boxes.map((b) => b.y - b.hy))).toBeGreaterThan(3.8);
  });

  it("settles spots on the ground when the level has changed under them", () => {
    expect(levelMap(level, edited({ guards: [{ x: 5, y: 1.2, z: -25, yaw: 0 }] })).guards[0].y).toBeCloseTo(0);
  });

  it("leads people around what was added, and through once it is gone", () => {
    const map = levelMap(level, edited({ items: [{ ...usualItem("crate", 0, 0), y: 0, w: 2.4, d: 1, h: 1.2 }] }));
    const scenery = new Scenery(map);
    const nav = navFor(map);
    scenery.listen((area) => nav.refresh(area));
    const [from, to] = [{ x: 0, y: 0, z: 14 }, { x: 0, y: 0, z: -14 }];
    expect(nav.findPath(from, to)).toBeNull();
    expect(nav.reachable(from)(to)).toBe(false);
    // The floor above is still open.
    expect(nav.isOpen(0, 0, 4)).toBe(true);
    scenery.blast({ x: 0, y: 0.6, z: 0 }, 3, 5000);
    expect(nav.findPath(from, to)).not.toBeNull();
    nav.setParked([{ x: 0, y: 0, z: 0 }], 3, (x, z) => Math.hypot(x, z) < 2.5);
    expect(nav.findPath(from, to)).toBeNull();
    nav.setParked([], 0, () => false);
    expect(nav.findPath(from, to)).not.toBeNull();
  });

  it("lets people vault low walls that were added", () => {
    const map = levelMap(level, edited({ items: [{ ...usualItem("brickwall", 5, 20), y: 0 }] }));
    expect(findVault(map, { x: 5, y: 0, z: 20.7 }, 0, -1)).toMatchObject({ top: expect.closeTo(1.1) });
    // But not into the hill behind one.
    const beside = levelMap(level, edited({ items: [{ ...usualItem("brickwall", 5, 10.4), y: 0 }] }));
    expect(findVault(beside, { x: 5, y: 0, z: 11.1 }, 0, -1)).toBeNull();
  });

  it("says what is wrong with it", () => {
    const at = (x: number, z: number, y = 0) => ({ x, y, z, yaw: 0 });
    const jeep = { kind: "jeep", team: 0 } as const;
    for (const [change, problem] of [
      [{ guards: [] }, "at least one enemy"],
      [{ spawns: [at(5, 20), at(0, -20)], items: [{ ...usualItem("crate", 5, 20), y: 0, w: 2.4, d: 2.4 }] }, "The team 1 start is blocked"],
      [{ items: [{ ...usualItem("crate", 0, 0), y: 0, w: 2.4, d: 1 }], spawns: [at(0, 20), at(0, -20)] }, "The team 2 start can't be reached"],
      [{ entries: [{ x: 5, y: 0, z: 15, by: "foot" }] }, "too close to where the squad starts"],
      [{ entries: [{ x: 0, y: 0, z: -20, by: "vehicle" }], spawns: [at(0, 32), at(0, -20)] }, "no way to drive"],
      [{ vehicles: [{ ...jeep, ...at(0, 0) }] }, "Vehicle 1 (jeep) needs more open ground"],
      [{ vehicles: [{ ...jeep, ...at(0, -25) }, { ...jeep, ...at(2, -25) }] }, "too close to another vehicle"],
      [{ vehicles: [{ ...jeep, ...at(0, -25), crew: 2, route: 0 }], routes: [{ end: "stay", points: [at(0, -22), at(0, 22)] }] }, "can't get to point 2 of route 1"],
      [{ items: [{ ...usualItem("crate", 35, 0), y: 0 }] }, "no floor"],
    ] as [Partial<LevelEdit>, string][]) {
      expect(levelProblems(level, edited(change)).join()).toContain(problem);
    }
  });
});

describe("vehicles on a level", () => {
  const map = levelMap(level);

  it("stand on their own floor, and stop at walls", () => {
    for (const kind of ["jeep", "truck"] as const) {
      for (const floor of [0, 4]) {
        const s = createVehicle(map, kind, 0, floor === 0 ? 0 : 5, 0, floor);
        const y = s.y;
        for (let i = 0; i < 60; i++) stepVehicle(map, s, kind, PARKED);
        expect(s.y).toBeCloseTo(y, 1);
      }
      // Into the face of the hill.
      const s = createVehicle(map, kind, 5, 30, 0, 0);
      let knock = 0;
      for (let i = 0; i < 180; i++) {
        knock = Math.max(knock, stepVehicle(map, s, kind, gas));
        expect(s.z).toBeGreaterThan(10);
        expect(s.y).toBeLessThan(2.5);
      }
      expect(knock).toBeGreaterThan(3);
    }
  });

  it("drive up a ramp", () => {
    const s = createVehicle(map, "jeep", 13, 28, 0, 0);
    for (let i = 0; i < 400 && s.z > 2; i++) stepVehicle(map, s, "jeep", gas);
    expect(s.z).toBeLessThan(3);
    expect(s.y).toBeGreaterThan(4);
  });

  it("only have roads where they fit, and drive as close as those lead", () => {
    const roads = roadsOf(map, "truck");
    expect(roads.isOpen(0, 25, 0)).toBe(true);
    expect(roads.isOpen(0, 0, 0)).toBe(false);
    expect(roads.reachable({ x: 0, y: 0, z: 25 })({ x: 0, y: 0, z: -25 })).toBe(false);
    const end = roads.findPath({ x: 0, y: 0, z: 30 }, { x: 0, y: 0, z: -25 })!.at(-1)!;
    expect(end.z).toBeLessThan(14);
    expect(end.z).toBeGreaterThan(-10);
  });

  it("bring a crew along its route, and waves where an entry is marked", () => {
    const route = { end: "return" as const, points: [{ x: -8, y: 0, z: -15 }, { x: 8, y: 0, z: -15 }, { x: 8, y: 0, z: -29 }] };
    const world = new World("coop", seededRandom(5), levelMap(level, edited({ guards: [], routes: [route], vehicles: [{ kind: "jeep", team: 1, crew: 2, route: 0, x: 0, y: 0, z: -29, yaw: Math.PI / 2 }] })));
    world.addPlayer(1, "Test");
    const ai = new AiDirector(world.map, seededRandom(4));
    const jeep = world.fleet.vehicles[0];
    const passed = new Set<number>();
    for (let i = 0; i < 40 * TICK_RATE; i++) {
      if (i % 3 === 0) world.setAiInputs(1, ai.think(0.1, world.roster(), world.rows(null), [], world.fleet.rows(), [], [1], world.awareness.rows(), [], [], [], world.jobRows()).filter((o) => world.soldiers[o.id].team === 1));
      world.step();
      route.points.forEach((p, k) => Math.hypot(jeep.state.x - p.x, jeep.state.z - p.z) < 5 && passed.add(k));
      expect(Math.abs(jeep.state.y - 0.62)).toBeLessThan(0.4);
    }
    expect([...passed].sort()).toEqual([0, 1, 2]);

    const wave = findEntries(levelMap(level, edited({ entries: [{ x: 5, y: 0, z: -25, by: "vehicle" }] })));
    expect(wave.vehicles).toMatchObject([{ x: 5, y: 0, z: -25, yaw: expect.any(Number) }]);
    expect(findEntries(map).vehicles).toEqual([]);
  });
});
