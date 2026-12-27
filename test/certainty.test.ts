import { describe, expect, it } from "vitest";
import { AiDirector } from "../shared/ai";
import { SURE } from "../shared/awareness";
import type { Difficulty } from "../shared/difficulty";
import type { GameMap } from "../shared/map";
import { createDesertMap } from "../shared/maps";
import { distance2d, seededRandom } from "../shared/math";
import { MOODS } from "../shared/protocol";
import { Life } from "../shared/soldier";
import { type Soldier, World } from "../shared/world";

const desert = createDesertMap();

/** Guards on flat ground, run by the AI, and one player far off unless a test moves them. */
function post(guards: [x: number, z: number, yaw?: number][], difficulty: Difficulty = "normal") {
  const map: GameMap = {
    ...desert, sight: 1, hour: 12, heights: new Float32Array(desert.heights.length), ground: null, boxes: [], zones: [], vehicles: [], routes: [], foliage: [], crates: [], sites: [],
    guards: guards.map(([x, z, yaw = Math.PI]) => ({ x, z, yaw })),
  };
  const w = new World("coop", seededRandom(3), map, false, 4, difficulty);
  w.addPlayer(1, "A");
  const me = w.soldiers[w.players.get(1)!.soldier!];
  for (const s of w.soldiers) {
    s.body.y = 0;
    if (s.team === 0 && s !== me) s.life = Life.Dead;
  }
  Object.assign(me.body, { x: 85, z: 85 });
  const ai = new AiDirector(map, seededRandom(8), difficulty);
  const foes = w.soldiers.filter((s) => s.team === 1);
  const shots: { at: number; id: number }[] = [];
  let ticks = 0;
  const run = (seconds: number, done: () => boolean = () => false): number => {
    for (let i = 0; i < seconds * 30; i++) {
      me.hp = 100;
      if (ticks % 3 === 0) w.setAiInputs(1, ai.think(0.1, w.roster(), w.rows(), w.orderRows(1), [], [], [1], w.awareness.rows(), [], [], [], w.jobRows(), w.postureRows()));
      w.step();
      ticks++;
      const events = w.takeEvents();
      ai.hear(events);
      for (const e of events) if (e.k === "shot") shots.push({ at: ticks / 30, id: e.id });
      if (done()) return i / 30;
    }
    return Infinity;
  };
  /** A shot from `from` that lands a metre or two beside this guard. */
  const shoot = (from: { x: number; z: number }, foe: Soldier, beside = 1.5) => {
    const to = { x: foe.body.x + beside, z: foe.body.z };
    w.awareness.heard(0, { x: from.x, y: 1.4, z: from.z }, 48, to);
    ai.hear([{ k: "shot", id: me.id, from: [from.x, 1.4, from.z], to: [to.x, 0, to.z], hit: "ground" }]);
  };
  const know = (s: Soldier) => {
    const [, x, z, , mood, , , sure] = w.awareness.rows().find((r) => r[0] === s.id)!;
    return { x, z, mood: MOODS[mood], sure };
  };
  return { w, me, foes, shots, run, shoot, know };
}

const FROM = { x: 0, z: -40 };
const GROUP: [number, number][] = [[0, 0], [5, 2], [-5, 2], [2, 6]];

describe("enemies who are shot at out of nowhere", () => {
  it("are confused for several seconds after a single bullet, and don't shoot back", () => {
    const { foes, shots, run, shoot, know } = post(GROUP);
    shoot(FROM, foes[0]);
    run(SURE.daze - 1);
    expect(know(foes[0]).mood).toBe("confused");
    run(20);
    expect(shots).toEqual([]);
    expect(foes.every((f) => f.life === Life.Active)).toBe(true);
  });

  it("go and look once that is over", () => {
    const { foes, run, shoot, know } = post([[0, 0]]);
    shoot(FROM, foes[0]);
    expect(run(9, () => know(foes[0]).mood === "hunting")).toBeGreaterThan(4);
    const start = { ...foes[0].body };
    // The only one there calls it in before going.
    run(14);
    expect(distance2d(foes[0].body, start)).toBeGreaterThan(5);
  });

  it("work it out faster the more bullets there are, and shoot back then", () => {
    const { foes, shots, run, shoot, know } = post(GROUP);
    let clear = Infinity;
    for (let i = 0; i < 8; i++) {
      shoot(FROM, foes[i % 2]);
      const took = run(0.3, () => know(foes[0]).mood === "hunting");
      if (took < Infinity) clear = Math.min(clear, i * 0.3 + took);
    }
    expect(clear).toBeGreaterThan(0.8);
    expect(clear).toBeLessThan(2.5);
    expect(shots.filter((s) => s.at < 1)).toEqual([]);
    run(5);
    expect(shots.length).toBeGreaterThan(0);
  });

  it("have a better idea of the place the surer they are", () => {
    const off = (bullets: number) => {
      const errors = Array.from({ length: 6 }, (_, i) => {
        const { foes, run, shoot, know } = post(GROUP.slice(0, i % 4 + 1));
        for (let n = 0; n < bullets; n++) {
          shoot(FROM, foes[0]);
          run(0.2);
        }
        run(3);
        return distance2d(know(foes[0]), FROM);
      });
      return errors.reduce((a, b) => a + b) / errors.length;
    };
    const [one, many] = [off(1), off(10)];
    expect(one).toBeGreaterThan(5);
    expect(many).toBeLessThan(one / 2);
  });

  it("are quicker at it when they are elite", () => {
    const lasts = (d: Difficulty) => {
      const { foes, run, shoot, know } = post([[0, 0]], d);
      shoot(FROM, foes[0]);
      return run(20, () => know(foes[0]).mood !== "confused");
    };
    expect(lasts("elite")).toBeLessThan(lasts("normal") / 1.5);
    expect(lasts("easy")).toBeGreaterThan(lasts("normal") * 1.3);
  });
});

it("a shout makes confused comrades surer, and ends their confusion", () => {
  const { w, me, foes: [a, b], shoot, know } = post([[0, 0], [10, 0]]);
  shoot(FROM, b);
  expect(know(b)).toMatchObject({ mood: "confused", sure: 0 });
  Object.assign(me.body, { x: 0, z: -30 });
  for (let i = 0; i < 90; i++) {
    w.awareness.saw(a, me);
    w.step();
  }
  expect(know(a).sure).toBeGreaterThan(0.9);
  expect(know(b).mood).toBe("hunting");
  expect(know(b).sure).toBeGreaterThan(SURE.clear * 0.8);
  expect(know(b).sure).toBeLessThan(know(a).sure);
});

it("doubt grows again when there is no more news", () => {
  const { w, me, foes: [a] } = post([[0, 0]]);
  Object.assign(me.body, { x: 0, z: -30 });
  for (let i = 0; i < 90; i++) {
    w.awareness.saw(a, me);
    w.step();
  }
  const before = w.awareness.about(a.id)!.sure;
  for (let i = 0; i < 15 * 30; i++) w.step();
  expect(w.awareness.about(a.id)!.sure).toBeLessThan(before - 0.15);
});

describe("the first shot at someone they see", () => {
  /** Seconds between spotting the player and shooting. Warned guards know where the player is, so they shoot there at once. */
  const delay = (warned: boolean): number => {
    const { w, me, foes: [foe], shots, run } = post([[0, 0, 0]]);
    Object.assign(me.body, { x: 0, z: -20 });
    for (let i = 0; warned && i < 90; i++) {
      w.awareness.saw(foe, me);
      w.step();
    }
    let spottedAt: number | null = null;
    let now = 0;
    run(10, () => {
      now += 1 / 30;
      if (w.awareness.watching(foe.id)) spottedAt ??= now;
      // Looking right at them, as they turn up.
      if (spottedAt === null) foe.body.yaw = 0;
      return shots.length > 0;
    });
    return now - spottedAt!;
  };

  it("takes a surprised guard well over a second, and one who is in a fight already less", () => {
    const [surprised, warned] = [delay(false), delay(true)];
    expect(surprised).toBeGreaterThan(1.3);
    expect(surprised).toBeLessThan(4);
    expect(warned).toBeLessThan(surprised - 0.4);
  });
});
