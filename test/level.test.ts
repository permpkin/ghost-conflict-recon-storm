import { describe, expect, it } from "vitest";
import { STANDARD } from "../shared/loadout";
import { AiDirector } from "../shared/ai";
import { coverSpot } from "../shared/cover";
import { stepGrenade } from "../shared/grenade";
import { levelMap, packLevel, parseLevel } from "../shared/level";
import { hasLineOfSight, raycastWorld, standingHeight, terrainHeight } from "../shared/map";
import { seededRandom } from "../shared/math";
import { navFor } from "../shared/nav";
import { Button, createBody, DT, type Input, Life, Stance, stepBody } from "../shared/soldier";
import { surfaceAt } from "../shared/surface";
import { findVault } from "../shared/vault";
import { World } from "../shared/world";
import { tunnelPieces } from "./tunnel";

const pieces = tunnelPieces();
const level = pieces.level({ covers: [[-7, 26, Math.atan2(-4, 6), 3.6, 0, 1]] });
const map = levelMap(level);
const press = (more: Partial<Input> = {}): Input => ({ seq: 0, mx: 0, mz: 1, yaw: 0, pitch: 0, stance: Stance.Stand, buttons: 0, ...more });
const walk = (b: ReturnType<typeof createBody>, seconds: number, i: Input, each?: () => void) => {
  for (let t = 0; t < seconds / DT; t++) {
    stepBody(map, b, STANDARD.assault, i);
    each?.();
  }
};

describe("a level with floors above each other", () => {
  it("knows which floor somebody is on", () => {
    expect(terrainHeight(map, 0, 0)).toBeCloseTo(4);
    expect(terrainHeight(map, 0, 0, 0)).toBeCloseTo(0);
    expect(standingHeight(map, 0, 0, 0.2)).toBeCloseTo(0);
    expect(surfaceAt(map, 0, 0, 0)).toBe("rock");
  });

  it("lets people walk through the tunnel, and over the hill above it", () => {
    const under = createBody(STANDARD.assault, 0.5, 0, 16, 0);
    walk(under, 9, press(), () => expect(under.y).toBeCloseTo(0));
    expect(under.z).toBeLessThan(-15);

    const over = createBody(STANDARD.assault, 13, 0, 24, 0);
    walk(over, 3.5, press());
    expect(over.y).toBeCloseTo(4);
    const yaw = Math.PI / 2;
    walk(over, 3.2, press({ yaw }));
    expect(over.x).toBeCloseTo(0, 0);
    expect(over.y).toBeCloseTo(4);
  });

  it("keeps people out of walls and on the level", () => {
    for (const [x, z, yaw] of [[-8, 14, 0.4], [0, 0, 1.2], [0, 30, Math.PI], [-3, 12, -0.7]]) {
      const b = createBody(STANDARD.assault, x, 0, z, yaw);
      walk(b, 5, press({ yaw, buttons: Button.Sprint }), () => {
        expect(level.isBlocked(b, 0.33, b.y + 0.41, b.y + 1.7)).toBe(false);
        expect(b.y).toBeCloseTo(0);
      });
    }
    // Lying down doesn't get anyone under a wall.
    const flat = createBody(STANDARD.assault, -8, 0, 12, 0);
    walk(flat, 9, press({ stance: Stance.Prone }), () => expect(flat.z).toBeGreaterThan(10.3));
    // Nobody walks off the 4 m drop at the edge of the hill.
    const high = createBody(STANDARD.assault, -5, 4, 0, 0);
    walk(high, 5, press());
    expect(high.y).toBeCloseTo(4);
  });

  it("stops bullets, sight and grenades at walls, floors and ceilings", () => {
    const at = { x: 0, y: 1.5, z: 5 };
    expect(raycastWorld(map, at, { x: 0, y: 1, z: 0 }, 50)).toMatchObject({ t: expect.closeTo(1.1), kind: "wall", normal: { y: -1 } });
    expect(raycastWorld(map, at, { x: 0, y: -1, z: 0 }, 50)).toMatchObject({ t: expect.closeTo(1.5), kind: "ground", normal: { y: 1 } });
    expect(hasLineOfSight(map, { x: 0, y: 1.5, z: 20 }, { x: 0, y: 1.5, z: -20 })).toBe(true);
    expect(hasLineOfSight(map, at, { x: 0, y: 5.5, z: 5 })).toBe(false);
    const g = { p: { x: 0, y: 1.5, z: 0 }, v: { x: 6, y: 8, z: 0 }, fuse: 5 };
    for (let i = 0; i < 100; i++) {
      stepGrenade(map, g, []);
      expect(Math.abs(g.p.x)).toBeLessThan(1.5);
      expect(g.p.y).toBeLessThan(2.6);
    }
    expect(g.p.y).toBeCloseTo(0.06, 1);
  });

  it("finds ways on every floor", () => {
    const nav = navFor(map);
    const through = nav.findPath({ x: 3, y: 0, z: 25 }, { x: -3, y: 0, z: -25 })!;
    expect(through.every((p) => Math.abs(p.y!) < 0.1)).toBe(true);
    const up = nav.findPath({ x: 0, y: 0, z: 0 }, { x: 0, y: 4, z: 0 })!;
    expect(up.at(-1)).toMatchObject({ y: 4 });
    expect(up.some((p) => p.x > 11)).toBe(true);
    expect(nav.isOpen(0, 0, 0)).toBe(true);
    expect(nav.isOpen(-5, 0, 0)).toBe(false);
    expect(nav.isOpen(-5, 0, 4)).toBe(true);
    expect(nav.walkable({ x: 0, y: 0, z: 15 }, { x: 0, z: -15 })).toBe(true);
    expect(nav.walkable({ x: 5, y: 0, z: 15 }, { x: 5, z: -15 })).toBe(false);
  });

  it("offers cover at a wall that stands at an angle, and a way over it", () => {
    const spot = coverSpot(map, { x: -6, y: 0, z: 25.2 }, { x: -4, z: 22 }, 2)!;
    expect(spot.top).toBeCloseTo(1);
    expect(spot.nx * 6 + spot.nz * 4).toBeCloseTo(0);
    const vault = findVault(map, { x: -6.7, y: 0, z: 25.6 }, spot.nx, spot.nz)!;
    expect(vault.top).toBeCloseTo(1);
    const b = createBody(STANDARD.assault, -6.7, 0, 25.6, Math.atan2(-spot.nx, -spot.nz));
    walk(b, 1.5, press({ yaw: b.yaw, buttons: Button.Vault }));
    expect((b.x + 7) * spot.nx + (b.z - 26) * spot.nz).toBeGreaterThan(0.4);
    expect(b.y).toBeCloseTo(0);
  });

  it("survives being saved, and refuses anything that isn't a level", () => {
    const bytes = packLevel(level);
    const again = parseLevel("gr-test", bytes.buffer as ArrayBuffer);
    expect(again.info).toEqual(level.info);
    expect(again.floors.size).toBe(level.floors.size);
    expect([...again.walk.heights]).toEqual([...level.walk.heights]);
    expect(() => parseLevel("gr-test", bytes.slice(0, 2000).buffer)).toThrow("ends too early");
    expect(() => parseLevel("gr-test", new TextEncoder().encode("<!doctype html>").buffer as ArrayBuffer)).toThrow("Not a level");
  });

  it("can be played: enemies come through the tunnel and up the ramp to where the squad is", () => {
    const guards = [{ x: 2, y: 0, z: -25, yaw: 0 }, { x: -5, y: 4, z: 0, yaw: 0 }];
    const world = new World("coop", seededRandom(3), levelMap(pieces.level({ guards })));
    world.addPlayer(1, "Test");
    const squad = world.soldiers.filter((s) => s.team === 0);
    expect(squad.every((s) => Math.abs(s.body.y) < 0.1 && Math.hypot(s.body.x, s.body.z - 20) < 4)).toBe(true);
    const foes = world.soldiers.filter((s) => s.team === 1);
    expect(foes.map((s) => s.body.y)).toEqual([0, 4]);
    // The squad hides, so that they have to come and look.
    for (const s of squad) Object.assign(s.body, { x: -12 + s.id, z: 31 });
    const ai = new AiDirector(world.map, seededRandom(4));
    let nearest = Infinity;
    for (let i = 0; i < 30 * 40; i++) {
      if (i % 90 === 0) for (const s of foes) world.awareness.inform(s, squad[0].body);
      if (i % 3 === 0) world.setAiInputs(1, ai.think(0.1, world.roster(), world.rows(null), [], [], [], [1], world.awareness.rows(), [], [], [], world.jobRows()).filter((o) => world.soldiers[o.id].team === 1));
      world.step();
      for (const s of foes) if (s.life === Life.Active) nearest = Math.min(nearest, Math.hypot(s.body.x - squad[0].body.x, s.body.z - squad[0].body.z));
      if (i === 30 * 10) expect(foes.every((s) => Math.hypot(s.body.x - s.zone!.x, s.body.z - s.zone!.z) > 5)).toBe(true);
    }
    expect(nearest).toBeLessThan(20);
  });
});
