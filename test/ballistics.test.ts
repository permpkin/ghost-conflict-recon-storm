import { describe, expect, it } from "vitest";
import { type CalibreId, CALIBRES, damageLeft, DEADLY, energyAt, forceAt, partHit, tearsOff } from "../shared/ballistics";

const ids = Object.keys(CALIBRES) as CalibreId[];

describe("ballistics", () => {
  it("matches the energy of real rounds at the muzzle", () => {
    expect(energyAt("9mm", 0)).toBeCloseTo(518, 0);
    expect(energyAt("5.56", 0)).toBeCloseTo(1693, 0);
    expect(energyAt("50", 0)).toBeCloseTo(16634, 0);
    expect(forceAt("5.56", 0)).toBeCloseTo(1, 2);
  });

  it.each(ids)("weakens %s with the distance", (id) => {
    expect(energyAt(id, 100)).toBeLessThan(energyAt(id, 10));
    expect(forceAt(id, 100)).toBeLessThanOrEqual(forceAt(id, 10));
    expect(damageLeft(id, 0)).toBe(1);
    expect(damageLeft(id, 100)).toBeLessThan(damageLeft(id, 10));
  });

  it("takes limbs by calibre and distance", () => {
    const leg = (id: CalibreId, distance: number, dying = false) => tearsOff("leg", energyAt(id, distance), dying);
    expect([leg("50", 50), leg("50", 60), leg("7.62x51", 0)]).toEqual([true, false, false]);
    expect([leg("50", 220, true), leg("7.62x51", 25, true), leg("7.62x51", 35, true), leg("5.56", 0, true)]).toEqual([true, true, false, false]);
  });

  it("takes nothing off that isn't deadly", () => {
    for (const part of ["arm", "leg", "head"] as const) expect(tearsOff(part, DEADLY, false)).toBe(false);
  });

  it("tells shoulders from the chest", () => {
    expect([partHit("body", 0.05), partHit("body", 0.2), partHit("legs", 0), partHit("head", 0)]).toEqual([null, "arm", "leg", "head"]);
  });
});
