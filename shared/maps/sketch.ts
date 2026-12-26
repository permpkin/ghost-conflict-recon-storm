import { footprint, isBuilding, isFoliage, type ItemKind, ITEMS, type MapItem, type Turn, usualItem } from "../items";
import type { Biome, Guard, Route, Site, Spawn, WaveEntry } from "../map";
import { type MapFile, type MapSize, packSamples, samplesFor, WHITE } from "../map-file";
import { clamp, distance2d, lerp, seededRandom } from "../math";
import { coat, type Surface } from "../surface";

export interface Circle {
  x: number;
  z: number;
  r: number;
}

type Plan = Omit<MapFile, "v" | "heights" | "ground" | "items" | "guards" | "routes" | "stands" | "entries" | "sites"> & {
  biome: Biome;
  size: MapSize;
  guards?: Guard[];
  routes?: Route[];
  stands?: Spawn[];
  entries?: WaveEntry[];
  sites?: Site[];
  /** Terrain height in metres. */
  height: (x: number, z: number) => number;
  /** Coats of paint for a spot, the lowest first: a surface and the share it covers. */
  paint?: (x: number, z: number, height: number) => [Surface, number][];
};

/** A map file with terrain and no objects yet. */
export function sketch({ height, paint, guards = [], routes = [], stands = [], entries = [], sites = [], ...plan }: Plan): MapFile {
  const n = samplesFor(plan.size);
  const cell = plan.size / (n - 1);
  const levels = new Uint16Array(n * n);
  const ground = new Uint16Array(n * n);
  for (let iz = 0; iz < n; iz++) {
    for (let ix = 0; ix < n; ix++) {
      const [x, z] = [ix * cell - plan.size / 2, iz * cell - plan.size / 2];
      const h = height(x, z);
      levels[iz * n + ix] = Math.round(clamp(h / plan.relief, 0, 1) * WHITE);
      for (const [surface, share] of paint?.(x, z, h) ?? []) ground[iz * n + ix] = coat(ground[iz * n + ix], surface, share);
    }
  }
  return { v: 1, ...plan, heights: packSamples(levels), ground: paint ? packSamples(ground) : null, items: [], guards, routes, stands, entries, sites };
}

const round = (v: number, digits: number) => Number(v.toFixed(digits));

/** An item with some of its usual measurements changed. */
export const item = (kind: ItemKind, x: number, z: number, more: Partial<MapItem> = {}): MapItem => ({
  ...usualItem(kind, x, z),
  ...more,
});

/** An item whose width and depth are given as they lie on the map. */
export const laid = (kind: ItemKind, x: number, z: number, w: number, d: number, more: Partial<MapItem> = {}): MapItem => {
  const turn: Turn = more.turn ?? (ITEMS[kind].d[0] === ITEMS[kind].d[2] && d > w ? 1 : 0);
  return item(kind, x, z, { ...more, turn, ...(turn % 2 ? { w: d, d: w } : { w, d }) });
};

/** Smooth random hills, the same on every machine. Values run from 0 to 1. */
export function valueNoise(seed: number): (x: number, z: number) => number {
  const random = seededRandom(seed);
  const table = Array.from({ length: 256 }, random);
  const at = (ix: number, iz: number) => table[(ix * 73 + iz * 151) & 255];
  const smooth = (t: number) => t * t * (3 - 2 * t);
  return (x, z) => {
    const ix = Math.floor(x);
    const iz = Math.floor(z);
    const fx = smooth(x - ix);
    const fz = smooth(z - iz);
    return lerp(
      lerp(at(ix, iz), at(ix + 1, iz), fx),
      lerp(at(ix, iz + 1), at(ix + 1, iz + 1), fx),
      fz,
    );
  };
}

/** Level the ground inside each circle and blend it out over `blend` metres. */
export function withPads(raw: (x: number, z: number) => number, pads: readonly Circle[], blend = 12) {
  return (x: number, z: number) => {
    let h = raw(x, z);
    for (const p of pads) {
      const t = clamp((Math.hypot(x - p.x, z - p.z) - p.r) / blend, 0, 1);
      h = lerp(raw(p.x, p.z), h, t * t * (3 - 2 * t));
    }
    return h;
  };
}

/** 0 inside the map, rising to 1 at its edge. */
export const rimAt = (size: number, x: number, z: number, width = 0.18) =>
  clamp((Math.max(Math.abs(x), Math.abs(z)) / (size / 2) - 1 + width) / width, 0, 1);

interface Scatter {
  seed: number;
  count: number;
  /** Repeat a kind to make it more common. */
  kinds: readonly ItemKind[];
  /** Metres between scattered objects. */
  gap: number;
  keepOut: readonly Circle[];
  allowed?: (x: number, z: number) => boolean;
}

/** Spread trees, rocks or foliage at random, clear of starts, vehicles, buildings and roads. */
export function scatter(file: MapFile, { seed, count, kinds, gap, keepOut, allowed = () => true }: Scatter): void {
  const random = seededRandom(seed);
  const near = (list: readonly { x: number; z: number }[], x: number, z: number, d: number) =>
    list.some((o) => Math.hypot(o.x - x, o.z - z) < d);
  const added: MapItem[] = [];
  const solid = file.items.map((i) => ({ x: i.x, z: i.z, ...footprint(i), room: isBuilding(i.kind) ? 1.6 : 1, natural: ITEMS[i.kind].group === "Trees and rocks" }));
  for (let tries = 0; added.length < count && tries < count * 40; tries++) {
    const x = round((random() - 0.5) * (file.size - 12), 2);
    const z = round((random() - 0.5) * (file.size - 12), 2);
    const kind = kinds[Math.floor(random() * kinds.length)];
    const [a, b, c] = [random(), random(), random()];
    if (keepOut.some((p) => Math.hypot(x - p.x, z - p.z) < p.r)) continue;
    if (near(added, x, z, gap) || near(file.vehicles, x, z, 7) || near(file.spawns, x, z, 7)) continue;
    const spec = ITEMS[kind];
    const size = ([lo, , hi]: readonly [number, number, number], t: number) => round(lerp(lo, hi, 0.15 + t * 0.7), 2);
    const next = item(kind, x, z, { w: size(spec.w, a), d: size(spec.d, b), h: size(spec.h, c * 0.85) });
    // Foliage grows around trees and rocks, but its edge stays out of everything people built.
    const reach = (natural: boolean, side: number) => (isFoliage(kind) && !natural ? side / 2 - 0.6 : 0);
    if (solid.some((s) =>
      Math.abs(x - s.x) < s.w / 2 + s.room + reach(s.natural, next.w) && Math.abs(z - s.z) < s.d / 2 + s.room + reach(s.natural, next.d))) continue;
    if (!allowed(x, z)) continue;
    added.push(next);
  }
  file.items.push(...added);
}

/** Distance from a point to a line through several points. */
export function pathDistance(path: readonly { x: number; z: number }[], x: number, z: number): number {
  let best = Infinity;
  for (let i = 1; i < path.length; i++) {
    const [a, b] = [path[i - 1], path[i]];
    const [dx, dz] = [b.x - a.x, b.z - a.z];
    const t = clamp(((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz), 0, 1);
    best = Math.min(best, distance2d({ x, z }, { x: a.x + dx * t, z: a.z + dz * t }));
  }
  return best;
}
