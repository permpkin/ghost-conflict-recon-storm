import { describe, expect, it } from "vitest";
import type { Role } from "../shared/loadout";
import { buildMap } from "../shared/map-build";
import { BUILT_IN } from "../shared/maps";
import { distance2d, seededRandom } from "../shared/math";
import { ALONE, matchSize, type Mode, NOBODY, squadRoles } from "../shared/protocol";
import { Life } from "../shared/soldier";
import { planWave } from "../shared/waves";
import { World } from "../shared/world";

const desert = buildMap(BUILT_IN.desert());
const play = (mode: Mode, roles: readonly Role[]) => {
  const w = new World(mode, seededRandom(4), desert, false, ALONE, "normal", true, roles);
  expect(w.addPlayer(1, "A", null, true)).toBe(true);
  return w;
};
const ours = (w: World) => w.soldiers.filter((s) => s.team === 0);

describe("single player", () => {
  it.each<Role[]>([["sniper"], ["gunner", "medic"], ["assault", "sniper", "medic"], ["assault", "gunner", "sniper", "medic"]])(
    "has one soldier for the player and AI in the rest (%s, %s, %s, %s)",
    (...asked) => {
      const roles = asked.filter(Boolean);
      for (const mode of ["coop", "waves"] as const) {
        const w = play(mode, roles);
        w.step();
        expect(ours(w).map((s) => s.role)).toEqual(roles);
        expect(ours(w).filter((s) => s.controller === NOBODY)).toHaveLength(roles.length - 1);
        expect(w.addPlayer(2, "B")).toBe(false);
        expect(w.chooseSquad(1, null)).toBe(true);
        expect(ours(w)).toHaveLength(roles.length);
        const middle = ours(w).reduce((sum, s) => sum + s.body.x / roles.length, 0);
        for (const s of ours(w)) expect(distance2d(s.body, { x: middle, z: s.body.z })).toBeLessThan(5);
      }
    },
  );

  it("is lost when a soldier without teammates goes down, and starts again with the same one", () => {
    const w = play("coop", ["sniper"]);
    ours(w)[0].life = Life.Downed;
    ours(w)[0].bleedOut = 900;
    w.step();
    expect(w.phase).toBe("won1");
    const { round } = w;
    for (let i = 0; i < 900 && w.round === round; i++) w.step();
    expect(ours(w).map((s) => [s.role, s.controller])).toEqual([["sniper", 1]]);
  });

  it("leaves the commander a squad of any size", () => {
    const w = play("coop", ["sniper"]);
    expect(w.command(1, true)).toBe(true);
    w.step();
    expect(ours(w).map((s) => s.controller)).toEqual([NOBODY]);
  });

  it("sends smaller waves at smaller squads, which still grow", () => {
    for (let n = 1; n < 40; n++) {
      for (let missing = 1; missing < 4; missing++) {
        expect(planWave(n, 1, missing).count).toBeLessThanOrEqual(planWave(n, 1, missing - 1).count);
      }
      expect(planWave(n, 1, 3).count).toBeGreaterThan(0);
      expect(planWave(n + 1, 1, 3).count).toBeGreaterThanOrEqual(planWave(n, 1, 3).count);
    }
    expect(planWave(6, 1, 3).count).toBeLessThan(planWave(6, 1).count);
  });

  it("only takes what was asked for when nobody can join", () => {
    expect(squadRoles(ALONE, "medic,assault")).toEqual(["assault", "medic"]);
    for (const bad of [null, "", "cook"]) expect(squadRoles(ALONE, bad)).toHaveLength(4);
    expect(squadRoles(4, "medic")).toHaveLength(4);
    expect([matchSize("coop", "1"), matchSize("waves", "1"), matchSize("versus", "1"), matchSize("coop", "2")]).toEqual([1, 1, 8, 4]);
  });
});
