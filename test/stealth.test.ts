import { describe, expect, it } from "vitest";
import { AiDirector, FIELD_OF_VIEW, FOCUS } from "../shared/ai";
import { ALERT } from "../shared/awareness";
import type { Box, Foliage, GameMap } from "../shared/map";
import { createDesertMap } from "../shared/maps";
import { seededRandom } from "../shared/math";
import { Button, type Input, Life, Stance, type StanceId } from "../shared/soldier";
import { footNoise, foliageBetween, isHidden, lightAt, STEALTH, visibility } from "../shared/stealth";
import { World } from "../shared/world";

const desert = createDesertMap();
const flat = (more: Partial<GameMap> = {}): GameMap => ({
  ...desert, sight: 1, hour: 12, heights: new Float32Array(desert.heights.length), boxes: [], zones: [], guards: [], vehicles: [], routes: [], foliage: [], ...more,
});
const tuft: Foliage = { kind: "grass", x: 0, z: 0, rx: 3, rz: 3, h: 1.3 };
const still = (seq: number, more: Partial<Input> = {}): Input => ({ seq, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0, stance: Stance.Stand, ...more });

/** One enemy at the origin looking north (-Z) at a player `distance` metres away. */
function watch(map: GameMap, distance: number, stance: StanceId, { yaw = 0, mates = false, gazes = false } = {}) {
  const w = new World("coop", seededRandom(4), { ...map, guards: [{ x: 0, z: 0, yaw }] });
  w.addPlayer(1, "A");
  const me = w.soldiers[0];
  const foe = w.soldiers.find((s) => s.team === 1)!;
  for (const s of w.soldiers) {
    if (s.team === 0 && s !== me && !mates) s.life = Life.Dead;
    s.body.y = 0;
  }
  Object.assign(foe.body, { x: 0, z: 0, yaw });
  Object.assign(me.body, { x: 0, z: -distance, yaw: Math.PI, stance });
  const ai = new AiDirector(w.map, seededRandom(8));
  let seq = 0;
  /** Seconds until the enemy recognises somebody, or null. */
  const run = (seconds: number, input: Partial<Input> = {}): number | null => {
    for (let i = 0; i < seconds * 30; i++) {
      w.queueInput(1, still(++seq, { yaw: Math.PI, stance, ...input }), w.tick);
      if (i % 3 === 0) w.setAiInputs(1, ai.think(0.1, w.roster(), w.rows(), w.orderRows(1), [], [], undefined, w.awareness.rows(), [], [], [], w.jobRows()));
      w.step();
      // They would look around by themselves.
      if (gazes) foe.body.yaw = yaw;
      ai.hear(w.takeEvents());
      if (w.awareness.rows().some((r) => r[4] === 2)) return i / 30;
    }
    return null;
  };
  return { w, me, foe, run };
}

describe("light", () => {
  it("falls in shadow, under trees and roofs, and at night", () => {
    const at = { x: 0, y: 1, z: 0 };
    const wall: Box = { x: 0, y: 5, z: -3, hx: 8, hy: 5, hz: 0.2, kind: "wall" };
    const tree: Box = { x: 0, y: 3.5, z: -1, hx: 0.2, hy: 3.5, hz: 0.2, kind: "trunk", look: "oak" };
    const roof: Box = { x: 0, y: 3, z: 0, hx: 4, hy: 0.1, hz: 4, kind: "roof" };
    const open = lightAt(flat(), at);
    expect(open).toBe(1);
    // The sun stands to the north, so these are between it and the soldier.
    const shade = lightAt(flat({ boxes: [wall], hour: 9 }), at);
    expect(shade).toBeLessThan(0.7);
    expect(lightAt(flat({ boxes: [tree] }), at)).toBeLessThan(0.7);
    expect(lightAt(flat({ boxes: [roof] }), at)).toBeLessThan(shade);
    expect(lightAt(flat({ hour: 0 }), at)).toBeLessThan(0.4);
  });
});

describe("what an enemy notices", () => {
  it("is a standing runner far away in the sun, but not someone creeping in the dark", () => {
    expect(watch(flat(), 28, Stance.Stand, { gazes: true }).run(6, { mz: -1 })).not.toBeNull();
    const night = flat({ hour: 0, sight: 0.55 });
    expect(watch(night, 14, Stance.Crouch).run(6)).toBeNull();
    expect(watch(night, 6, Stance.Stand, { gazes: true }).run(6)).not.toBeNull();
    expect(watch(night, 2.5, Stance.Crouch).run(3)).not.toBeNull();
  });

  it("is less, and later, to the side than in the narrow middle of their view", () => {
    const seen = (distance: number, off: number) => watch(flat(), distance, Stance.Stand, { yaw: off, gazes: true }).run(6, { mx: 0.1 });
    const [middle, side] = [seen(12, FOCUS.side - 0.05), seen(12, FOCUS.side + 0.1)];
    expect(side).toBeGreaterThan(middle! * 2);
    expect(seen(22, 0)).not.toBeNull();
    expect(seen(22, 0.6)).toBeNull();
    expect(seen(8, FIELD_OF_VIEW.usual + 0.1)).toBeNull();
  });

  it("takes longer the further away someone is", () => {
    const near = watch(flat(), 6, Stance.Stand).run(8)!;
    const far = watch(flat(), 18, Stance.Stand).run(8)!;
    expect(near).toBeLessThan(0.7);
    expect(far).toBeGreaterThan(near * 2);
  });

  it("excludes someone low and slow in foliage until very close, or until they shoot", () => {
    const at = (z: number) => flat({ foliage: [{ ...tuft, z }] });
    expect(watch(at(-10), 10, Stance.Crouch).run(6)).toBeNull();
    expect(watch(at(-10), 10, Stance.Stand).run(6)).not.toBeNull();
    expect(watch(at(-2.5), 2.5, Stance.Crouch).run(3)).not.toBeNull();
    const map = at(0);
    expect(isHidden(map, { x: 1, z: 1 }, Stance.Crouch, STEALTH.creep, false)).toBe(true);
    expect(isHidden(map, { x: 1, z: 1 }, Stance.Crouch, 2.3, false)).toBe(false);
    expect(isHidden(map, { x: 1, z: 1 }, Stance.Crouch, 0, true)).toBe(false);
    expect(isHidden({ ...map, foliage: [{ ...tuft, h: 0.6 }] }, { x: 1, z: 1 }, Stance.Crouch, 0, false)).toBe(false);
  });

  it("is blurred by foliage in between", () => {
    const map = flat({ foliage: [{ ...tuft, z: -5 }] });
    expect(foliageBetween(map, { x: 0, y: 1, z: 0 }, { x: 0, y: 1, z: -10 })).toBeCloseTo(5.5, 0);
    expect(foliageBetween(map, { x: 0, y: 2, z: 0 }, { x: 0, y: 2, z: -10 })).toBe(0);
    expect(foliageBetween(map, { x: 5, y: 1, z: 0 }, { x: 5, y: 1, z: -10 })).toBe(0);
  });

  it("depends on light, stance, movement and shooting", () => {
    const base = visibility(1, Stance.Stand, 4, false);
    expect(visibility(0.2, Stance.Stand, 4, false)).toBeLessThan(base);
    expect(visibility(1, Stance.Prone, 4, false)).toBeLessThan(base);
    expect(visibility(1, Stance.Stand, 0, false)).toBeLessThan(base);
    expect(visibility(0.1, Stance.Prone, 0, true)).toBeGreaterThan(base);
  });
});

describe("noise", () => {
  it("carries further the faster someone moves, and further through leaves", () => {
    const at = (speed: number, map = flat()) => footNoise(map, { x: 0, z: 0, vx: speed, vz: 0, stance: Stance.Stand });
    expect(at(0)).toBe(0);
    expect(at(1)).toBeLessThan(1);
    expect(at(4.2)).toBeGreaterThan(10);
    expect(at(6.4)).toBeGreaterThan(at(4.2) * 2);
    expect(at(4.2, flat({ foliage: [tuft] }))).toBeGreaterThan(at(4.2));
  });

  it("brings an enemy to check behind them, without raising the alarm", () => {
    // Facing away, so only sound can tell.
    const listen = (distance: number, stance: StanceId, input: Partial<Input>) => {
      const { w, foe } = watch(flat(), distance, stance, { yaw: Math.PI });
      for (let i = 1; i < 25; i++) {
        w.queueInput(1, still(i, { yaw: Math.PI / 2, stance, ...input }), w.tick);
        w.step();
      }
      return w.awareness.rows().filter((r) => r[0] === foe.id);
    };
    expect(listen(14, Stance.Stand, { mz: 1, buttons: Button.Sprint })).toMatchObject([{ 4: 0, 5: null }]);
    expect(listen(8, Stance.Crouch, { mz: 0.4 })).toEqual([]);
  });

  it("is an attack when the bullet lands close by", () => {
    const { w, me, foe } = watch(flat(), 80, Stance.Stand);
    w.awareness.heard(0, me.body, ALERT.hearing, { x: 60, z: 0 });
    expect(w.awareness.rows()).toEqual([]);
    w.awareness.heard(0, me.body, ALERT.hearing, { x: 1, z: 0 });
    // One shot leaves them confused, and the call starts once they have come round.
    expect(w.awareness.rows()[0]).toMatchObject({ 0: foe.id, 4: 3, 5: null });
    for (let i = 0; i < 8 * 30 && w.awareness.confused(foe.id); i++) w.step();
    expect(w.awareness.rows()[0]).toMatchObject({ 0: foe.id, 4: 1 });
    expect(w.awareness.rows()[0][5]).toBeCloseTo(ALERT.callTime, 0);
  });

  it("isn't needed to send someone to a place", () => {
    const { w, foe } = watch(flat(), 80, Stance.Stand);
    w.awareness.inform(foe, { x: 50, z: 50 });
    expect(w.awareness.rows()[0]).toMatchObject({ 0: foe.id, 4: 1, 5: null });
  });
});

describe("squads", () => {
  it("lie low with a hiding player and hold fire until there is shooting", () => {
    const map = flat({ foliage: [{ ...tuft, z: -22, rx: 5, rz: 5 }] });
    const { w, me, foe, run } = watch(map, 22, Stance.Crouch, { mates: true });
    w.soldiers.slice(1, 4).forEach((s, i) => Object.assign(s.body, { x: i * 1.5 - 1.5, z: -26, yaw: Math.PI, stance: Stance.Crouch }));
    expect(run(8)).toBeNull();
    expect(foe.hp).toBe(100);
    expect(w.soldiers.slice(1, 4).every((s) => s.body.stance !== Stance.Stand)).toBe(true);
    const { firedAt } = me;
    for (let i = 0; i < 180 && foe.life === Life.Active; i++) run(1 / 30, { buttons: i % 10 === 0 ? 1 : 0 });
    expect(me.firedAt).toBeGreaterThan(firedAt);
    expect(foe.life).toBe(Life.Dead);
  });

  it("leave the first shot to a player who is on their feet, unless an enemy comes close", () => {
    const fight = (distance: number) => {
      const { w, foe, run } = watch(flat(), distance, Stance.Stand, { yaw: Math.PI, mates: true });
      w.soldiers.slice(1, 4).forEach((s, i) => Object.assign(s.body, { x: i * 1.5 - 1.5, z: -distance - 2, yaw: Math.PI }));
      run(2.5);
      return w.soldiers.slice(1, 4).some((s) => s.firedAt > 0) || foe.life !== Life.Active;
    };
    expect(fight(45)).toBe(false);
    expect(fight(18)).toBe(true);
  });

  it("keep hidden players out of the other side's snapshots in versus", () => {
    const map = flat({ foliage: [{ ...tuft, z: -12 }] });
    const w = new World("versus", seededRandom(3), map);
    w.addPlayer(1, "A");
    w.addPlayer(2, "B");
    w.soldiers.forEach((s) => Object.assign(s.body, { x: s.id % 4, y: 0, z: s.team === 0 ? 60 : -60 }));
    const [me, foe] = [w.soldiers[0], w.soldiers[4]];
    Object.assign(foe.body, { x: 0, z: -12, stance: Stance.Crouch });
    Object.assign(me.body, { x: 0, z: 0 });
    let seq = 0;
    const settle = (stance: StanceId) => {
      for (let i = 0; i < 60; i++) {
        w.queueInput(2, still(++seq, { stance }), w.tick);
        w.step();
      }
      return w.rows(0)[4][21];
    };
    expect(settle(Stance.Crouch)).toBe(0);
    expect(w.heardBy(1)).toEqual([]);
    expect(settle(Stance.Stand)).toBe(1);
    expect(settle(Stance.Crouch)).toBe(0);
    me.body.z = -9.5;
    expect(settle(Stance.Crouch)).toBe(1);
  });
});
