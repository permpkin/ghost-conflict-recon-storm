import { describe, expect, it } from "vitest";
import { AiDirector } from "../shared/ai";
import { CHAIN } from "../shared/chain";
import { CHORES } from "../shared/chores";
import { Dive } from "../shared/dive";
import { JOBS, type JobKind } from "../shared/jobs";
import type { Box, GameMap } from "../shared/map";
import { createDesertMap } from "../shared/maps";
import { distance2d, seededRandom } from "../shared/math";
import { isRash, reminders, temperOf } from "../shared/temper";
import { Button, Life } from "../shared/soldier";
import { type Soldier, World } from "../shared/world";

const desert = createDesertMap();
const wall = (x: number, z: number): Box => ({ x, y: 0.6, z, hx: 1.5, hy: 0.6, hz: 0.25, kind: "wall" });

/** Flat ground with enemies where the test puts them, run by the AI, and one squad member far off. */
function field(more: Partial<GameMap> & { guards: GameMap["guards"] }, mode: "coop" | "waves" = "coop") {
  const map: GameMap = { ...desert, sight: 1, hour: 12, heights: new Float32Array(desert.heights.length), ground: null, boxes: [], zones: [], vehicles: [], routes: [], foliage: [], crates: [], sites: [], ...more };
  const w = new World(mode, seededRandom(3), map);
  w.addPlayer(1, "A");
  const me = w.soldiers[w.players.get(1)!.soldier!];
  for (const s of w.soldiers) {
    s.body.y = 0;
    if (s.team === 0 && s !== me) s.life = Life.Dead;
  }
  Object.assign(me.body, { x: 85, z: 85 });
  const ai = new AiDirector(w.map, seededRandom(8));
  const foes = w.soldiers.filter((s) => s.team === 1);
  const jobs = () => w.jobRows().map(([id, kind, stage, x, z, , other]) => ({ id, kind: JOBS[kind], stage, x, z, other }));
  const jobOf = (s: Soldier) => jobs().find((j) => j.id === s.id);
  let ticks = 0;
  const cleared: number[] = [];
  /** Runs until `done`, and returns how long that took, or Infinity. */
  const run = (seconds: number, done: () => boolean = () => false): number => {
    for (let i = 0; i < seconds * 30; i++) {
      me.hp = 100;
      if (ticks++ % 3 === 0) w.setAiInputs(1, ai.think(0.1, w.roster(), w.rows(), w.orderRows(1), w.fleet.rows(), [], [1], w.awareness.rows(), [], [], [], w.jobRows()));
      w.step();
      const events = w.takeEvents();
      ai.hear(events);
      for (const e of events) if (e.k === "clear") cleared.push(e.id);
      if (done()) return i / 30;
    }
    return Infinity;
  };
  /** Shots from `from` land beside every enemy. */
  const shootFrom = (from: { x: number; z: number }) => {
    for (const { body, life } of foes) {
      if (life !== Life.Active) continue;
      const [x, z] = [body.x + 0.8, body.z];
      w.awareness.heard(0, { x: from.x, y: 1.4, z: from.z }, 48, { x, z });
      ai.hear([{ k: "shot", id: me.id, from: [from.x, 1.4, from.z], to: [x, 0, z], hit: "ground" }]);
    }
  };
  return { w, me, foes, run, jobs, jobOf, shootFrom, cleared };
}

const at = (x: number, z: number) => ({ x, z, yaw: 0 });
/** Tempers a test needs. The first is in charge. */
const order = (foes: Soldier[], aggression = 0.5, worth = 0.5) => foes.forEach((s, i) => (s.temper = { rank: i, aggression, worth }));

describe("tempers", () => {
  it("differ, give everybody their own rank, and split them over how often they have to be told", () => {
    const all = Array.from({ length: 3000 }, (_, i) => temperOf(i % 100, i / 3000));
    const share = (test: (t: (typeof all)[number]) => boolean) => all.filter(test).length / all.length;
    for (const n of [0, 1, 2]) expect(share((t) => reminders(t) === n)).toBeGreaterThan(0.2);
    expect(share(isRash)).toBeGreaterThan(0.04);
    expect(share(isRash)).toBeLessThan(0.2);
    expect(new Set(Array.from({ length: 64 }, (_, i) => temperOf(i, 0.3).rank)).size).toBe(64);
    expect(temperOf(5, 0.3)).toEqual(temperOf(5, 0.3));
  });

  it("belong to placed enemies only", () => {
    const { w } = field({ guards: [at(0, 0), at(5, 0)] });
    for (const s of w.soldiers) expect(s.temper !== undefined).toBe(s.team === 1);
  });
});

describe("enemies under fire", () => {
  it("run for cover while they shoot, and stay there until they are told to move up", () => {
    const { foes, run, jobOf, shootFrom } = field({ guards: [at(0, 0), at(6, 0)], boxes: [wall(-9, -1), wall(12, -1)] });
    order(foes, 0.3, 0.6);
    const shooter = { x: 2, z: -40 };
    const man = foes[1];
    shootFrom(shooter);
    let [shotOnTheRun, ordered, beat] = [false, 0, 0];
    run(CHAIN.pause * 4, () => {
      // Kept under fire, so that they never think the shooter is gone.
      if (beat++ % 25 === 0) shootFrom(shooter);
      if (Math.hypot(man.body.vx, man.body.vz) > 1.5 && (man.body.buttons & Button.Fire) !== 0) shotOnTheRun = true;
      const job = jobOf(man);
      if (job?.kind === "up" && ordered === 0) {
        expect(distance2d(man.body, { x: 12, z: -0.4 })).toBeLessThan(2);
        ordered = man.body.z;
      }
      return ordered !== 0 && man.body.z < ordered - 3;
    });
    expect(shotOnTheRun).toBe(true);
    expect(ordered).not.toBe(0);
    expect(man.body.z).toBeLessThan(ordered - 3);
  });

  it.each([[0.9, 0.5, 0], [0.5, 0.5, 1], [0.2, 0.8, 2]])("with aggression %f and worth %f need %i reminders", (aggression, worth, times) => {
    const { foes, run, jobs, jobOf, shootFrom } = field({ guards: [at(0, 0), at(6, 0)] });
    order(foes);
    foes[1].temper = { rank: 1, aggression, worth };
    let [told, before] = [0, false];
    let next = 0;
    run(30, () => {
      if (next-- <= 0) {
        shootFrom({ x: 2, z: -40 });
        next = 30;
      }
      const telling = jobs().some((j) => j.id === foes[0].id && j.kind === "order" && j.other === foes[1].id);
      if (telling && !before) told++;
      before = telling;
      return jobOf(foes[1])?.kind === "up";
    });
    expect(told).toBe(times + 1);
  });

  it("follow the next in rank once the first is dead", () => {
    const { w, foes, run, jobs, shootFrom } = field({ guards: [at(0, 0), at(6, 0), at(12, 0)] });
    order(foes);
    let beat = 0;
    const gives = (s: Soldier) => () => {
      if (beat++ % 25 === 0) shootFrom({ x: 2, z: -40 });
      return jobs().some((j) => j.id === s.id && j.kind === "order");
    };
    expect(run(20, gives(foes[0]))).toBeLessThan(20);
    w.explode({ x: foes[0].body.x, y: 0.5, z: foes[0].body.z + 0.5 }, w.soldiers[0]);
    expect(foes[0].life).toBe(Life.Dead);
    expect(foes.slice(1).every((s) => s.life === Life.Active)).toBe(true);
    expect(run(20, gives(foes[1]))).toBeLessThan(20);
  });
});

describe("enemies who lost the player", () => {
  it("send someone to look, search around there, report in and go home together", () => {
    const { w, foes, run, jobs, jobOf, shootFrom, cleared } = field({ guards: [at(0, 0), at(6, 0), at(-6, 0)] });
    order(foes);
    shootFrom({ x: 0, z: -30 });
    const seen: JobKind[] = [];
    const swept = new Map(foes.map((s) => [s.id, [] as { x: number; z: number }[]]));
    let looked = Infinity;
    run(80, () => {
      for (const j of jobs()) {
        if (!seen.includes(j.kind)) seen.push(j.kind);
        const places = swept.get(j.id)!;
        if (j.kind === "sweep" && places.at(-1)?.x !== j.x) places.push(j);
      }
      for (const s of foes) looked = Math.min(looked, Math.hypot(s.body.x, s.body.z + 30));
      return cleared.length > 0;
    });
    expect(seen.filter((k) => ["look", "sweep", "report"].includes(k))).toEqual(["look", "sweep", "report"]);
    expect(looked).toBeLessThan(7);
    expect(cleared).toEqual([foes[0].id]);
    for (const places of swept.values()) expect(places.length).toBeGreaterThan(0);
    // Not all in one spot.
    const first = [...swept.values()].map((p) => p[0]);
    expect(distance2d(first[0], first[1])).toBeGreaterThan(4);
    run(0.3);
    expect(w.awareness.rows()).toEqual([]);
    expect(foes.map((s) => jobOf(s)?.kind).filter((k) => k !== undefined && k !== "relieve")).toEqual([]);
    run(35);
    for (const [i, s] of foes.entries()) expect(distance2d(s.body, [at(0, 0), at(6, 0), at(-6, 0)][i])).toBeLessThan(10);
  });

  it("go back to the fight when somebody finds the player before the report is out", () => {
    const { w, foes, run, jobOf, shootFrom } = field({ guards: [at(0, 0)] });
    order(foes);
    shootFrom({ x: 0, z: -30 });
    expect(run(80, () => jobOf(foes[0])?.kind === "report")).toBeLessThan(80);
    shootFrom({ x: 0, z: -30 });
    run(6);
    expect(jobOf(foes[0])?.kind).not.toBe("report");
    expect(w.awareness.rows()).toHaveLength(1);
  });
});

describe("the dead", () => {
  const guards = [at(0, 0), at(4, 0), at(-4, 0)];

  it("are dragged to the place marked for them once the search is over", () => {
    const site = { use: "bodies" as const, x: 18, z: 10 };
    const { w, foes, run, jobs, shootFrom, cleared } = field({ guards, sites: [site] });
    order(foes);
    w.explode({ x: 0, y: 0.5, z: 0 }, w.soldiers[0]);
    const dead = foes.filter((s) => s.life === Life.Dead);
    const alive = foes.filter((s) => s.life === Life.Active);
    expect([dead.length > 0, alive.length > 0]).toEqual([true, true]);
    const [{ x, z }] = dead.map((s) => s.body);
    shootFrom({ x: 0, z: -30 });
    run(80, () => {
      if (cleared.length === 0) expect(dead[0].body).toMatchObject({ x, z });
      return cleared.length > 0;
    });
    let stretch = 0;
    const done = run(150, () => {
      const drag = jobs().find((j) => j.kind === "drag" && j.stage === 1);
      if (drag) stretch = Math.max(stretch, distance2d(w.soldiers[drag.id].body, w.soldiers[drag.other!].body));
      return dead.every((s) => distance2d(s.body, site) < 5);
    });
    expect(done).toBeLessThan(150);
    expect(stretch).toBeLessThan(CHORES.drag + 0.4);
  });
});

describe("enemies with nothing to do", () => {
  it("go to the toilet and come back", () => {
    const { foes, run, jobOf } = field({ guards: [at(0, 0)], sites: [{ use: "toilet", x: 14, z: 3 }] });
    expect(run(CHORES.relief[1], () => jobOf(foes[0])?.stage === 1 && jobOf(foes[0])?.kind === "relieve")).toBeLessThan(Infinity);
    expect(Math.hypot(foes[0].body.x - 14, foes[0].body.z - 3)).toBeLessThan(1);
    expect(run(CHORES.relieve + 1, () => jobOf(foes[0]) === undefined)).toBeLessThan(Infinity);
    run(20);
    expect(Math.hypot(foes[0].body.x, foes[0].body.z)).toBeLessThan(8);
  });

  it("are told to move boxes, which they drop when the shooting starts", () => {
    const { w, foes, run, jobs, shootFrom } = field({ guards: [at(0, 0), at(4, 0)] });
    order(foes);
    const before = w.cargoRows();
    expect(run(300, () => jobs().some((j) => j.kind === "tell" && j.id === foes[0].id))).toBeLessThan(Infinity);
    expect(jobs()).toContainEqual(expect.objectContaining({ id: foes[1].id, kind: "heed", other: foes[0].id }));
    expect(run(60, () => w.cargoRows().some((c) => c[4] === foes[1].id))).toBeLessThan(Infinity);
    run(2);
    shootFrom({ x: 0, z: -30 });
    run(0.2);
    const after = w.cargoRows();
    expect(after.every((c) => c[4] === null)).toBe(true);
    expect(after).not.toEqual(before);
    expect(jobs().filter((j) => j.kind === "fetch")).toEqual([]);
  });

  it("take a vehicle elsewhere when sent, and leave it there", () => {
    const { w, foes, run, jobs } = field({ guards: [at(0, 0), at(4, 0), at(0, -60)], vehicles: [{ kind: "uaz", x: 15, z: 5, yaw: 0, team: 1 }] });
    const [{ state, seats }] = w.fleet.vehicles;
    order(foes);
    expect(run(400, () => jobs().some((j) => j.kind === "drive" && j.stage === 1))).toBeLessThan(Infinity);
    expect(seats[0]).not.toBeNull();
    expect(run(90, () => !jobs().some((j) => j.kind === "drive"))).toBeLessThan(Infinity);
    expect(seats[0]).toBeNull();
    expect(Math.hypot(state.x, state.z + 60)).toBeLessThan(25);
  });

  it("jump clear of a friend's car and shout at the driver, but not of a player's", () => {
    for (const friendly of [true, false]) {
      const { w, me, foes, run, jobOf } = field({ guards: [at(0, 0), at(60, 60)], vehicles: [{ kind: "uaz", x: 0, z: 20, yaw: 0, team: 1 }] });
      const [car] = w.fleet.vehicles;
      const driver = friendly ? foes[1] : me;
      car.seats[0] = driver.id;
      let jumped = false;
      run(3, () => {
        Object.assign(car.state.v, { x: 0, z: -8 });
        car.seats[0] = driver.id;
        jumped ||= foes[0].body.dive === Dive.Roll;
        return jumped || foes[0].life === Life.Dead;
      });
      expect(jumped).toBe(friendly);
      if (friendly) expect(jobOf(foes[0])).toMatchObject({ kind: "rage", other: car.id });
      else expect(foes[0].life).toBe(Life.Dead);
    }
  });

  it("have none of this in wave mode", () => {
    const { w, run, jobs } = field({ guards: [at(0, 0), at(4, 0)], sites: [{ use: "toilet", x: 14, z: 3 }] }, "waves");
    run(5);
    expect(w.cargoRows()).toEqual([]);
    expect(jobs()).toEqual([]);
  });
});
