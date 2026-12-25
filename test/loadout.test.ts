import { describe, expect, it } from "vitest";
import { gunIn, type Outfits, packOutfits, parseOutfits, PRIMARIES, SECONDARIES, SQUAD_ROLES, STANDARD } from "../shared/loadout";
import { buildMap } from "../shared/map-build";
import { BUILT_IN } from "../shared/maps";
import { seededRandom } from "../shared/math";
import { type Mode, NOBODY, parseClientMessage } from "../shared/protocol";
import { DT, Life } from "../shared/soldier";
import { World } from "../shared/world";

const desert = buildMap(BUILT_IN.desert());
const match = (mode: Mode = "coop") => new World(mode, seededRandom(4), desert);
const all = (more: Partial<Outfits["assault"]>): Outfits =>
  Object.fromEntries(SQUAD_ROLES.map((r) => [r, { ...STANDARD[r], ...more }])) as Outfits;
const squad = (w: World, team = 0, n = 0) => w.soldiers.filter((s) => s.team === team && s.squad === n);
const primaries = (w: World, team = 0, n = 0) => squad(w, team, n).map((s) => s.outfit.primary);
const standard = SQUAD_ROLES.map((r) => STANDARD[r].primary);

describe("picking guns and looks", () => {
  it("reads back what it wrote, and refuses anything it doesn't know", () => {
    const outfits = all({ primary: "smg", secondary: "heavypistol", model: "breacher", camo: "snow", tone: "dark" });
    const text = packOutfits(outfits);
    expect(parseOutfits(text)).toEqual(outfits);
    expect(parseClientMessage(JSON.stringify({ t: "outfits", outfits: text }))).toEqual({ t: "outfits", outfits });
    const [first, ...rest] = text.split(";");
    const bad = [
      null, 5, {}, "", first, `${text};${first}`, rest.join(";"),
      text.replace("smg", "pistol"), text.replace("smg", "toString"), text.replace("smg", "__proto__"), text.replace("snow", ""),
      text.replace("dark", "dark,dark"), text + " ".repeat(500),
    ];
    for (const b of bad) {
      expect(parseOutfits(b)).toBeNull();
      expect(parseClientMessage(JSON.stringify({ t: "outfits", outfits: b }))).toBeNull();
    }
  });

  it("never lets swapping guns beat the pause between two shots of a slow one", () => {
    for (const main of Object.values(PRIMARIES)) {
      for (const side of Object.values(SECONDARIES)) expect(main.draw + side.draw + DT).toBeGreaterThanOrEqual(main.interval);
    }
  });

  it("gives the leader's AI their choice, and everyone else their own soldier", () => {
    const w = match();
    w.addPlayer(1, "A", null, false, all({ primary: "smg", camo: "black" }));
    expect(primaries(w)).toEqual(["smg", "smg", "smg", "smg"]);
    w.addPlayer(2, "B", null, false, all({ primary: "marksman" }));
    const second = w.soldiers[w.players.get(2)!.soldier!];
    expect(primaries(w).filter((p) => p === "marksman")).toHaveLength(1);
    expect(second.outfit.primary).toBe("marksman");
    expect(second.body).toMatchObject({ ammo: PRIMARIES.marksman.magazine, reserve: PRIMARIES.marksman.reserve });
    expect(w.roster()[second.id].outfit).toEqual(second.outfit);
    expect(w.soldiers.filter((s) => s.team === 1).every((s) => s.outfit === STANDARD[s.role])).toBe(true);
  });

  it("changes soldiers at once only while they are fresh, and the rest next round", () => {
    const w = match();
    w.addPlayer(1, "A");
    w.takeRecruits();
    const [me, hurt, shooter, fresh] = squad(w);
    expect(me.controller).toBe(1);
    me.body.ammo = 3;
    me.firedAt = w.tick;
    hurt.hp = 40;
    shooter.firedAt = w.tick;
    expect(w.chooseOutfits(1, all({ primary: "lightgun" }))).toBe(false);
    expect(primaries(w)).toEqual([...standard.slice(0, 3), "lightgun"]);
    expect(me.body.ammo).toBe(3);
    expect(w.takeRecruits().map((r) => [r.id, r.outfit.primary])).toEqual([[fresh.id, "lightgun"]]);
    for (const s of w.soldiers) if (s.team === 1) s.life = Life.Dead;
    for (let i = 0; i < 900 && w.round === 1; i++) w.step();
    expect(w.round).toBe(2);
    expect(primaries(w)).toEqual(Array(4).fill("lightgun"));
    expect(squad(w).every((s) => s.body.ammo === gunIn(s.outfit, 0).magazine)).toBe(true);
    // Everyone gets the new roster anyway.
    expect(w.takeRecruits()).toEqual([]);
    expect(w.chooseOutfits(1, all({ primary: "lightgun" }))).toBe(true);
    expect(w.takeRecruits()).toEqual([]);
  });

  it("dresses a new squad for the player who leads it, and leaves the old one as it was", () => {
    const w = match();
    w.addPlayer(1, "A", null, false, all({ primary: "battle" }));
    w.addPlayer(2, "B", null, true, all({ primary: "carbine" }));
    expect(primaries(w, 0, 0)).toEqual(Array(4).fill("battle"));
    expect(primaries(w, 0, 1)).toEqual(Array(4).fill("carbine"));
    const told = new Map(w.takeRecruits().map((r) => [r.id, r.outfit.primary]));
    for (const s of w.soldiers) if (s.team === 0) expect(told.get(s.id)).toBe(s.outfit.primary);
  });

  it("dresses each side of a versus match for its own people", () => {
    const w = match("versus");
    w.addPlayer(1, "A", 0, false, all({ primary: "smg" }));
    expect(primaries(w, 1)).toEqual(standard);
    w.addPlayer(2, "B", 1, false, all({ primary: "sniper" }));
    expect(primaries(w, 0)).toEqual(Array(4).fill("smg"));
    expect(primaries(w, 1)).toEqual(Array(4).fill("sniper"));
  });

  it("changes everyone between waves", () => {
    const w = match("waves");
    w.addPlayer(1, "A");
    for (const s of squad(w)) s.firedAt = 0;
    expect(w.chooseOutfits(1, all({ secondary: "machinepistol" }))).toBe(false);
    const started = () => w.waveRow()!.next === null;
    for (let i = 0; i < 1500 && !started(); i++) w.step();
    expect(squad(w).map((s) => s.outfit.secondary)).not.toContain("machinepistol");
    for (let i = 0; i < 6000 && started(); i++) {
      for (const s of w.soldiers) if (s.team === 1) [s.life, s.hp] = [Life.Dead, 0];
      w.step();
    }
    expect(squad(w).map((s) => s.outfit.secondary)).toEqual(Array(4).fill("machinepistol"));
    expect(squad(w).filter((s) => s.controller === NOBODY)).toHaveLength(3);
  });
});
