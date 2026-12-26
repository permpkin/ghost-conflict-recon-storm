import type { Level } from "../../shared/level";
import { LIMITS, MAP_SIZES, type MapFile, MAX_ENEMIES, packSamples, samplesFor, WHITE } from "../../shared/map-file";
import { mixOf, SURFACES } from "../../shared/surface";
import { clamp } from "../../shared/math";

/** Where the map editor finds a map that this one hands over. */
export const GROUND_KEY = "mapFromLevel";

/** Which of the floors above each other become the ground of the map. */
export type Pick = "lowest" | "highest";
/** Rounds of evening out where a level has no floor. */
const SMOOTHING = 24;
/** Room between a start and the edge of the map. */
const EDGE = 14;

/**
 * A map for the map editor with the ground of a level: its heights, the kinds of ground, the starts and the enemies.
 * Buildings aren't part of it. `highest` takes roofs and bridges for ground, `lowest` what is under them.
 */
export function toHeightmap(level: Level, pick: Pick): MapFile {
  const { info } = level;
  const size = MAP_SIZES.find((s) => s >= info.size) ?? MAP_SIZES.at(-1)!;
  const n = samplesFor(size);
  const heights = new Float32Array(n * n).fill(NaN);
  const ground = new Uint16Array(n * n);
  for (let iz = 0; iz < n; iz++) {
    for (let ix = 0; ix < n; ix++) {
      const [x, z] = [ix * 2 - size / 2, iz * 2 - size / 2];
      let [best, at] = [NaN, -1];
      const offer = (y: number, t: number) => {
        if (at < 0 || (pick === "lowest" ? y < best : y > best)) [best, at] = [y, t];
      };
      // The lowest floor that people get to. Many levels have a sheet of ground under their basements.
      const place = pick === "lowest" ? lowestPlace(level, x, z) : null;
      if (place === null) level.floors.over(x, z, offer);
      else level.floors.over(x, z, (y, t) => Math.abs(y - place) < 0.3 && offer(y, t));
      if (at < 0) continue;
      const i = iz * n + ix;
      heights[i] = best;
      const surface = level.surfaces[at];
      if (surface <= SURFACES.length) ground[i] = mixOf(surface, surface, 0);
    }
  }
  fillGaps(heights, n);

  let [low, high] = [Infinity, -Infinity];
  for (const h of heights) [low, high] = [Math.min(low, h), Math.max(high, h)];
  const relief = clamp(Math.ceil(high - low), LIMITS.relief[0], LIMITS.relief[1]);
  const edge = size / 2 - EDGE;
  const inside = (p: { x: number; z: number }) => Math.abs(p.x) <= edge && Math.abs(p.z) <= edge;
  const spot = ({ x, z }: { x: number; z: number }) => ({ x: round(clamp(x, -edge, edge)), z: round(clamp(z, -edge, edge)) });
  return {
    v: 1, name: `${info.name.replace(/[^\p{L}\p{N} _.'-]/gu, "").slice(0, LIMITS.name - 7).trim()} ground`, biome: info.theme === "desert" ? "desert" : "forest", hour: info.hour, size, relief,
    heights: packSamples(Uint16Array.from(heights, (h) => Math.round(clamp((h - low) / relief, 0, 1) * WHITE))),
    ground: ground.some((v) => v > 0) ? packSamples(ground) : null,
    water: null, items: [], zones: [], vehicles: [], routes: [], stands: [], entries: [], sites: [],
    guards: info.guards.filter(inside).slice(0, MAX_ENEMIES).map((g) => ({ ...spot(g), yaw: round(g.yaw) })),
    spawns: [{ ...spot(info.spawns[0]), yaw: round(info.spawns[0].yaw) }, { ...spot(info.spawns[1]), yaw: round(info.spawns[1].yaw) }],
  };
}

const round = (v: number) => Math.round(v * 1000) / 1000;

function lowestPlace({ walk: { n, cell, counts, heights } }: Level, x: number, z: number): number | null {
  const [ix, iz] = [Math.floor(x / cell + n / 2), Math.floor(z / cell + n / 2)];
  if (ix < 0 || iz < 0 || ix >= n || iz >= n || counts[iz * n + ix] === 0) return null;
  const at = firstPlaces(counts);
  return heights[at[iz * n + ix]] / 100;
}

const firsts = new WeakMap<Uint8Array, Uint32Array>();
/** Number of the first place in each square. */
function firstPlaces(counts: Uint8Array): Uint32Array {
  let list = firsts.get(counts);
  if (!list) {
    list = new Uint32Array(counts.length);
    for (let i = 1; i < counts.length; i++) list[i] = list[i - 1] + counts[i - 1];
    firsts.set(counts, list);
  }
  return list;
}

/** Give places without a height that of the nearest one with, and even them out. */
function fillGaps(heights: Float32Array, n: number): void {
  const gaps = Array.from(heights.keys()).filter((i) => Number.isNaN(heights[i]));
  if (gaps.length === heights.length) return void heights.fill(0);
  let edge = Array.from(heights.keys()).filter((i) => !Number.isNaN(heights[i]));
  const around = (i: number) => [i % n > 0 ? i - 1 : -1, i % n < n - 1 ? i + 1 : -1, i - n, i + n].filter((o) => o >= 0 && o < heights.length);
  while (edge.length > 0) {
    const next: number[] = [];
    for (const i of edge) {
      for (const o of around(i)) {
        if (!Number.isNaN(heights[o])) continue;
        heights[o] = heights[i];
        next.push(o);
      }
    }
    edge = next;
  }
  for (let pass = 0; pass < SMOOTHING; pass++) {
    for (const i of gaps) {
      const near = around(i);
      heights[i] = near.reduce((sum, o) => sum + heights[o], 0) / near.length;
    }
  }
}
