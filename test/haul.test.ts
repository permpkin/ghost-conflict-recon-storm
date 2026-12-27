import { describe, expect, it } from "vitest";
import { offerInSight, type Surroundings } from "../client/stations";
import type { SoldierState } from "../client/soldier-view";
import { AiDirector } from "../shared/ai";
import { canReachBody, HAUL, hidingSpot, isTuckedAway } from "../shared/haul";
import { Grip, HAUL_SPEED } from "../shared/hold";
import type { Foliage, GameMap } from "../shared/map";
import { createDesertMap } from "../shared/maps";
import { distance2d, seededRandom } from "../shared/math";
import { parseClientMessage } from "../shared/protocol";
import { Button, type Input, Life, Stance } from "../shared/soldier";
import { World } from "../shared/world";

const desert = createDesertMap();
const bush = (x: number, z: number): Foliage => ({ kind: "bush", x, z, rx: 1.6, rz: 1.6, h: 1.4 });
const G = Button.Use | Button.Ride;

/** A player at (0, 0) beside a dead guard, with one teammate. */
function scene(foliage: Foliage[] = [bush(0, 15)], more: Partial<GameMap> = {}) {
  const map: GameMap = { ...desert, sight: 1, hour: 12, heights: new Float32Array(desert.heights.length), ground: null, boxes: [], zones: [], vehicles: [], routes: [], crates: [], sites: [], foliage, guards: [{ x: 0, z: -1.3, yaw: 0 }, { x: 85, z: -85, yaw: 0 }], ...more };
  const w = new World("coop", seededRandom(3), map);
  w.addPlayer(1, "A");
  const me = w.soldiers[w.players.get(1)!.soldier!];
  const mates = w.soldiers.filter((s) => s.team === 0 && s !== me);
  const [mate, ...rest] = mates;
  for (const s of w.soldiers) s.body.y = 0;
  for (const s of rest) s.life = Life.Dead;
  const [dead, guard] = w.soldiers.filter((s) => s.team === 1);
  Object.assign(dead, { life: Life.Dead, hp: 0 });
  Object.assign(me.body, { x: 0, z: 0, yaw: 0 });
  Object.assign(mate.body, { x: 6, z: 0 });
  const ai = new AiDirector(w.map, seededRandom(8));
  let seq = 0;
  let ticks = 0;
  const step = (input: Partial<Input> = {}) => {
    w.queueInput(1, { seq: ++seq, mx: 0, mz: 0, yaw: me.body.yaw, pitch: 0, buttons: 0, stance: Stance.Stand, ...input }, w.tick);
    if (ticks++ % 3 === 0) w.setAiInputs(1, ai.think(0.1, w.roster(), w.rows(), w.orderRows(1), w.fleet.rows(), [], [0, 1], w.awareness.rows(), [], [], [], w.jobRows(), w.postureRows()));
    w.step();
    ai.hear(w.takeEvents());
  };
  /** Seconds until `done`, or Infinity. */
  const run = (seconds: number, done: () => boolean, input: Partial<Input> = {}): number => {
    for (let i = 0; i < seconds * 30; i++) {
      step(input);
      if (done()) return i / 30;
    }
    return Infinity;
  };
  const hide = (to: number | null = null) => w.placeMark(1, dead.body, to, null, { kind: "hide", on: dead.id });
  return { w, me, mate, dead, guard, step, run, hide };
}

describe("dragging a body", () => {
  it("brings it along at a slow walk until G is pressed again", () => {
    const { me, dead, step } = scene();
    step({ buttons: G });
    expect([me.body.hold, dead.body.hold]).toEqual([Grip.Hauling, Grip.Held]);
    // Still holding the key does nothing more.
    step({ buttons: G });
    expect(me.body.hold).toBe(Grip.Hauling);
    let fastest = 0;
    for (let i = 0; i < 90; i++) {
      step({ mz: -1, buttons: Button.Sprint });
      fastest = Math.max(fastest, Math.hypot(me.body.vx, me.body.vz));
    }
    expect(fastest).toBeLessThanOrEqual(HAUL_SPEED + 0.01);
    expect(me.body.z).toBeGreaterThan(4);
    expect(distance2d(me.body, dead.body)).toBeLessThan(HAUL.gap + 0.1);
    step({ buttons: G });
    expect([me.body.hold, dead.body.hold]).toEqual([Grip.None, Grip.None]);
    const { x, z } = dead.body;
    for (let i = 0; i < 30; i++) step({ mz: -1 });
    expect(dead.body).toMatchObject({ x, z });
  });

  it("ends when both hands are needed, and when the one dragging goes down", () => {
    const { me, dead, step, w } = scene();
    for (const button of [Button.Fire, Button.Aim, Button.Reload, Button.Throw]) {
      step({ buttons: G });
      expect(me.body.hold).toBe(Grip.Hauling);
      step({ buttons: button });
      expect(me.body.hold).toBe(Grip.None);
      step();
    }
    step({ buttons: G });
    me.life = Life.Downed;
    step();
    expect(dead.body.hold).toBe(Grip.None);
    expect(w.jobRows()).toEqual([]);
  });

  it("needs a dead enemy in reach and in front", () => {
    const { me, mate, dead, step } = scene();
    dead.life = Life.Active;
    dead.body.yaw = Math.PI;
    expect(canReachBody(desert, { x: 0, y: 0, z: 0, yaw: Math.PI }, { x: 0, y: 0, z: -1.3 })).toBe(false);
    Object.assign(mate, { life: Life.Dead });
    Object.assign(dead.body, { x: 40, z: 40 });
    Object.assign(mate.body, { x: 0, z: -1 });
    step({ buttons: G });
    expect(me.body.hold).toBe(Grip.None);
  });

  it("keeps guards from finding it", () => {
    const seen = (hidden: boolean) => {
      const { w, dead, guard, me, mate, run } = scene();
      Object.assign(me.body, { x: -85, z: 85 });
      Object.assign(mate.body, { x: -83, z: 85 });
      Object.assign(dead.body, hidden ? { x: 0, z: 15 } : { x: 6, z: 15 });
      Object.assign(guard.body, { x: 3, z: 30, yaw: 0 });
      expect(isTuckedAway(w.map, dead.body)).toBe(hidden);
      return run(4, () => w.jobRows().length > 0);
    };
    expect(seen(false)).toBeLessThan(4);
    expect(seen(true)).toBe(Infinity);
  });
});

describe("telling a teammate to hide a body", () => {
  it("has them drag it into foliage and then follow again", () => {
    const { w, me, mate, dead, run, hide } = scene();
    hide();
    expect(mate.order.kind).toBe("hide");
    expect(run(15, () => mate.body.hold === Grip.Hauling)).toBeLessThan(15);
    expect(run(40, () => mate.order.kind === "follow")).toBeLessThan(40);
    expect(isTuckedAway(w.map, dead.body)).toBe(true);
    expect(mate.body.hold).toBe(Grip.None);
    expect(me.body.hold).toBe(Grip.None);
  });

  it("sends whoever was holding back to their place", () => {
    const { w, mate, run, hide } = scene();
    w.setOrder(1, "hold", mate.id);
    const { x, z } = mate.body;
    hide(mate.id);
    expect(run(60, () => mate.order.kind === "go")).toBeLessThan(60);
    expect(run(30, () => distance2d(mate.body, { x, z }) < 2)).toBeLessThan(30);
  });

  it("sends the soldiers of a commander, who follow nobody, back to where they stood", () => {
    const { w, mate, hide } = scene();
    w.players.get(1)!.commands = true;
    const { x, z } = mate.body;
    hide(mate.id);
    expect(mate.order).toMatchObject({ kind: "hide", then: { kind: "go", x, z } });
  });

  it("is called off by any other order, which leaves the body there", () => {
    const { w, mate, dead, run, hide } = scene();
    hide();
    expect(run(15, () => mate.body.hold === Grip.Hauling)).toBeLessThan(15);
    w.setOrder(1, "follow", mate.id);
    run(0.1, () => false);
    expect([mate.body.hold, dead.body.hold]).toEqual([Grip.None, Grip.None]);
  });

  it("ignores the living, friends, the hidden and ids that don't exist", () => {
    const { w, mate, dead, guard, me } = scene();
    for (const on of [guard.id, me.id, 9999]) {
      w.placeMark(1, dead.body, null, null, { kind: "hide", on });
      expect(mate.order.kind).toBe("follow");
    }
    Object.assign(dead.body, { x: 0, z: 15 });
    w.placeMark(1, dead.body, null, null, { kind: "hide", on: dead.id });
    expect(mate.order.kind).toBe("follow");
    const mark = (on: unknown) => parseClientMessage(JSON.stringify({ t: "mark", x: 0, y: 0, z: 0, to: null, yaw: null, station: { kind: "hide", on } }));
    expect(mark(3)).toMatchObject({ station: { kind: "hide", on: 3 } });
    for (const on of [-1, 1.5, "3", null]) expect(mark(on)).toBeNull();
  });

  it("finds a sheltered place where nothing grows", () => {
    const wall = (x: number, z: number, hx: number, hz: number) => ({ x, y: 1.5, z, hx, hy: 1.5, hz, kind: "wall" as const });
    const { w, dead } = scene([], { boxes: [wall(8, -3.5, 3, 0.2), wall(10.5, -1.3, 0.2, 2.4)] });
    const spot = hidingSpot(w.map, (x, z) => !w.map.boxes.some((b) => Math.abs(x - b.x) < b.hx + 0.6 && Math.abs(z - b.z) < b.hz + 0.6), dead.body)!;
    expect(distance2d(spot, { x: 8, z: -1.3 })).toBeLessThan(3);
  });
});

it("offers to hide a body that is pointed at, unless it is hidden already", () => {
  const { w } = scene();
  const offer = (z: number) => {
    const around: Surroundings = { map: w.map, cars: [], guns: [], people: [{ x: 0, y: 0, z, life: Life.Dead, grip: 0 } as SoldierState], alarmed: new Set() };
    const from = { x: 0, y: 1.6, z: z - 6 };
    return offerInSight({ from, dir: { x: 0, y: -1.4 / Math.hypot(1.4, 6), z: 6 / Math.hypot(1.4, 6) } }, 6.2, around, 1, () => false, () => true);
  };
  expect(offer(0)).toEqual({ kind: "hide", on: 0 });
  expect(offer(15)).toBeNull();
});
