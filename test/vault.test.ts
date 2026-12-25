import { describe, expect, it } from "vitest";
import { STANDARD } from "../shared/loadout";
import { AiDirector } from "../shared/ai";
import { Dive } from "../shared/dive";
import { type Box, type GameMap, standingHeight, terrainHeight } from "../shared/map";
import { buildMap } from "../shared/map-build";
import { BUILT_IN } from "../shared/maps";
import { distance2d, seededRandom } from "../shared/math";
import { dropPassed, NavGrid } from "../shared/nav";
import { type Body, bodyPoints, Button, createBody, DT, type Input, Life, Stance, stepBody } from "../shared/soldier";
import { findVault } from "../shared/vault";
import { createVehicle, vehicleCover } from "../shared/vehicle";
import { World } from "../shared/world";

const desert = buildMap(BUILT_IN.desert());
const place = (...boxes: Box[]): GameMap => ({
  ...desert, heights: new Float32Array(desert.heights.length), boxes, foliage: [], vehicles: [], zones: [], guards: [],
});
const block = (x: number, z: number, hx: number, hz: number, top: number, base = 0): Box => ({ x, z, hx, hz, y: (top + base) / 2, hy: (top - base) / 2, kind: "wall" });
const press = (more: Partial<Input> = {}): Input => ({ seq: 0, mx: 0, mz: 1, yaw: 0, pitch: 0, stance: Stance.Stand, buttons: Button.Vault, ...more });
const soldier = (x: number, z: number) => createBody(STANDARD.assault, x, 0, z, 0);
function run(map: GameMap, b: Body, seconds: number, i: Input, each?: () => void): void {
  for (let t = 0; t < Math.round(seconds / DT); t++) {
    stepBody(map, b, STANDARD.assault, i);
    each?.();
  }
}
const wall = (top: number, hz = 0.1) => place(block(0, 0, 4, hz, top));

describe("vaulting", () => {
  it.each([[0.6, 0.1], [1.1, 0.1], [1.25, 0.1], [1, 0.6]])("gets over %f m, %f m deep, and lands on the far side", (top, hz) => {
    for (const buttons of [Button.Vault, Button.Vault | Button.Sprint]) {
      const map = wall(top, hz);
      const b = soldier(0, 3);
      let highest = 0;
      run(map, b, 2.2, press({ buttons }), () => (highest = Math.max(highest, b.y)));
      expect(highest).toBeCloseTo(top, 1);
      expect(b.z).toBeLessThan(-hz - 0.34);
      expect(b.y).toBe(0);
      expect(b.dive).toBe(Dive.None);
      expect(b.knock).toBe(0);
    }
  });

  it("keeps hips and head above the top while over it", () => {
    const map = wall(1.1);
    const b = soldier(0, 1);
    let checked = 0;
    run(map, b, 1.2, press(), () => {
      if (Math.abs(b.z) > 0.15) return;
      const { hips, head } = bodyPoints({ ...b });
      expect(hips.y).toBeGreaterThan(1.3);
      expect(head.y).toBeGreaterThan(1.7);
      checked++;
    });
    expect(checked).toBeGreaterThan(2);
  });

  it("only happens on request, while moving at it, with both hands free", () => {
    for (const i of [press({ buttons: 0 }), press({ mz: 0 }), press({ mx: 1, mz: 0 }), press({ stance: Stance.Prone })]) {
      const b = soldier(0, 0.6);
      run(wall(1), b, 1, i);
      expect(b.z).toBeGreaterThan(0.4);
      expect(b.y).toBe(0);
    }
    const b = soldier(0, 0.6);
    let shots = 0;
    for (let t = 0; t < 15; t++) if (stepBody(wall(1), b, STANDARD.assault, press({ buttons: Button.Vault | Button.Fire })).fired) shots++;
    expect(b.dive).toBe(Dive.Vault);
    expect(shots).toBe(0);
  });

  it("refuses what is too high, too deep, roofed over or has no room behind it", () => {
    const from = { x: 0, y: 0, z: 0.8 };
    const over = (...boxes: Box[]) => findVault(place(...boxes), from, 0, -1);
    expect(over(block(0, 0, 4, 0.1, 1))).not.toBeNull();
    expect(over(block(0, 0, 4, 0.1, 1.5))).toBeNull();
    expect(over(block(0, -1, 4, 1, 1))).toBeNull();
    expect(over(block(0, 0, 4, 0.1, 1), block(0, 0, 4, 0.1, 3, 1.7))).toBeNull();
    expect(over(block(0, 0, 4, 0.1, 1), block(0, -0.8, 4, 0.1, 3))).toBeNull();
    // An open window is fine.
    expect(over(block(0, 0, 4, 0.1, 1), block(0, 0, 4, 0.1, 3, 2.2))).not.toBeNull();
    const map = place(block(0, 0, 4, 0.1, 1));
    const jeep = vehicleCover(createVehicle(map, "jeep", 0, -1.5, 0), "jeep");
    expect(findVault(map, from, 0, -1, [jeep])).toBeNull();
  });

  it("starts from cover, and drops off a ledge without falling over", () => {
    const b = soldier(0, 0.7);
    run(wall(1), b, 1, press({ mz: 0, buttons: Button.Cover }));
    expect(b.cover).not.toBe(0);
    run(wall(1), b, 1, press());
    expect(b.z).toBeLessThan(-0.4);
    const ledge = place(block(0, 2, 4, 2, 0.35), block(0, 0.1, 4, 0.1, 1.4));
    const c = createBody(STANDARD.assault, 0, 0.35, 0.8, 0);
    run(ledge, c, 1.5, press());
    expect([c.y, c.knock]).toEqual([0, 0]);
    expect(c.z).toBeLessThan(-0.3);
  });
});

describe("paths over low things", () => {
  const long = (top: number) => place(block(0, 0, 20, 0.1, top));
  it("go over a long low wall, round a high one, and round a short one", () => {
    const find = (map: GameMap, vaults: boolean) => new NavGrid(map, undefined, undefined, vaults).findPath({ x: 0, z: 4 }, { x: 0, z: -4 })!;
    expect(find(long(1), true).filter((p) => p.over)).toHaveLength(1);
    expect(find(long(1), false).some((p) => p.over)).toBe(false);
    expect(find(long(2), true).some((p) => p.over)).toBe(false);
    expect(find(place(block(0, 0, 0.6, 0.1, 1)), true).some((p) => p.over)).toBe(false);
  });

  it("stop going over once the wall is gone", () => {
    const map = long(1);
    const nav = new NavGrid(map, undefined, undefined, true);
    map.boxes = [];
    nav.refresh({ minX: -20, maxX: 20, minZ: -0.1, maxZ: 0.1 });
    expect(nav.findPath({ x: 0, z: 4 }, { x: 0, z: -4 })).toEqual([{ x: 0, z: -4 }]);
  });

  it("don't send someone back who is already right beside the wall", () => {
    const left = (x: number, z: number) => {
      const path = [{ x: 1.5, z: 1.5 }, { x: 0.5, z: 1.5 }, { x: 0.5, z: -1.5, over: true }];
      dropPassed({ x, z }, path, 0.5, true);
      return path.length;
    };
    expect(left(0.4, 0.5)).toBe(1);
    expect(left(2.5, 0.5)).toBe(3);
    expect(left(0.5, 3)).toBe(3);
  });

  it("are followed by teammates sent to the other side", () => {
    const map = place(block(0, 50, 30, 0.1, 1));
    const w = new World("coop", seededRandom(3), map);
    w.addPlayer(1, "A");
    const ai = new AiDirector(map, seededRandom(4));
    w.placeMark(1, { x: 0, y: 0, z: 40 }, null, 0);
    const mates = w.soldiers.filter((s) => s.team === 0 && s.controller !== 1);
    const vaulted = new Set<number>();
    for (let i = 0; i < 30 * 9; i++) {
      if (i % 3 === 0) w.setAiInputs(1, ai.think(0.1, w.roster(), w.rows(), w.orderRows(1)));
      w.step();
      for (const m of mates) if (m.body.dive === Dive.Vault) vaulted.add(m.id);
    }
    expect(vaulted.size).toBe(mates.length);
    for (const m of mates) {
      expect(m.life).toBe(Life.Active);
      expect(distance2d(m.body, { x: 0, z: 40 })).toBeLessThan(5);
    }
  });

  it.each(Object.entries(BUILT_IN))("can really be vaulted, everywhere on the %s map", (_, make) => {
    const map = buildMap(make());
    const nav = new NavGrid(map, undefined, undefined, true);
    const bad: string[] = [];
    let hops = 0;
    for (const [i, found] of nav["hops"]) {
      const from = nav["point"](i);
      for (const { to } of found) {
        const p = nav["point"](to);
        const b = createBody(STANDARD.assault, from.x, standingHeight(map, from.x, from.z, terrainHeight(map, from.x, from.z)), from.z, 0);
        const yaw = Math.atan2(from.x - p.x, from.z - p.z);
        for (let t = 0; t < 75 && distance2d(b, p) > 0.6; t++) stepBody(map, b, STANDARD.assault, press({ yaw }));
        hops++;
        if (distance2d(b, p) > 0.6 || b.knock > 0) bad.push(JSON.stringify([from, p, b.x, b.y, b.z, b.dive, b.knock]));
      }
    }
    expect(hops).toBeGreaterThan(20);
    expect(bad).toEqual([]);
  });
});
