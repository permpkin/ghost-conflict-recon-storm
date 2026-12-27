import { describe, expect, it } from "vitest";
import { AiDirector } from "../shared/ai";
import { ALARM } from "../shared/alarm";
import { ALERT } from "../shared/awareness";
import type { Box } from "../shared/map";
import { createDesertMap } from "../shared/maps";
import { seededRandom } from "../shared/math";
import { type AiInput, type GameEvent, MAX_AI, MAX_MESSAGE_BYTES, packAi, parseClientMessage } from "../shared/protocol";
import { Life, Stance } from "../shared/soldier";
import { type Soldier, World } from "../shared/world";

const desert = createDesertMap();
const guard = (x: number, z: number, yaw = 0) => ({ x, z, yaw });

/** Flat, empty ground with one squad member and enemies where the test puts them. The first has the radio. */
function field(guards: { x: number; z: number; yaw: number }[], boxes: Box[] = [], seed = 3) {
  const map = { ...desert, sight: 1, heights: new Float32Array(desert.heights.length), boxes, zones: [], guards, vehicles: [], foliage: [] };
  const w = new World("coop", seededRandom(seed), map);
  w.addPlayer(1, "A");
  const me = w.soldiers[w.players.get(1)!.soldier!];
  for (const s of w.soldiers) {
    s.body.y = 0;
    if (s.team === 0 && s !== me) s.life = Life.Dead;
  }
  return { w, me, foes: w.soldiers.filter((s) => s.team === 1) };
}

const stay = (s: Soldier, sees: number | null): AiInput => ({
  id: s.id,
  input: { seq: 0, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0, stance: Stance.Stand },
  sees,
});

/** Steps with `watcher` seeing `target` the whole time, or nobody seeing anyone. */
function run(w: World, seconds: number, watcher?: Soldier, target?: Soldier): GameEvent[] {
  const events: GameEvent[] = [];
  for (let i = 0; i < seconds * 30; i++) {
    if (watcher && target && i % 3 === 0) w.setAiInputs(1, [stay(watcher, target.id)]);
    w.step();
    events.push(...w.takeEvents());
  }
  return events;
}

const rowOf = (w: World, s: Soldier) => w.awareness.rows().find((r) => r[0] === s.id);
const gap = (row: readonly (number | null)[], x: number, z: number) => Math.hypot(row[1]! - x, row[2]! - z);

describe("what enemies know", () => {
  it("is where the player was, not where they went, and is forgotten in the end", () => {
    const { w, me, foes: [, foe] } = field([guard(80, 80), guard(0, 0)]);
    Object.assign(me.body, { x: 0, z: -30 });
    run(w, 0.5, foe, me);
    expect(rowOf(w, foe)).toMatchObject({ 1: 0, 2: -30, 4: 2, 5: null });
    me.body.x = 40;
    run(w, 5);
    expect(rowOf(w, foe)!.slice(1, 3)).toEqual([0, -30]);
    expect(rowOf(w, foe)![3]).toBeCloseTo(5, 0);
    run(w, ALERT.search + ALERT.stubborn + ALERT.report + 30 / 4);
    expect(rowOf(w, foe)).toBeUndefined();
  });

  it("spreads by shouting, only nearby, roughly, and not at once", () => {
    const { w, me, foes: [, foe, near, far] } = field([guard(80, 80), guard(0, 0), guard(15, 0), guard(40, 0)]);
    Object.assign(me.body, { x: 0, z: -30 });
    expect(run(w, 0.8, foe, me).some((e) => e.k === "shout")).toBe(false);
    expect(rowOf(w, near)).toBeUndefined();
    expect(run(w, 0.5, foe, me).filter((e) => e.k === "shout")).toEqual([{ k: "shout", id: foe.id }]);
    const off = gap(rowOf(w, near)!, 0, -30);
    expect(off).toBeGreaterThan(0);
    expect(off).toBeLessThanOrEqual(ALERT.shoutError + 0.1);
    expect(rowOf(w, far)).toBeUndefined();
  });

  it("reaches enemies further away by radio once the countdown ends, within a limit", () => {
    const { w, me, foes: [carrier, near, other, far] } = field([guard(0, 0), guard(60, 0), guard(0, 85), guard(-75, 0)]);
    Object.assign(me.body, { x: 0, z: -30 });
    run(w, 1, carrier, me);
    expect(rowOf(w, carrier)![5]).toBeCloseTo(ALERT.callTime - 1, 0);
    run(w, ALERT.callTime - 1.5);
    expect(rowOf(w, near)).toBeUndefined();
    // Losing sight of the player doesn't stop the call. A single sighting has nobody come, but those in range know of it.
    expect(run(w, 1)).toContainEqual({ k: "radio", id: carrier.id, sent: true });
    expect(rowOf(w, near)).toBeUndefined();
    expect(w.postureRows()).toEqual([[carrier.id, 1], [near.id, 1]]);
    // With more news it is worth another call, to every post, and the closest comes.
    run(w, ALARM.fight * 2 + 0.5, carrier, me);
    expect(run(w, ALERT.callTime)).toContainEqual({ k: "radio", id: carrier.id, sent: true });
    expect(w.postureRows()).toEqual([carrier, near, other, far].map((s) => [s.id, 2]));
    expect(gap(rowOf(w, near)!, 0, -30)).toBeLessThanOrEqual(ALERT.radioError + 0.1);
    expect(rowOf(w, near)![4]).toBe(1);
    expect(rowOf(w, far)).toBeUndefined();
    expect(rowOf(w, carrier)![5]).toBeNull();
  });

  it("stays put when the radio carrier is killed in time", () => {
    const { w, me, foes: [carrier, other] } = field([guard(0, 0), guard(60, 0)]);
    Object.assign(me.body, { x: 0, z: -30 });
    run(w, 3, carrier, me);
    w.explode({ x: 0, y: 0.5, z: 0 }, me);
    expect(carrier.life).toBe(Life.Dead);
    const events = run(w, ALERT.callTime + 2);
    expect(events).toContainEqual({ k: "radio", id: carrier.id, sent: false });
    expect(events.some((e) => e.k === "radio" && e.sent)).toBe(false);
    // The other one only heard the explosion.
    expect(rowOf(w, other)).toMatchObject({ 4: 0, 5: null });
  });

  it("has only a rough idea of where a noise came from, until it is heard again or is close by", () => {
    /** Metres off, on average, after a noise that far away was heard so many times. */
    const off = (distance: number, times: number) => {
      const errors = Array.from({ length: 30 }, (_, seed) => {
        const { w, foes: [foe] } = field([guard(0, 0)], [], seed + 1);
        for (let i = 0; i < times; i++) {
          w.awareness.heard(0, { x: 0, y: 0, z: -distance }, 60);
          for (let t = 0; t < 40; t++) w.awareness.step(w.tick + i * 40 + t);
        }
        return gap(rowOf(w, foe)!, 0, -distance);
      });
      return errors.reduce((a, b) => a + b) / errors.length;
    };
    expect(off(25, 1)).toBeGreaterThan(5);
    expect(off(25, 3)).toBeLessThan(off(25, 1) / 2);
    expect(off(12, 1)).toBeLessThan(off(25, 1) / 2);
    expect(off(5, 1)).toBeLessThan(0.3);
  });

  it("starts a carrier's call from a shout, but not from a noise", () => {
    const { w, me, foes: [carrier, other] } = field([guard(0, 0), guard(15, 0)]);
    Object.assign(me.body, { x: 0, z: -30 });
    w.awareness.heard(0, me.body, ALERT.hearing, undefined, "shot");
    expect(rowOf(w, carrier)).toMatchObject({ 4: 0, 5: null });
    run(w, 1.5, other, me);
    expect(rowOf(w, carrier)![5]).not.toBeNull();
  });

  it("can't be faked with sightings of friends, the dead or by squad members", () => {
    const { w, me, foes: [a, b] } = field([guard(0, 0), guard(15, 0)]);
    w.setAiInputs(1, [stay(a, b.id), stay(b, 999), stay(w.soldiers[1], a.id)]);
    me.life = Life.Dead;
    w.setAiInputs(1, [stay(a, me.id)]);
    expect(w.awareness.rows()).toEqual([]);
  });

  it("travels in AI messages", () => {
    const m = { t: "ai", i: [packAi({ ...stay({ id: 5 } as Soldier, 2) })] };
    expect(parseClientMessage(JSON.stringify(m))).toMatchObject({ inputs: [{ id: 5, sees: 2 }] });
    expect(parseClientMessage(JSON.stringify({ ...m, i: [[5, m.i[0][1], "2"]] }))).toBeNull();
    // As many as the largest level has, at their longest.
    const row = packAi({ id: 999, input: { seq: 1e9, mx: -0.12, mz: -0.34, yaw: -1234.5678, pitch: -1.2345, buttons: 2114, stance: 2 }, sees: 999 });
    const full = JSON.stringify({ ...m, i: Array(MAX_AI).fill(row) });
    expect(full.length).toBeLessThan(MAX_MESSAGE_BYTES);
    expect(parseClientMessage(full)).toMatchObject({ inputs: { length: MAX_AI } });
    expect(parseClientMessage(JSON.stringify({ ...m, i: Array(MAX_AI + 1).fill(row) }))).toBeNull();
  });
});

describe("enemies on alert", () => {
  const wall: Box = { x: 0, y: 3, z: -20, hx: 12, hy: 3, hz: 0.5, kind: "wall" };

  /** Lets a new AI host take over halfway when `handover` is set. */
  function hunt(handover: boolean) {
    const { w, me, foes: [, foe] } = field([guard(-80, 80), guard(0, 0)], [wall]);
    let ai = new AiDirector(w.map, seededRandom(8));
    const play = (seconds: number, each?: () => void) => {
      for (let i = 0; i < seconds * 30; i++) {
        me.hp = 100;
        if (i % 3 === 0) {
          w.setAiInputs(1, ai.think(0.1, w.roster(), w.rows(), w.orderRows(1), [], [], [1], w.awareness.rows(), [], [], [], w.jobRows()));
        }
        w.step();
        w.takeEvents();
        each?.();
      }
    };
    // Seen in the open for a moment, then gone behind the wall and far off to the side.
    Object.assign(me.body, { x: 0, z: -14 });
    for (let i = 0; i < 30 && rowOf(w, foe)?.[4] !== 2; i++) play(0.1);
    expect(rowOf(w, foe)?.[4]).toBe(2);
    Object.assign(me.body, { x: 75, z: -75 });
    if (handover) ai = new AiDirector(w.map, seededRandom(1));
    let nearLead = Infinity;
    let nearMe = Infinity;
    play(24, () => {
      nearLead = Math.min(nearLead, Math.hypot(foe.body.x, foe.body.z + 14));
      nearMe = Math.min(nearMe, Math.hypot(foe.body.x - me.body.x, foe.body.z - me.body.z));
    });
    play(25);
    return { nearLead, nearMe, row: rowOf(w, foe), home: Math.hypot(foe.body.x, foe.body.z) };
  }

  it.each([false, true])("search the last known spot, give up and go home (new host: %s)", (handover) => {
    const { nearLead, nearMe, row, home } = hunt(handover);
    expect(nearLead).toBeLessThan(4);
    expect(nearMe).toBeGreaterThan(50);
    expect(row).toBeUndefined();
    expect(home).toBeLessThan(8);
  });
});
