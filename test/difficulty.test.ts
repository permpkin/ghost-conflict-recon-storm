import { describe, expect, it } from "vitest";
import { AiDirector } from "../shared/ai";
import { DIFFICULTIES, type Difficulty, difficultyOf, GrenadeIssue, HARDNESS } from "../shared/difficulty";
import { terrainHeight } from "../shared/map";
import { buildMap } from "../shared/map-build";
import { desert } from "../shared/maps/desert";
import { seededRandom } from "../shared/math";
import { GRENADES, Life } from "../shared/soldier";
import { World } from "../shared/world";

const garrison = (difficulty: Difficulty, seed = 3) => {
  const w = new World("coop", seededRandom(seed), buildMap(desert()), false, 4, difficulty);
  w.addPlayer(1, "A");
  return { w, foes: w.soldiers.filter((s) => s.team === 1) };
};

describe("difficulty", () => {
  it("falls back to normal for anything unknown", () => {
    expect(difficultyOf("hard")).toBe("hard");
    for (const bad of [null, "", "HARD", "toString"]) expect(difficultyOf(bad)).toBe("normal");
  });

  it("never gets easier from one to the next", () => {
    DIFFICULTIES.slice(1).forEach((d, i) => {
      const [a, b] = [HARDNESS[DIFFICULTIES[i]], HARDNESS[d]];
      expect(b.carriers).toBeGreaterThan(a.carriers);
      expect(b.grenades[0]).toBeGreaterThanOrEqual(a.grenades[0]);
      expect(b.grenades[1]).toBeGreaterThanOrEqual(a.grenades[1]);
      expect(b.error).toBeLessThan(a.error);
      expect(b.reaction).toBeLessThan(a.reaction);
      expect(b.alertness).toBeGreaterThan(a.alertness);
    });
  });

  it.each(DIFFICULTIES)("gives the right share of enemies grenades on %s", (d) => {
    const { carriers, grenades: [least, most] } = HARDNESS[d];
    const issue = new GrenadeIssue(HARDNESS[d], seededRandom(1));
    const many = Array.from({ length: 1000 }, () => issue.next());
    expect(Math.abs(many.filter((n) => n > 0).length - 1000 * carriers)).toBeLessThanOrEqual(1);
    expect(new Set(many.filter((n) => n > 0))).toEqual(new Set([least, most]));

    const { w, foes } = garrison(d);
    const having = foes.filter((s) => s.body.grenades > 0);
    expect(Math.abs(having.length - foes.length * carriers)).toBeLessThanOrEqual(1);
    expect(having.every((s) => s.body.grenades >= least && s.body.grenades <= most)).toBe(true);
    for (const s of foes) expect(w.roster()[s.id].grenades).toBe(s.body.grenades);
    for (const s of w.soldiers.filter((s) => s.team === 0)) {
      expect(s.body.grenades).toBe(GRENADES);
      expect(w.roster()[s.id].grenades).toBeUndefined();
    }
  });

  it("keeps grenades out of the first waves, and to the share after that", () => {
    const w = new World("waves", seededRandom(3), buildMap(desert()), false, 4, "elite");
    w.addPlayer(1, "A");
    const enlist = (grenades: number) =>
      w.soldiers.filter((s) => s.team === 1).slice(0, 20).map(({ id }) => {
        w["enlist"](id, "assault", { x: 0, z: 0 }, { skill: 0, grenades });
        return w.soldiers[id].body.grenades;
      });
    expect(Math.max(...enlist(0))).toBe(0);
    const one = enlist(1);
    expect(Math.max(...one)).toBe(1);
    expect(Math.abs(one.filter((n) => n > 0).length - 16)).toBeLessThanOrEqual(1);
    expect(Math.max(...enlist(3))).toBe(3);
  });

  /** Seconds until an AI soldier on `team` first shoots at someone 16 m in front of them, who does nothing. */
  const firstShot = (difficulty: Difficulty, team: 0 | 1) => {
    const { w, foes } = garrison(difficulty);
    const [me, mate] = w.soldiers;
    const foe = foes[0];
    const other = team === 0 ? mate : me;
    for (const s of w.soldiers) if (s !== other && s !== foe && s !== me) s.life = Life.Dead;
    // The one person here is the target, or stands well behind the teammate being timed.
    const at = { x: mate.body.x, z: mate.body.z };
    if (team === 0) me.body.z = at.z + 8;
    Object.assign(other.body, { ...at, yaw: 0, grenades: 0 });
    Object.assign(foe.body, { x: at.x, z: at.z - 16, yaw: Math.PI, grenades: 0 });
    for (const s of [me, other, foe]) s.body.y = terrainHeight(w.map, s.body.x, s.body.z);
    const ai = new AiDirector(w.map, seededRandom(6), difficulty);
    for (let i = 0; i < 900; i++) {
      if (i % 3 === 0) {
        w.setAiInputs(1, ai.think(0.1, w.roster(), w.rows(), w.orderRows(1), w.fleet.rows(), [], [team], w.awareness.rows(), [], [], [], w.jobRows()));
      }
      w.step();
      const events = w.takeEvents();
      if (events.some((e) => e.k === "shot" && w.soldiers[e.id].team === team)) return i / 30;
    }
    throw new Error("Nobody fired");
  };

  it("makes enemies quicker to shoot", () => {
    const [easy, normal, elite] = [firstShot("easy", 1), firstShot("normal", 1), firstShot("elite", 1)];
    expect(normal).toBeLessThan(easy);
    expect(elite).toBeLessThan(normal);
  });

  it("leaves the squad's own AI alone", () => {
    expect(firstShot("elite", 0)).toBe(firstShot("easy", 0));
  });
});
