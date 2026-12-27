import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { CoverMove } from "../client/cover-move";
import { AiDirector } from "../shared/ai";
import { Cover } from "../shared/cover";
import { usualItem } from "../shared/items";
import { STANDARD } from "../shared/loadout";
import { buildMap } from "../shared/map-build";
import { sketch } from "../shared/maps/sketch";
import { distance2d, seededRandom } from "../shared/math";
import { parseClientMessage } from "../shared/protocol";
import { Button, createBody, type Input, Stance, type StanceId, stepBody } from "../shared/soldier";
import { STEALTH } from "../shared/stealth";
import { World } from "../shared/world";

const flat = (items: ReturnType<typeof usualItem>[] = []) =>
  buildMap({
    ...sketch({
      name: "Test", biome: "desert", hour: 12, size: 240, relief: 20, water: null, height: () => 5,
      zones: [{ x: -90, z: -90, radius: 1, count: 1 }],
      spawns: [{ x: 0, z: 40, yaw: 0 }, { x: 0, z: -80, yaw: 3.1 }],
      vehicles: [],
    }),
    items,
  });
const press = (more: Partial<Input> = {}): Input => ({ seq: 1, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0, stance: Stance.Stand, ...more });
const ALL = [Stance.Stand, Stance.Crouch, Stance.Prone];

describe("holding Shift", () => {
  it.each(ALL)("goes faster without leaving stance %i", (stance) => {
    const pace = (buttons: number) => {
      const map = flat();
      const b = createBody(STANDARD.assault, 0, 5, 40, 0);
      for (let i = 0; i < 60; i++) stepBody(map, b, STANDARD.assault, press({ mz: 1, buttons, stance }));
      expect(b.stance).toBe(stance);
      return Math.hypot(b.vx, b.vz);
    };
    expect(pace(Button.Sprint)).toBeGreaterThan(pace(0) * 1.4);
    expect(pace(Button.Sprint)).toBeGreaterThan(STEALTH.creep);
    expect(pace(Button.Sprint | Button.Aim)).toBeLessThan(pace(0));
  });
});

/** Player 1 leads three AI teammates. The first, soldier 1, has been in `stance` for a while. */
function squad(stance: StanceId, items: ReturnType<typeof usualItem>[] = []) {
  const w = new World("coop", seededRandom(5), flat(items));
  w.addPlayer(1, "A");
  const ai = new AiDirector(w.map, seededRandom(7));
  const mate = w.soldiers[1];
  let seq = 0;
  let own: StanceId = stance;
  const seen = { stances: new Set<StanceId>(), top: 0 };
  const run = (seconds: number, until = () => false) => {
    seen.stances.clear();
    seen.top = 0;
    let ticks = 0;
    for (; ticks < seconds * 30 && !until(); ticks++) {
      if (ticks % 3 === 0) w.setAiInputs(1, ai.think(0.1, w.roster(), w.rows(), w.orderRows(1), w.fleet.rows(), [], [0]));
      w.queueInput(1, press({ seq: ++seq, stance: own }), w.tick);
      w.step();
      seen.stances.add(mate.body.stance);
      seen.top = Math.max(seen.top, Math.hypot(mate.body.vx, mate.body.vz));
    }
    return ticks / 30;
  };
  run(3);
  return { w, mate, run, seen, stand: () => (own = Stance.Stand) };
}

describe("a teammate sent somewhere", () => {
  it.each(ALL)("keeps stance %i on the way and there, and hurries only when told to", (stance) => {
    const time = (fast: boolean) => {
      const { w, mate, run, seen } = squad(stance);
      expect(mate.body.stance).toBe(stance);
      const at = { x: mate.body.x - 12, y: 5, z: mate.body.z - 5 };
      w.placeMark(1, at, 1, null, null, fast);
      const took = run(40, () => distance2d(mate.body, at) < 2);
      expect(took).toBeLessThan(40);
      const { top } = seen;
      run(3);
      expect([...seen.stances]).toEqual([stance]);
      return { took, top };
    };
    const [walk, hurry] = [time(false), time(true)];
    expect(hurry.took).toBeLessThan(walk.took * 0.85);
    expect(hurry.top).toBeGreaterThan(walk.top * 1.3);
  });

  it("stays low after the player stands up, through every waypoint", () => {
    const { w, mate, run, seen, stand } = squad(Stance.Crouch);
    const [a, b] = [{ x: -10, y: 5, z: 36 }, { x: -18, y: 5, z: 30 }];
    w.setPath(1, 1, [a, b], true);
    stand();
    run(20, () => distance2d(mate.body, b) < 2);
    expect(distance2d(mate.body, b)).toBeLessThan(2);
    expect([...seen.stances]).toEqual([Stance.Crouch]);
    expect(seen.top).toBeGreaterThan(3);
  });

  it("gets up only to climb over something", () => {
    const walls = Array.from({ length: 24 }, (_, i) => ({ ...usualItem("sandbags", -66 + i * 6, 25) }));
    const { w, mate, run, seen } = squad(Stance.Prone, walls);
    const at = { x: mate.body.x, y: 5, z: 18 };
    w.placeMark(1, at, 1, null, null, true);
    run(60, () => distance2d(mate.body, at) < 2.5);
    expect(distance2d(mate.body, at)).toBeLessThan(2.5);
    expect(seen.stances.has(Stance.Stand)).toBe(false);
  });

  it("reads the pace from messages", () => {
    const mark = { t: "mark", x: 1, y: 5, z: 1, to: null, yaw: null, station: null };
    expect(parseClientMessage(JSON.stringify({ ...mark, fast: true }))).toMatchObject({ fast: true });
    expect(parseClientMessage(JSON.stringify({ ...mark, fast: "yes" }))).toMatchObject({ fast: false });
  });
});

describe("going to cover with Space", () => {
  const go = (stance: StanceId, buttons: number) => {
    const map = flat([{ ...usualItem("sandbags", 0, 28) }]);
    const body = createBody(STANDARD.assault, 0, 5, 38, 0);
    body.stance = stance;
    let own: StanceId = stance;
    const cover = new CoverMove(new THREE.Scene(), map, new THREE.Vector3(), (low) => (own = low ? Stance.Crouch : Stance.Stand));
    const from = { x: 0, y: 6.5, z: 38 };
    cover.look(0.2, body, { from, dir: new THREE.Vector3(0, 5.4 - 6.5, 28.4 - 38).normalize() }, { cars: [], guns: [], covers: [] });
    expect(cover.offer).not.toBeNull();
    cover.press(press({ stance, buttons }));
    const stances = new Set<StanceId>();
    let ticks = 0;
    for (; ticks < 900 && body.cover === Cover.None; ticks++) {
      stepBody(map, body, STANDARD.assault, cover.steer(press({ stance: own }), body, []));
      if (distance2d(body, { x: 0, z: 28 }) > 3) stances.add(body.stance);
    }
    expect(body.cover).not.toBe(Cover.None);
    for (let i = 0; i < 30; i++) stepBody(map, body, STANDARD.assault, cover.steer(press({ stance: own }), body, []));
    expect(body.cover).not.toBe(Cover.None);
    expect([...stances]).toEqual([stance]);
    return ticks;
  };
  it.each(ALL)("keeps stance %i on the way, and hurries with Shift", (stance) => {
    expect(go(stance, Button.Sprint)).toBeLessThan(go(stance, 0) * 0.85);
  });
});

describe("a patrol", () => {
  /** Average speed of someone on a route, in metres a second, leaving out the stops. */
  const pace = (posture: 0 | 1 | 2) => {
    const map = { ...flat(), guards: [{ x: -60, z: -60, yaw: 0, route: 0 }], routes: [{ end: "return" as const, points: [{ x: -60, z: -60 }, { x: 60, z: -60 }] }] };
    const w = new World("coop", seededRandom(5), map);
    w.addPlayer(1, "A");
    const guard = w.soldiers.find((s) => s.team === 1 && s.route === 0)!;
    const ai = new AiDirector(w.map, seededRandom(7));
    const speeds: number[] = [];
    for (let i = 0; i < 600; i++) {
      if (i % 3 === 0) w.setAiInputs(1, ai.think(0.1, w.roster(), w.rows(), [], [], [], [1], [], [], [], [], [], posture ? [[guard.id, posture]] : []));
      w.step();
      const speed = Math.hypot(guard.body.vx, guard.body.vz);
      if (i > 60 && speed > 0.5) speeds.push(speed);
    }
    return speeds.reduce((a, b) => a + b, 0) / speeds.length;
  };

  it("strolls at ease, and walks about twice as fast once something is up", () => {
    const [ease, wary, alert] = [pace(0), pace(1), pace(2)];
    expect(ease).toBeGreaterThan(0.8);
    expect(ease).toBeLessThan(1.2);
    expect(wary).toBeGreaterThan(ease * 1.6);
    expect(alert).toBeGreaterThan(ease * 1.6);
  });
});
