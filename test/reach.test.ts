import { beforeAll, expect, it } from "vitest";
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
    view.update(1 / 60, { ...body, life: Life.Active, hp: 1, hidden: false, reloading: false, grip: 0 });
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

it("legs hardly ever lock on the move", () => {
  for (const way of [{ mz: 1 }, { mz: -1 }, { mx: 1 }, { mx: -1 }]) {
    expect(stretches(way).legs).toBeLessThan(0.05);
    expect(stretches({ ...way, buttons: Button.Aim }).legs).toBeLessThan(0.12);
  }
});
