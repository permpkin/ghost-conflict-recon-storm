import { describe, expect, it } from "vitest";
import { AiDirector } from "../shared/ai";
import { buildMap } from "../shared/map-build";
import { parseMapFile } from "../shared/map-file";
import type { GameMap } from "../shared/map";
import { BUILT_IN, createDesertMap } from "../shared/maps";
import { distance2d, seededRandom } from "../shared/math";
import { type Puff, Smoke, SMOKE, smokeBetween } from "../shared/smoke";
import { Stance } from "../shared/soldier";
import { USUAL_WIND, type Wind, windChoice, windOf, windVector } from "../shared/wind";
import { World } from "../shared/world";

const desert = createDesertMap();
const flat = (wind: Wind): GameMap => ({
  ...desert, wind, sight: 1, hour: 12, heights: new Float32Array(desert.heights.length), boxes: [], zones: [], guards: [], vehicles: [], routes: [], foliage: [],
});
const blast = { x: 0, y: 0, z: -10 };
const smokeAt = (wind: Wind, seconds: number, radius = 7): Puff[] => {
  const smoke = new Smoke();
  smoke.add(blast, radius, 5);
  return smoke.puffs(flat(wind), 5 + seconds);
};
const middle = (puffs: Puff[]) => ({
  x: puffs.reduce((sum, p) => sum + p.x, 0) / puffs.length,
  z: puffs.reduce((sum, p) => sum + p.z, 0) / puffs.length,
});

describe("wind", () => {
  it("blows toward a compass point, with north up the map", () => {
    expect(windVector({ speed: 4, toward: 0 }).z).toBeCloseTo(-4);
    expect(windVector({ speed: 4, toward: 90 }).x).toBeCloseTo(4);
  });

  it("is what the match was set up with, or else the map's own", () => {
    const own = { speed: 6, toward: 90 };
    const asked = (text: string) => windOf(own, windChoice(new URLSearchParams(text)));
    expect(asked("")).toEqual(own);
    expect(asked("wind=&windway=")).toEqual(own);
    expect(asked("wind=0")).toEqual({ speed: 0, toward: 90 });
    expect(asked("wind=1e9&windway=45")).toEqual({ speed: 15, toward: 45 });
    expect(asked("wind=NaN&windway=x")).toEqual(own);
  });

  it("is saved with a map, checked, and usual on maps without any", () => {
    const file = BUILT_IN.desert();
    const wind = { speed: 7, toward: 200 };
    expect(parseMapFile({ ...file, wind })).toMatchObject({ file: { wind } });
    expect(parseMapFile({ ...file, wind: { speed: 99, toward: 0 } })).toHaveProperty("error");
    expect(parseMapFile({ ...file, wind: null })).toHaveProperty("error");
    expect(buildMap({ ...file, wind: undefined }).wind).toEqual(USUAL_WIND);
  });
});

describe("smoke", () => {
  it("goes with the wind, spreads out and is soon gone", () => {
    const wind = { speed: 5, toward: 90 };
    const [early, late] = [smokeAt(wind, 0.5), smokeAt(wind, 2.9)];
    expect(middle(late).x - middle(early).x).toBeGreaterThan(2);
    expect(Math.abs(middle(late).z - blast.z)).toBeLessThan(2);
    expect(Math.max(...late.map((p) => p.r))).toBeGreaterThan(Math.max(...early.map((p) => p.r)) * 1.5);
    expect(smokeAt(wind, 6)).toEqual([]);
  });

  it("hangs where it is without wind, and is larger from larger blasts", () => {
    expect(distance2d(middle(smokeAt({ speed: 0, toward: 0 }, 2.9)), blast)).toBeLessThan(4);
    const widest = (radius: number) => Math.max(...smokeAt(USUAL_WIND, 2, radius).map((p) => p.r));
    expect(widest(8)).toBeGreaterThan(widest(4.5));
  });

  it("is the same in every browser", () => {
    expect(smokeAt(USUAL_WIND, 2)).toEqual(smokeAt(USUAL_WIND, 2));
  });

  it("only counts between two points", () => {
    const puff: Puff = { x: 0, y: 1, z: -10, r: 5, thick: 1, age: 0, seed: 0 };
    const at = (z: number, x = 0) => ({ x, y: 1, z });
    expect(smokeBetween([puff], at(0), at(-20))).toBeCloseTo(8 * SMOKE.dense);
    expect(smokeBetween([puff], at(0), at(-10))).toBeCloseTo(4 * SMOKE.dense);
    expect(smokeBetween([puff], at(0), at(-5))).toBe(0);
    expect(smokeBetween([puff], at(0, 6), at(-20, 6))).toBe(0);
  });

  it("hides a soldier from an enemy until it has blown away", () => {
    const wind = { speed: 5, toward: 90 };
    /** Whether an enemy at the origin sees a player 20 m away, this long after a blast between them. */
    const seen = (seconds: number | null) => {
      const w = new World("coop", seededRandom(4), { ...flat(wind), guards: [{ x: 0, z: 0, yaw: 0 }] });
      w.addPlayer(1, "A");
      const foe = w.soldiers.find((s) => s.team === 1)!;
      for (const s of w.soldiers) Object.assign(s.body, { x: 80, y: 0, z: 80 });
      Object.assign(foe.body, { x: 0, z: 0, yaw: 0 });
      Object.assign(w.soldiers[0].body, { x: 0, z: -20, stance: Stance.Stand });
      const ai = new AiDirector(w.map, seededRandom(8));
      const puffs = seconds === null ? [] : smokeAt(wind, seconds);
      return Array.from({ length: 50 }).some(() =>
        ai.think(0.1, w.roster(), w.rows(), [], [], [], undefined, [], [], [], puffs).some((i) => i.id === foe.id && i.sees === 0));
    };
    expect(seen(null)).toBe(true);
    expect(seen(0.7)).toBe(false);
    expect(seen(6)).toBe(true);
  });
});
