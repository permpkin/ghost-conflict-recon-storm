import * as THREE from "three";
import { beforeAll, describe, expect, it } from "vitest";
import { Dangle } from "../client/dangle";
import { Physics } from "../client/physics";
import { ARM, type BoneName, LEG } from "../client/rig";
import { SoldierView } from "../client/soldier-view";
import { STANDARD } from "../shared/loadout";
import { terrainHeight } from "../shared/map";
import { createDesertMap } from "../shared/maps";
import { Button, createBody, type Input, Life, Stance, stepBody } from "../shared/soldier";

const map = createDesertMap();

beforeAll(() => {
  // Textures are painted on a canvas, which isn't needed to check movement.
  const image = (w: number, h: number) => ({ data: new Uint8ClampedArray((w || 1) * (h || 1) * 4) });
  const paint = new Proxy({}, { get: (_, key) => (String(key).endsWith("ImageData") ? image : () => undefined), set: () => true });
  Object.assign(globalThis, { document: { createElement: () => ({ getContext: () => paint, width: 1, height: 1 }) } });
});

/** How straight arms and legs are over a second and a half, where 1 is a locked joint. */
function stretches(input: Partial<Input>) {
  const [x, z] = [0, 64];
  const body = createBody(STANDARD.assault, x, terrainHeight(map, x, z), z, 0);
  const view = new SoldierView({ id: 0, role: "assault", outfit: STANDARD.assault, team: 0, name: "A" }, map, new Physics(map), false);
  const [arms, legs]: number[][] = [[], []];
  const between = (a: BoneName, b: BoneName) => view.bone(a).distanceTo(view.bone(b));
  for (let i = 0; i < 180; i++) {
    if (i % 2 === 0) stepBody(map, body, STANDARD.assault, { seq: 0, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0, stance: Stance.Stand, ...input });
    view.update(1 / 60, { ...body, life: Life.Active, hp: 1, hidden: false, reloading: false, grip: 0, grenades: 0, injured: 0 });
    if (i < 90) continue;
    for (const k of ["R", "L"] as const) {
      arms.push(between(`arm${k}`, `hand${k}`) / (ARM.upper + ARM.lower));
      legs.push(between(`leg${k}`, `foot${k}`) / (LEG.upper + LEG.lower));
    }
  }
  view.dispose();
  return { arms: Math.max(...arms), legs: legs.filter((l) => l > 0.99).length / legs.length };
}

it("elbows stay bent with both hands on the gun, and knees while standing", () => {
  for (const buttons of [0, Button.Aim, Button.LeftShoulder, Button.Aim | Button.Sidearm]) {
    for (const stance of [Stance.Stand, Stance.Crouch, Stance.Prone]) {
      const { arms, legs } = stretches({ buttons, stance });
      expect(arms).toBeLessThan(0.98);
      expect(legs).toBe(0);
    }
  }
});

it("knees never lock on the move", () => {
  for (const way of [{ mz: 1 }, { mz: -1 }, { mx: 1 }, { mx: -1 }]) {
    expect(stretches(way).legs).toBe(0);
    expect(stretches({ ...way, buttons: Button.Aim }).legs).toBe(0);
  }
});

it("a limp shows as a dip of the body in every other step", () => {
  /** How far the hips go up and down on level ground while walking, in metres. */
  const dip = (injured: number) => {
    const level = { ...map, heights: new Float32Array(map.heights.length), boxes: [] as typeof map.boxes };
    const view = new SoldierView({ id: 0, role: "assault", outfit: STANDARD.assault, team: 0, name: "A" }, level, new Physics(level), false);
    const body = createBody(STANDARD.assault, 0, 0, 64, 0);
    const heights: number[] = [];
    for (let i = 0; i < 180; i++) {
      body.z -= 2 / 60;
      view.update(1 / 60, { ...body, life: Life.Active, hp: 1, hidden: false, reloading: false, grip: 0, grenades: 0, injured });
      if (i >= 60) heights.push(view.bone("hips").y);
    }
    view.dispose();
    return Math.max(...heights) - Math.min(...heights);
  };
  const [well, right, left] = [dip(0), dip(2), dip(4)];
  for (const bad of [right, left]) expect(bad).toBeGreaterThan(well + 0.05);
});

describe("limbs that hang", () => {
  const swing = (bends: 1 | -1, seconds: number, rootAt: (t: number) => THREE.Vector3, floor = -10) => {
    const limb = new Dangle(0.28, 0.26, bends);
    const root = rootAt(0);
    limb.start(root, root.clone().add(new THREE.Vector3(0, 0, -0.28)), root.clone().add(new THREE.Vector3(0, 0, -0.54)));
    const ends: THREE.Vector3[] = [];
    for (let t = 1 / 60; t <= seconds; t += 1 / 60) {
      const at = rootAt(t);
      limb.update(1 / 60, { root: at, front: new THREE.Vector3(0, 0, -1), out: new THREE.Vector3(1, 0, 0), floor });
      expect(limb.mid.distanceTo(at)).toBeLessThan(0.3);
      expect(limb.end.distanceTo(limb.mid)).toBeLessThan(0.3);
      expect(limb.end.y).toBeGreaterThan(floor - 0.03);
      ends.push(limb.end.clone().sub(at));
    }
    return ends;
  };

  it("swing for a while, then come to rest straight down", () => {
    const ends = swing(-1, 8, () => new THREE.Vector3(0, 1.4, 0));
    const reach = (from: number, to: number) => Math.max(...ends.slice(from, to).map((e) => Math.abs(e.z)));
    expect(reach(30, 120)).toBeGreaterThan(0.1);
    expect(reach(420, 480)).toBeLessThan(0.05);
    expect(ends.at(-1)!.y).toBeLessThan(-0.5);
  });

  it("don't stream behind a steady run, and survive a jump across the map", () => {
    const ends = swing(-1, 8, (t) => new THREE.Vector3(t > 7 ? 100 : 0, 1.4, -5 * t));
    expect(Math.abs(ends.at(-1)!.z)).toBeLessThan(0.08);
  });

  it("drag behind when they touch the ground", () => {
    const ends = swing(1, 6, (t) => new THREE.Vector3(0, 0.46, -2 * t), 0);
    expect(ends.at(-1)!.z).toBeGreaterThan(0.1);
  });
});
