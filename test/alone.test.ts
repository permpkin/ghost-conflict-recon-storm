import { describe, expect, it } from "vitest";
import { type Role, SQUAD_ROLES } from "../shared/loadout";
import { AiDirector } from "../shared/ai";
import { buildMap } from "../shared/map-build";
import { BUILT_IN } from "../shared/maps";
import { distance2d, seededRandom } from "../shared/math";
import { ALONE, matchSize, type Mode, NOBODY, squadCount, squadRoles } from "../shared/protocol";
import { Life } from "../shared/soldier";
import { planWave } from "../shared/waves";
import { World } from "../shared/world";

const desert = buildMap(BUILT_IN.desert());
const play = (mode: Mode, roles: readonly Role[], squads = 1) => {
  const w = new World(mode, seededRandom(4), desert, false, ALONE, "normal", true, roles, squads);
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

  it("gives a commander up to four squads, who all take orders", () => {
    const w = play("coop", SQUAD_ROLES, 4);
    const lone = play("coop", SQUAD_ROLES);
    expect(ours(w)).toHaveLength(16);
    expect(w.soldiers.length - 16).toBeGreaterThan(lone.soldiers.length - 4);
    expect(w.command(1, true)).toBe(true);
    w.step();
    expect(w.playerList()[0]).toMatchObject({ commands: true, leads: [0, 1, 2, 3] });
    expect(ours(w).every((s) => s.controller === NOBODY && s.order.kind === "hold")).toBe(true);
    for (const s of ours(w)) w.setPath(1, s.id, [{ x: s.body.x + 5, y: s.body.y, z: s.body.z }]);
    expect(ours(w).every((s) => s.order.kind === "go")).toBe(true);
    expect(w.orderRows(1).filter((r) => r[0] < 16)).toHaveLength(16);
    // Another squad's soldiers count for what the commander may look at.
    const far = ours(w).find((s) => s.squad === 3)!;
    Object.assign(far.body, { x: 90, z: -90 });
    w.setLook(1, { x: 90, z: -90 });
    expect(distance2d(w.viewpoint(1), { x: 90, z: -90 })).toBeLessThan(1);
  });

  it("has the other squads keep their orders while the player fights in one", () => {
    const w = play("coop", ["assault", "medic"], 3);
    for (const s of w.soldiers) if (s.team === 1) s.life = Life.Dead;
    w.soldiers.find((s) => s.team === 1)!.life = Life.Active;
    w.command(1, true);
    const third = ours(w).filter((s) => s.squad === 2);
    const goal = { x: third[0].body.x + 6, y: third[0].body.y, z: third[0].body.z };
    w.setPath(1, third[0].id, [goal]);
    expect(w.marksFor(1)).toHaveLength(1);
    expect(w.switchSoldier(1, ours(w).find((s) => s.squad === 1)!.id)).toBe(true);
    expect(w.playerList()[0]).toMatchObject({ commands: false, leads: [0, 2] });
    expect(w.marksFor(1)).toEqual([]);
    const start = { ...third[1].body };
    const ai = new AiDirector(w.map, seededRandom(7));
    for (let i = 0; i < 180; i++) {
      if (i % 3 === 0) w.setAiInputs(1, ai.think(0.1, w.roster(), w.rows(), w.orderRows(1), w.fleet.rows(), [], [0], [], w.arms().guns, w.playerList()));
      w.step();
    }
    expect(third.map((s) => s.order.kind)).toEqual(["go", "hold"]);
    expect(distance2d(third[0].body, goal)).toBeLessThan(2.5);
    expect(distance2d(third[1].body, start)).toBeLessThan(4);
  });

  it("starts the next mission with as many squads, still under command", () => {
    const w = play("coop", SQUAD_ROLES, 3);
    w.command(1, true);
    for (const s of ours(w)) s.life = Life.Dead;
    w.step();
    expect(w.phase).toBe("won1");
    const { round } = w;
    for (let i = 0; i < 900 && w.round === round; i++) w.step();
    expect(ours(w)).toHaveLength(12);
    expect(w.playerList()[0]).toMatchObject({ commands: true, leads: [0, 1, 2] });
  });

  it("only gives several squads to someone alone", () => {
    expect(["1", "4", "5", "0", "2.5", "x", null].map((n) => squadCount(ALONE, n))).toEqual([1, 4, 1, 1, 1, 1, 1]);
    expect(squadCount(4, "3")).toBe(1);
  });
});
