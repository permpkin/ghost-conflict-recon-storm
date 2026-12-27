import { describe, expect, it } from "vitest";
import { AiDirector } from "../shared/ai";
import { ALARM } from "../shared/alarm";
import { ALERT } from "../shared/awareness";
import { JOBS } from "../shared/jobs";
import type { Box, GameMap } from "../shared/map";
import { createDesertMap } from "../shared/maps";
import { distance2d, seededRandom } from "../shared/math";
import { Button, Life, Stance } from "../shared/soldier";
import { type Soldier, World } from "../shared/world";

const desert = createDesertMap();
const at = (x: number, z: number, yaw = 0) => ({ x, z, yaw });
/** The post where it starts, with a radio operator only when asked for. */
const POST = [at(0, 0), at(4, 0), at(-4, 0)];

/** Guards on flat ground, run by the AI, and one player far off. The lowest number is in charge. */
function field(guards: GameMap["guards"], more: Partial<GameMap> = {}, radios: number[] = [0]) {
  const map: GameMap = {
    ...desert, sight: 1, hour: 12, heights: new Float32Array(desert.heights.length), ground: null, boxes: [], zones: [], vehicles: [], routes: [], foliage: [], crates: [], sites: [], roads: [], guards, ...more,
  };
  const w = new World("coop", seededRandom(3), map);
  w.addPlayer(1, "A");
  const me = w.soldiers[w.players.get(1)!.soldier!];
  for (const s of w.soldiers) {
    s.body.y = 0;
    if (s.team === 0 && s !== me) s.life = Life.Dead;
  }
  const away = { x: 110, z: 110 };
  Object.assign(me.body, away);
  const foes = w.soldiers.filter((s) => s.team === 1);
  foes.forEach((s, i) => Object.assign(s, { temper: { rank: i, aggression: 0.5, worth: 0.5 }, radio: radios.includes(i) }));
  const ai = new AiDirector(w.map, seededRandom(8));
  let ticks = 0;
  const run = (seconds: number, done: () => boolean = () => false): number => {
    for (let i = 0; i < seconds * 30; i++) {
      me.hp = 100;
      if (ticks++ % 3 === 0) w.setAiInputs(1, ai.think(0.1, w.roster(), w.rows(), [], w.fleet.rows(), [], [1], w.awareness.rows(), [], [], [], w.jobRows(), w.postureRows()));
      w.step();
      ai.hear(w.takeEvents());
      if (done()) return i / 30;
    }
    return Infinity;
  };
  /** `s` has the player in view, at a place they are never really at. */
  const contact = (s: Soldier, seconds: number, place = { x: 0, z: -30 }) => {
    for (let i = 0; i < seconds * 30; i++) {
      Object.assign(me.body, place);
      w.awareness.saw(s, me);
      Object.assign(me.body, away);
      run(1 / 30);
    }
  };
  const level = () => w.alarmRow()![0];
  const posture = (s: Soldier) => w.postureRows().find((r) => r[0] === s.id)?.[1] ?? 0;
  const hunts = (s: Soldier) => w.awareness.about(s.id)?.chase === true;
  const jobOf = (s: Soldier) => {
    const row = w.jobRows().filter((r) => r[0] === s.id).at(-1);
    return row && { kind: JOBS[row[1]], stage: row[2], other: row[6] };
  };
  return { w, me, foes, run, contact, level, posture, hunts, jobOf };
}

describe("the alert level", () => {
  it("is 1 after a single incident, and falls to 0 after a minute", () => {
    const { foes, run, contact, level } = field(POST);
    contact(foes[0], 1);
    expect(level()).toBe(1);
    run(ALARM.calm[1] - 3);
    expect(level()).toBe(1);
    run(4);
    expect(level()).toBe(0);
  });

  it("rises to 2 and then 3 while a fight goes on, and needs five minutes to fall from there", () => {
    const { w, foes, run, contact, level, posture } = field(POST);
    contact(foes[1], ALARM.fight * 2 - 1);
    expect(level()).toBe(1);
    contact(foes[1], 2);
    expect(level()).toBe(2);
    contact(foes[1], ALARM.fight * 4);
    expect(level()).toBe(3);
    expect(w.alarmRow()).toEqual([3, 0]);
    run(ALARM.calm[3] - 5);
    expect(w.alarmRow()).toEqual([3, 1]);
    run(6);
    expect(level()).toBe(2);
    run(ALARM.calm[2] + ALARM.calm[1] + 1);
    expect(level()).toBe(0);
    // Nobody who went through that is ever at ease again.
    expect(foes.map(posture)).toEqual([2, 2, 2]);
  });

  it("is forgotten when nobody who knew of it is left", () => {
    const { w, foes, run, contact, level } = field([at(0, 0), at(60, 0)], {}, []);
    contact(foes[0], 1);
    expect(level()).toBe(1);
    Object.assign(foes[0], { life: Life.Dead, hp: 0 });
    w.awareness.drop(foes[0].id);
    run(1);
    expect(level()).toBe(0);
  });

  it("counts explosions and bodies, each one once however many notice", () => {
    const { w, me, run, level } = field(POST);
    for (const n of [1, 1, 2]) {
      w.awareness.heard(me.team, { x: 0, y: 0, z: -40 }, 90, undefined, "blast");
      run(1.5);
      expect(level()).toBe(n);
    }
  });

  it("takes a while to get from 2 to 3, however much blows up", () => {
    const { w, me, run, level } = field(POST);
    const blast = () => {
      w.awareness.heard(me.team, { x: 0, y: 0, z: -40 }, 90, undefined, "blast");
      run(1.5);
    };
    for (let i = 0; i < 10; i++) blast();
    expect(level()).toBe(2);
    for (let i = 0; i < 8; i++) blast();
    expect(level()).toBe(3);
  });

  it("stays out of waves", () => {
    expect(new World("waves", seededRandom(3), desert).alarmRow()).toBeNull();
  });
});

describe("help", () => {
  const OTHERS = [at(50, 0), at(54, 0), at(-90, 0), at(-94, 0), at(0, 100)];

  it("comes from the nearest unit at level 2, while everyone else is on alert, and goes home before the search ends", () => {
    const { foes, run, contact, level, posture, hunts } = field([...POST, ...OTHERS]);
    contact(foes[0], ALARM.fight * 2 + 1);
    expect(foes.slice(3).some(hunts)).toBe(false);
    run(ALERT.callTime + 1);
    expect(level()).toBe(2);
    expect(foes.map(posture)).toEqual(foes.map(() => 2));
    // One of them minds the post.
    expect(foes.map(hunts)).toEqual([true, true, true, true, false, false, false, false]);
    run(ALARM.aid - 14);
    expect(hunts(foes[3])).toBe(true);
    run(16);
    expect(foes.map(hunts)).toEqual([true, true, true, false, false, false, false, false]);
    run(ALARM.search - ALARM.aid - 15);
    expect(foes.slice(0, 3).every(hunts)).toBe(true);
    run(60);
    expect(foes.some(hunts)).toBe(false);
    expect(level()).toBe(1);
  });

  it("comes from everywhere at level 3", () => {
    const { foes, run, contact, hunts } = field([...POST, ...OTHERS]);
    contact(foes[0], ALARM.fight * 6 + 1);
    run(ALERT.callTime + 1);
    expect(foes.map(hunts)).toEqual(foes.map(() => true));
  });

  it("is fetched on foot by a unit without a radio, whose operator then calls the rest", () => {
    const { foes, run, contact, posture, hunts, jobOf } = field([...POST, ...OTHERS], {}, [3]);
    contact(foes[1], ALARM.fight * 2 + 1);
    expect(run(2, () => jobOf(foes[2])?.kind === "run")).toBeLessThan(2);
    expect(jobOf(foes[2])!.other).toBe(foes[3].id);
    expect(foes.slice(3).map(posture)).toEqual([0, 0, 0, 0, 0]);
    expect(run(40, () => posture(foes[3]) === 2)).toBeLessThan(40);
    expect(distance2d(foes[2].body, foes[3].body)).toBeLessThan(ALARM.tell + 1);
    expect(hunts(foes[3])).toBe(true);
    expect(posture(foes[7])).toBe(0);
    expect(run(ALERT.callTime + 2, () => posture(foes[7]) === 2)).toBeLessThan(Infinity);
  });

  it("never arrives when the messenger is stopped, until another is sent", () => {
    const { w, foes, run, contact, posture, jobOf } = field([...POST, ...OTHERS], {}, []);
    contact(foes[1], ALARM.fight * 2 + 1);
    run(2, () => jobOf(foes[2])?.kind === "run");
    Object.assign(foes[2], { life: Life.Dead, hp: 0 });
    w.awareness.drop(foes[2].id);
    run(1);
    expect(posture(foes[3])).toBe(0);
    expect(run(ALARM.resend + 1, () => foes.slice(0, 2).some((s) => jobOf(s)?.kind === "run"))).toBeLessThan(Infinity);
  });

  it("drives round to the side from far away at level 3, and gets out there", () => {
    const { w, foes, run, contact, hunts, jobOf } = field([...POST, at(100, 0), at(103, 0), at(40, 0), at(-40, 0)], { vehicles: [{ kind: "uaz", x: 96, z: 8, yaw: Math.PI / 2, team: 1 }] });
    const [car] = w.fleet.vehicles;
    contact(foes[0], ALARM.fight * 6 + 1);
    expect(run(ALERT.callTime + 2, () => jobOf(foes[3])?.kind === "flank")).toBeLessThan(Infinity);
    expect(run(ALARM.board, () => jobOf(foes[3])?.stage === 1)).toBeLessThan(ALARM.board);
    expect(car.seats.filter((id) => id !== null)).toHaveLength(2);
    expect(run(60, () => car.seats.every((id) => id === null))).toBeLessThan(60);
    const place = { x: 0, z: -30 };
    expect(distance2d(car.state, place)).toBeLessThan(ALARM.flank + 12);
    expect(distance2d(car.state, place)).toBeGreaterThan(12);
    run(1);
    expect(foes.slice(3, 5).every(hunts)).toBe(true);
  });
});

describe("senses", () => {
  /** Seconds until a guard who looks north recognises the player, or null. */
  const notices = (distance: number, alert: boolean) => {
    const { w, me, foes, run, contact } = field([at(0, 0), at(80, 80)], {}, []);
    if (alert) {
      contact(foes[0], ALARM.fight * 2 + 1);
      w.awareness.drop(foes[0].id);
    }
    Object.assign(foes[0].body, { x: 0, z: 0, yaw: 0, vx: 0, vz: 0 });
    Object.assign(me.body, { x: 0, z: -distance });
    let time = 0;
    const ai = new AiDirector(w.map, seededRandom(2));
    for (; time < 6; time += 0.1) if (ai.think(0.1, w.roster(), w.rows(), [], [], [], [1], [], [], [], [], [], w.postureRows())[0].sees !== null) return time;
    run(0);
    return null;
  };

  it("are much sharper on alert than at ease", () => {
    expect(notices(26, false)).toBeNull();
    expect(notices(26, true)).toBeLessThan(3);
    expect(notices(12, true)!).toBeLessThan(notices(12, false)! / 2);
  });

  it("make a noise further off worth hunting on alert, and nothing at ease", () => {
    const { w, foes, contact, run } = field([at(0, 0), at(80, 80)], {}, []);
    const steps = () => w.awareness.heard(0, { x: 0, y: 0, z: -20 }, 24);
    steps();
    expect(w.awareness.rows()).toEqual([]);
    contact(foes[0], ALARM.fight * 2 + 1);
    w.awareness.drop(foes[0].id);
    run(ALARM.fight);
    steps();
    expect(w.awareness.about(foes[0].id)?.chase).toBe(true);
    // Steps alone don't bring the whole camp.
    expect(w.alarmRow()![0]).toBe(2);
  });

  it("have the gun up at the post on alert, and down at ease", () => {
    const { w, foes, contact, run } = field([at(0, 0), at(80, 80)], {}, []);
    const ups = (s: Soldier) => {
      let up = 0;
      run(10, () => void (up += Number((s.body.buttons & Button.Aim) !== 0)) as never);
      return up / 300;
    };
    expect(ups(foes[0])).toBe(0);
    contact(foes[0], ALARM.fight * 2 + 1);
    w.awareness.drop(foes[0].id);
    run(1);
    expect(ups(foes[0])).toBeGreaterThan(0.8);
  });
});

it("alerted enemies keep low and get behind things instead of standing about", () => {
  const wall = (x: number, z: number): Box => ({ x, y: 0.6, z, hx: 1.5, hy: 0.6, hz: 0.25, kind: "wall" });
  const { w, foes, run, contact } = field([...POST, at(8, 4), at(-8, 4), at(0, 6)], { boxes: [wall(-9, -4), wall(9, -4), wall(0, -9), wall(4, -16), wall(-5, -20)] });
  contact(foes[0], 2);
  let [still, upright, flat] = [0, 0, 0];
  run(25, () => {
    for (const { body, id } of foes) {
      if (!w.awareness.about(id) || Math.hypot(body.vx, body.vz) > 0.3) continue;
      still++;
      if (body.stance === Stance.Stand) upright++;
      if (body.stance === Stance.Prone) flat++;
    }
    return false;
  });
  expect(still).toBeGreaterThan(500);
  expect(upright / still).toBeLessThan(0.15);
  expect(flat).toBeGreaterThan(0);
});
