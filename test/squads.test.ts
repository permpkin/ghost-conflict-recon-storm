import { describe, expect, it } from "vitest";
import { buildMap } from "../shared/map-build";
import { BUILT_IN } from "../shared/maps";
import { distance2d, seededRandom } from "../shared/math";
import { type MatchSize, type Mode, NOBODY, parseClientMessage } from "../shared/protocol";
import { Life } from "../shared/soldier";
import { World } from "../shared/world";

const desert = buildMap(BUILT_IN.desert());
const match = (mode: Mode, size?: MatchSize) => new World(mode, seededRandom(4), desert, false, size);
const ours = (w: World, team = 0) => w.soldiers.filter((s) => s.team === team && s.squad !== undefined);
/** People in each squad of a side, counting only squads that are on the map. */
const people = (w: World, team = 0) => {
  const out: number[] = [];
  for (const s of ours(w, team)) out[s.squad!] = (out[s.squad!] ?? 0) + (s.controller === NOBODY ? 0 : 1);
  return out;
};
const squadOf = (w: World, id: number) => w.soldiers.find((s) => s.controller === id)?.squad;
const endRound = (w: World) => {
  const { round } = w;
  for (const s of w.soldiers) if (s.team === 1) s.life = Life.Dead;
  for (let i = 0; i < 900 && w.round === round; i++) w.step();
  expect(w.round).toBe(round + 1);
};

describe("choosing squads", () => {
  it.each(["coop", "waves"] as const)("lets four people lead one to four squads in any mix in %s, each filled up to four", (mode) => {
    const mixes: [boolean[], number[]][] = [
      [[false, false, false, false], [4]],
      [[true, true, false, false], [3, 1]],
      [[true, true, true, false], [2, 1, 1]],
      [[true, true, true, true], [1, 1, 1, 1]],
    ];
    for (const [leads, expected] of mixes) {
      const w = match(mode);
      leads.forEach((lead, i) => expect(w.addPlayer(i + 1, `P${i}`, null, lead)).toBe(true));
      w.step();
      expect(people(w)).toEqual(expected);
      expect(ours(w)).toHaveLength(expected.length * 4);
      expect(w.addPlayer(5, "late", null, true)).toBe(false);
      expect(w.soldiers.every((s, i) => s.id === i)).toBe(true);
    }
  });

  it("lets people split up and join each other during a match, and tells clients about new soldiers", () => {
    const w = match("coop");
    w.addPlayer(1, "A");
    w.addPlayer(2, "B");
    w.takeRecruits();
    const enemies = w.soldiers.filter((s) => s.team === 1).length;
    expect(w.chooseSquad(2, null)).toBe(true);
    expect(people(w)).toEqual([1, 1]);
    const recruits = w.takeRecruits();
    expect(recruits.filter((r) => r.team === 0 && r.squad === 1)).toHaveLength(4);
    expect(w.soldiers.filter((s) => s.team === 1).length).toBeGreaterThan(enemies);
    for (const { id, team, zone } of recruits) {
      if (team !== 1) continue;
      expect(zone).toBeDefined();
      expect(ours(w).every((s) => distance2d(s.body, w.soldiers[id].body) > 35)).toBe(true);
    }
    expect(w.chooseSquad(1, 1)).toBe(true);
    expect(people(w)).toEqual([0, 2]);
    // The squad left behind is taken over, so nobody can call up fresh soldiers without end.
    expect(w.chooseSquad(1, null)).toBe(true);
    expect(people(w)).toEqual([1, 1]);
    expect(w.chooseSquad(1, null)).toBe(true);
    expect(ours(w)).toHaveLength(8);
  });

  it("refuses squads that don't exist or are full", () => {
    const w = match("coop", 8);
    for (let i = 1; i <= 5; i++) w.addPlayer(i, `P${i}`);
    expect(people(w)).toEqual([4, 1]);
    expect(w.chooseSquad(5, 0)).toBe(false);
    expect(w.chooseSquad(5, 2)).toBe(false);
    expect(w.chooseSquad(99, 0)).toBe(false);
    expect(squadOf(w, 5)).toBe(1);
    expect(parseClientMessage('{"t":"squad","squad":null}')).toEqual({ t: "squad", squad: null });
    for (const bad of ["-1", "1.5", '"1"', "[0]"]) expect(parseClientMessage(`{"t":"squad","squad":${bad}}`)).toBeNull();
    expect(parseClientMessage('{"t":"squad"}')).toBeNull();
  });

  it("starts the next mission with only the squads people want", () => {
    const w = match("coop");
    for (let i = 1; i <= 3; i++) w.addPlayer(i, `P${i}`, null, true);
    expect(people(w)).toEqual([1, 1, 1]);
    w.removePlayer(2);
    expect(people(w)).toEqual([1, 0, 1]);
    endRound(w);
    expect(people(w)).toEqual([1, 1]);
    expect(w.playerList().map((p) => p.squad)).toEqual([0, 1]);
  });

  it("waits for someone to be up in the chosen squad", () => {
    const w = match("coop");
    w.addPlayer(1, "A", null, true);
    w.addPlayer(2, "B", null, true);
    for (const s of ours(w)) if (s.squad === 0 && s.controller === NOBODY) s.life = Life.Dead;
    expect(w.chooseSquad(2, 0)).toBe(true);
    expect(squadOf(w, 2)).toBe(1);
    endRound(w);
    expect(people(w)).toEqual([2]);
  });

  it("gives both sides of a versus match the same number, from the next round once there are opponents", () => {
    const w = match("versus");
    w.addPlayer(1, "A", 0);
    w.addPlayer(2, "B", 0, true);
    expect([people(w, 0), people(w, 1)]).toEqual([[1, 1], [0, 0]]);
    w.addPlayer(3, "C", 1);
    w.addPlayer(4, "D", 0, true);
    expect(ours(w, 0)).toHaveLength(8);
    expect(squadOf(w, 4)).toBeDefined();
    endRound(w);
    expect([people(w, 0), people(w, 1)]).toEqual([[1, 1, 1], [1, 0, 0]]);
  });
});
