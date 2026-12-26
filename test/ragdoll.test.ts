import * as THREE from "three";
import { beforeAll, describe, expect, it } from "vitest";
import { EntryWounds } from "../client/entry-wounds";
import { Physics } from "../client/physics";
import { SoldierView } from "../client/soldier-view";
import { STANDARD } from "../shared/loadout";
import { applyImpact } from "../shared/impact";
import { type GameMap, terrainHeight } from "../shared/map";
import { createDesertMap } from "../shared/maps";
import type { HitZone, Input, LifeId } from "../shared/soldier";
import { bodyPoints, createBody, Life, Stance, stepBody } from "../shared/soldier";

const map: GameMap = createDesertMap();

beforeAll(() => {
  // Textures are painted on a canvas, which isn't needed to check movement.
  const image = (w: number, h: number) => ({ data: new Uint8ClampedArray((w || 1) * (h || 1) * 4) });
  const paint = new Proxy({}, { get: (_, key) => (String(key).endsWith("ImageData") ? image : () => undefined), set: () => true });
  Object.assign(globalThis, { document: { createElement: () => ({ getContext: () => paint, width: 1, height: 1 }) } });
});

interface Blow {
  zone: HitZone;
  /** Sideways offset and height. */
  at: [number, number];
  dir: [number, number, number];
  force: number;
  life?: LifeId;
}

const still: Input = { seq: 0, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0, stance: Stance.Stand };

/** One soldier on open ground, run by the real server rules and drawn by the real view. */
async function stage(x = 0, z = 64) {
  const physics = new Physics(map);
  await physics.start();
  physics.eye.set(x, 2, z);
  const body = createBody(STANDARD.assault, x, terrainHeight(map, x, z), z, 0);
  const view = new SoldierView({ id: 0, role: "assault", outfit: STANDARD.assault, team: 0, name: "A" }, map, physics, false);
  let life: LifeId = Life.Active;
  let frame = 0;
  const bone = (n: "head" | "chest" | "hips" | "handR" | "handL") => view.group.localToWorld(view.bone(n));
  const step = () => {
    if (frame++ % 2 === 0 && life === Life.Active) stepBody(map, body, STANDARD.assault, still);
    view.update(1 / 60, { ...body, life, hp: life === Life.Active ? 0.6 : 0, hidden: false, reloading: false, grip: 0, grenades: 0, injured: 0 });
    physics.update(1 / 60, [], [], false);
    view.settle();
  };
  const hit = ({ zone, at, dir, force, life: then = Life.Active }: Blow) => {
    const push = { at: { x: body.x + at[0], y: body.y + at[1], z: body.z - dir[2] * 0.1 }, dir: new THREE.Vector3(...dir), force };
    view.struck({ zone, at: new THREE.Vector3().copy(push.at), dir: push.dir, force });
    applyImpact(body, zone, push, 0.07);
    life = then;
    if (life !== Life.Active) Object.assign(body, { vx: 0, vz: 0, knock: 0, stagger: 0, twist: 0, tilt: 0 });
  };
  for (let i = 0; i < 20; i++) step();
  const height = (n: Parameters<typeof bone>[0]) => bone(n).y - terrainHeight(map, bone(n).x, bone(n).z);
  /** How far the barrel points above level, in radians. */
  const barrel = () => Math.asin(new THREE.Vector3(0, 0, -1).applyQuaternion(view.gunTurn()).y);
  const revive = () => {
    life = Life.Active;
    step();
  };
  return { physics, body, view, step, hit, revive, bone, height, barrel };
}

const sniper = (dir: Blow["dir"]): Blow => ({ zone: "body", at: [0.05, 1.3], dir, force: 2.8 });

describe("falling bodies", () => {
  it("fall the way they were hit, and lie where the server can hit them", async () => {
    for (const dir of [[0, 0, 1], [0, 0, -1], [1, 0, 0]] as Blow["dir"][]) {
      const s = await stage();
      s.hit(sniper(dir));
      for (let i = 0; i < 84; i++) s.step();
      expect(s.height("head")).toBeLessThan(0.5);
      const along = s.bone("head").sub(s.bone("hips")).dot(new THREE.Vector3(...dir));
      expect(along).toBeGreaterThan(0.25);
      const { chest, hips } = bodyPoints({ ...s.body });
      expect(s.bone("chest").distanceTo(new THREE.Vector3().copy(chest))).toBeLessThan(0.5);
      expect(s.bone("hips").distanceTo(new THREE.Vector3().copy(hips))).toBeLessThan(0.45);
      s.physics.dispose();
    }
  });

  it("put a hand down before the chest when falling forward", async () => {
    const s = await stage();
    s.hit(sniper([0, 0, -1]));
    let [hand, chest] = [Infinity, Infinity];
    for (let i = 0; i < 100; i++) {
      s.step();
      if (Math.min(s.height("handR"), s.height("handL")) < 0.15) hand = Math.min(hand, i);
      if (s.height("chest") < 0.28) chest = Math.min(chest, i);
    }
    expect(hand).toBeLessThan(chest);
  });

  it("get back up into the animated pose without a jump", async () => {
    const s = await stage();
    s.hit(sniper([0, 0, 1]));
    let last = s.bone("chest");
    let most = 0;
    for (let i = 0; i < 260; i++) {
      s.step();
      const now = s.bone("chest");
      most = Math.max(most, now.distanceTo(last));
      last = now;
    }
    expect(s.height("head")).toBeGreaterThan(1.4);
    expect(most).toBeLessThan(0.16);
    expect(s.physics.actors.size).toBe(0);
  });

  it("stay on their feet after one rifle round", async () => {
    const s = await stage();
    s.hit({ zone: "body", at: [0.17, 1.35], dir: [0, 0, 1], force: 1 });
    let lowest = Infinity;
    for (let i = 0; i < 120; i++) {
      s.step();
      lowest = Math.min(lowest, s.height("head"));
    }
    expect(lowest).toBeGreaterThan(1.2);
  });

  it("visibly reel from one rifle round with the barrel kept down", async () => {
    const s = await stage();
    const lean = () => Math.abs(s.bone("head").z - s.body.z);
    const before = lean();
    s.hit({ zone: "body", at: [0, 1.35], dir: [0, 0, 1], force: 1 });
    let [most, highest] = [0, -Infinity];
    for (let i = 0; i < 60; i++) {
      s.step();
      most = Math.max(most, lean() - before);
      highest = Math.max(highest, s.barrel());
    }
    expect(most).toBeGreaterThan(0.12);
    expect(highest).toBeLessThan(0.25);
  });

  it("stay near the hitboxes all the way through a big blast", async () => {
    for (const angle of [0.4, 2.1, 4]) {
      const s = await stage();
      s.hit({ zone: "body", at: [0, 1], dir: [Math.sin(angle) * 0.9, 0.44, Math.cos(angle) * 0.9], force: 5 });
      for (let i = 0; i < 170; i++) {
        s.step();
        expect(s.bone("chest").distanceTo(new THREE.Vector3().copy(bodyPoints({ ...s.body }).chest))).toBeLessThan(0.95);
      }
      s.physics.dispose();
    }
  });

  it("stop costing anything once dead and still, until something explodes beside them", async () => {
    const s = await stage();
    s.hit({ ...sniper([0, 0, 1]), life: Life.Dead });
    for (let i = 0; i < 780; i++) s.step();
    const bodies = s.physics.world!.bodies.len();
    expect(bodies).toBeLessThan(5);
    const before = s.bone("hips");
    s.view.blast(before.clone().add(new THREE.Vector3(0.8, 0, 0)), 5);
    for (let i = 0; i < 60; i++) s.step();
    expect(s.bone("hips").distanceTo(before)).toBeGreaterThan(0.5);
  });

  it("trail behind whoever drags them away, and lie still again afterwards", async () => {
    const s = await stage();
    s.hit({ ...sniper([0, 0, 1]), life: Life.Dead });
    for (let i = 0; i < 400; i++) s.step();
    expect(s.view.restingPlace).not.toBeNull();
    for (let i = 0; i < 360; i++) {
      s.body.x += 1.1 / 60;
      s.body.y = terrainHeight(map, s.body.x, s.body.z);
      s.step();
    }
    expect(s.bone("chest").setY(0).distanceTo(new THREE.Vector3(s.body.x, 0, s.body.z))).toBeLessThan(0.6);
    expect(s.bone("hips").x).toBeLessThan(s.bone("chest").x);
    expect(s.height("chest")).toBeGreaterThan(0.1);
    for (let i = 0; i < 400; i++) s.step();
    expect(s.view.restingPlace!.distanceTo(new THREE.Vector3(s.body.x, s.body.y, s.body.z))).toBeLessThan(1.2);
    s.physics.dispose();
  });

  it("come apart where they are torn, and are whole again when they come back", async () => {
    const s = await stage();
    s.hit({ ...sniper([0, 0, 1]), life: Life.Dead });
    s.view.maim({ off: ["foreL", "shinR"], gone: ["head"] });
    const mesh = s.view.group.children[0] as THREE.SkinnedMesh;
    const whole = mesh.geometry;
    for (let i = 0; i < 5; i++) s.step();
    expect(s.view.takeTorn()).toMatchObject({ off: ["foreL", "shinR"], gone: ["head"] });
    expect(s.view.takeTorn()).toBeNull();
    expect(mesh.geometry).not.toBe(whole);
    // A blast throws the pieces their own ways, also after they were lying still.
    for (let i = 0; i < 780; i++) s.step();
    expect(s.view.restingPlace).not.toBeNull();
    s.view.blast(s.bone("chest").add(new THREE.Vector3(0.6, -0.1, 0)), 7);
    for (let i = 0; i < 90; i++) s.step();
    expect(s.bone("handL").distanceTo(s.bone("chest"))).toBeGreaterThan(0.85);
    expect(s.bone("handR").distanceTo(s.bone("chest"))).toBeLessThan(0.85);
    s.revive();
    expect(mesh.geometry).toBe(whole);
    expect(s.bone("handL").distanceTo(s.bone("chest"))).toBeLessThan(0.85);
    s.physics.dispose();
  });

  it("carry an entry wound where they were shot, until it is treated or gone with the limb", async () => {
    const s = await stage();
    const scene = new THREE.Scene();
    scene.add(s.view.group);
    const wounds = new EntryWounds(scene);
    const spot = (x: number, y: number) => new THREE.Vector3(s.body.x + x, s.body.y + y, s.body.z - 0.24);
    const back = new THREE.Vector3(0, 0, 1);
    wounds.add(s.view, spot(0, 1.3), back, 1);
    wounds.add(s.view, spot(0.1, 0.4), back, 1);
    // Beside the drawn body, but still a hit.
    wounds.add(s.view, spot(0.23, 1.2), back, 1);
    expect(wounds.count).toBe(3);
    const mesh = scene.children[1] as THREE.InstancedMesh;
    const place = () => {
      wounds.update(1 / 60);
      const at = new THREE.Matrix4();
      mesh.getMatrixAt(0, at);
      return new THREE.Vector3().setFromMatrixPosition(at);
    };
    expect(place().distanceTo(s.bone("chest"))).toBeLessThan(0.35);
    s.hit({ ...sniper([0, 0, 1]), life: Life.Dead });
    for (let i = 0; i < 120; i++) s.step();
    expect(place().distanceTo(s.bone("chest"))).toBeLessThan(0.35);
    s.view.maim({ off: [], gone: ["legR", "legL"] });
    for (let i = 0; i < 3; i++) s.step();
    wounds.update(1 / 60);
    expect(wounds.count).toBe(2);
    wounds.heal(s.view);
    expect(wounds.count).toBe(0);
    s.physics.dispose();
  });

  it("keep their limbs when only wounded", async () => {
    const s = await stage();
    s.hit({ ...sniper([0, 0, 1]), life: Life.Downed });
    s.view.maim({ off: ["armL"], gone: [] });
    for (let i = 0; i < 120; i++) s.step();
    expect(s.view.takeTorn()).toBeNull();
    s.physics.dispose();
  });

  it("knock down someone who drops too far, but not off a step", async () => {
    const [high, low] = [createBody(STANDARD.assault, 0, 0, 64, 0), createBody(STANDARD.assault, 0, 0, 64, 0)];
    high.y = terrainHeight(map, 0, 64) + 3;
    low.y = terrainHeight(map, 0, 64) + 1;
    let [highest, lowest] = [0, 0];
    for (let i = 0; i < 40; i++) {
      for (const b of [high, low]) stepBody(map, b, STANDARD.assault, still);
      highest = Math.max(highest, high.knock);
      lowest = Math.max(lowest, low.knock);
    }
    expect(highest).toBeGreaterThan(2);
    expect(lowest).toBe(0);
  });
});
