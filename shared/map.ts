import type { Weather } from "./conditions";
import type { Crate } from "./kits";
import type { Lamp } from "./lamps";
import type { Level } from "./level";
import { clamp, type Vec3 } from "./math";
import { solidsAlong, solidsAround } from "./solids";
import type { VehicleKind } from "./vehicle";
import type { Wind } from "./wind";

export type BoxKind = "wall" | "roof" | "metal" | "crate" | "sandbag" | "rock" | "trunk" | "brick" | "fence" | "barrel" | "glass" | "supply";

export type TreeKind = "pine" | "oak" | "palm" | "cypress" | "dead";
export type Look = TreeKind | "timber" | "concrete" | "slab" | "tiles";

export const BIOMES = ["desert", "forest", "swamp", "city"] as const;
export type Biome = (typeof BIOMES)[number];

/** Axis-aligned solid. Centre plus half extents. */
export interface Box {
  x: number;
  y: number;
  z: number;
  hx: number;
  hy: number;
  hz: number;
  kind: BoxKind;
  /** Which model or surface to draw, where a kind has several. */
  look?: Look;
  /** For parts of a building: where it meets the ground, so that its surface runs on from one part to the next. */
  foot?: number;
  /** For trees of a converted level: which of its models to draw, how large, and which way it is turned. */
  tree?: { model: number; scale: number; turn: number };
  /** Index of the breakable object this belongs to. Set by Scenery. */
  piece?: number;
}

export interface EnemyZone {
  x: number;
  z: number;
  radius: number;
  count: number;
  /** Index of the route these enemies walk. Without one they stay in the zone. */
  route?: number;
}

/** A rough travel plan: a line of points to pass by in order. */
export interface Route {
  /** What to do at the last point: turn around, or stay there. */
  end: "return" | "stay";
  points: { x: number; y?: number; z: number }[];
}

export interface Spawn {
  x: number;
  /** Which floor, where a level has several above each other. */
  y?: number;
  z: number;
  yaw: number;
}

/** An enemy who guards one spot, or walks a route from there. */
export interface Guard extends Spawn {
  route?: number;
}

export interface VehicleSpawn extends Spawn {
  kind: VehicleKind;
  team: 0 | 1;
  /** Enemies who start aboard in co-op and drive the route. Without a crew it waits for players. */
  crew?: number;
  route?: number;
}

/** Where enemies arrive in wave mode. */
export interface WaveEntry {
  x: number;
  y?: number;
  z: number;
  by: "foot" | "vehicle";
}

/** Somewhere enemies go between fights: to relieve themselves, or with the bodies they clear away. */
export interface Site {
  use: (typeof SITE_USES)[number];
  x: number;
  y?: number;
  z: number;
}
export const SITE_USES = ["toilet", "bodies"] as const;

/** Bushes or tall grass filling an oval. People walk through it, bullets too, but it blocks the view. */
export interface Foliage {
  kind: "grass" | "bush";
  x: number;
  z: number;
  rx: number;
  rz: number;
  /** Height above the ground. */
  h: number;
  /** Height of the ground, where a level has several floors above each other. */
  y?: number;
}

/** A flat strip drawn on the ground. */
export interface Road {
  x: number;
  z: number;
  w: number;
  d: number;
}

export interface GameMap {
  name: string;
  biome: Biome;
  /** Time of day, 0 to 24. */
  hour: number;
  /** Missing on maps that are just as they were made. */
  weather?: Weather;
  /** Height of the water surface, or null for a dry map. */
  water: number | null;
  /** How far AI sees here compared with a clear day, from fog and darkness. */
  sight: number;
  wind: Wind;
  /** Side length in metres. The map is centred on the origin. */
  size: number;
  /** Height samples per side. */
  samples: number;
  heights: Float32Array;
  /** Painted ground, one mix per height sample (see surface.ts), or null when nothing is painted. */
  ground: Uint16Array | null;
  /** What is solid right now. Scenery replaces this array when something breaks. */
  boxes: Box[];
  roads: Road[];
  foliage: Foliage[];
  zones: EnemyZone[];
  guards: Guard[];
  spawns: [Spawn, Spawn];
  vehicles: VehicleSpawn[];
  routes: Route[];
  /** Where the squad starts in wave mode. Empty means the team 1 start. */
  stands: Spawn[];
  entries: WaveEntry[];
  sites: Site[];
  crates: Crate[];
  lamps: Lamp[];
  /** The ground and buildings of a converted level, which take the place of the terrain. */
  level?: Level;
}

export interface WorldHit {
  t: number;
  kind: "ground" | BoxKind;
  /** The solid that was hit, unless it was the ground or part of a level. */
  box?: Box;
  /** Which way the surface faces, on levels. */
  normal?: Vec3;
}

export const STEP_HEIGHT = 0.4;

/**
 * Terrain height. Interpolates on the same triangles the client draws. Levels have floors above each other, and there
 * it is the highest one that someone with their feet at `near` could step on to.
 */
export function terrainHeight(map: GameMap, x: number, z: number, near?: number): number {
  if (map.level) return map.level.floorAt(x, z, near)?.y ?? map.level.bottom;
  const n = map.samples;
  const cell = map.size / (n - 1);
  const gx = clamp((x + map.size / 2) / cell, 0, n - 1.001);
  const gz = clamp((z + map.size / 2) / cell, 0, n - 1.001);
  const ix = Math.floor(gx);
  const iz = Math.floor(gz);
  const fx = gx - ix;
  const fz = gz - iz;
  const h = map.heights;
  const h10 = h[iz * n + ix + 1];
  const h01 = h[(iz + 1) * n + ix];
  if (fx + fz < 1) {
    const h00 = h[iz * n + ix];
    return h00 + (h10 - h00) * fx + (h01 - h00) * fz;
  }
  const h11 = h[(iz + 1) * n + ix + 1];
  return h11 + (h01 - h11) * (1 - fx) + (h10 - h11) * (1 - fz);
}

/** Soldiers can't go deeper than this. */
export const MAX_WADE = 1.2;

export const waterDepth = (map: GameMap, x: number, z: number): number =>
  map.water === null ? 0 : Math.max(0, map.water - terrainHeight(map, x, z));

/** Highest surface at or below `feetY` plus one step, so soldiers can stand on low props. */
export function standingHeight(map: GameMap, x: number, z: number, feetY: number): number {
  let top = terrainHeight(map, x, z, feetY);
  for (const b of solidsAround(map, x, z, 0)) {
    const boxTop = b.y + b.hy;
    if (
      boxTop > top &&
      boxTop <= feetY + STEP_HEIGHT &&
      Math.abs(x - b.x) <= b.hx &&
      Math.abs(z - b.z) <= b.hz
    ) {
      top = boxTop;
    }
  }
  return top;
}

export function rayBox(o: Vec3, d: Vec3, b: Box, max: number): number {
  // Written out per axis, because a match with 64 players calls this hundreds of thousands of times a second.
  let near = 0;
  let far = max;
  const x = b.x - o.x;
  if (Math.abs(d.x) < 1e-9) {
    if (Math.abs(x) > b.hx) return Infinity;
  } else {
    const p = (x - b.hx) / d.x;
    const q = (x + b.hx) / d.x;
    near = Math.max(near, Math.min(p, q));
    far = Math.min(far, Math.max(p, q));
    if (near > far) return Infinity;
  }
  const z = b.z - o.z;
  if (Math.abs(d.z) < 1e-9) {
    if (Math.abs(z) > b.hz) return Infinity;
  } else {
    const p = (z - b.hz) / d.z;
    const q = (z + b.hz) / d.z;
    near = Math.max(near, Math.min(p, q));
    far = Math.min(far, Math.max(p, q));
    if (near > far) return Infinity;
  }
  const y = b.y - o.y;
  if (Math.abs(d.y) < 1e-9) {
    if (Math.abs(y) > b.hy) return Infinity;
  } else {
    const p = (y - b.hy) / d.y;
    const q = (y + b.hy) / d.y;
    near = Math.max(near, Math.min(p, q));
    far = Math.min(far, Math.max(p, q));
    if (near > far) return Infinity;
  }
  return near;
}

function rayTerrain(map: GameMap, o: Vec3, d: Vec3, max: number): number {
  const step = 1;
  const above = (t: number) => o.y + d.y * t - terrainHeight(map, o.x + d.x * t, o.z + d.z * t);
  if (above(0) < 0) return 0;
  let prev = 0;
  for (let t = Math.min(step, max); ; t = Math.min(t + step, max)) {
    if (above(t) < 0) {
      let lo = prev;
      let hi = t;
      for (let i = 0; i < 8; i++) {
        const mid = (lo + hi) / 2;
        if (above(mid) < 0) hi = mid;
        else lo = mid;
      }
      return hi;
    }
    if (t >= max) return Infinity;
    prev = t;
  }
}

/** First terrain or prop surface along a ray, or null when the ray is clear up to `max`. Glass stops nothing. */
export function raycastWorld(map: GameMap, o: Vec3, d: Vec3, max: number): WorldHit | null {
  let best: WorldHit | null = null;
  let limit = max;
  solidsAlong(map, o, d, max, (b) => {
    const t = b.kind === "glass" ? Infinity : rayBox(o, d, b, limit);
    if (t < limit) {
      limit = t;
      best = { t, kind: b.kind, box: b };
    }
    return limit;
  });
  if (map.level) return map.level.hit(o, d, limit) ?? best;
  const ground = rayTerrain(map, o, d, limit);
  return ground < limit ? { t: ground, kind: "ground" } : best;
}

function between(from: Vec3, to: Vec3): { dir: Vec3; len: number } {
  const [dx, dy, dz] = [to.x - from.x, to.y - from.y, to.z - from.z];
  const len = Math.hypot(dx, dy, dz) || 1e-9;
  return { dir: { x: dx / len, y: dy / len, z: dz / len }, len };
}

/** Window panes that something flying from one point to another goes through. */
export function panesBetween(map: GameMap, from: Vec3, to: Vec3): Box[] {
  const { dir, len } = between(from, to);
  const panes = new Set<Box>();
  solidsAlong(map, from, dir, len, (b) => {
    if (b.kind === "glass" && rayBox(from, dir, b, len) < len) panes.add(b);
    return len;
  });
  return [...panes];
}

/** Whether the ground alone blocks the view between two points. Never on levels, where the ground can also be overhead. */
export function isBehindHill(map: GameMap, from: Vec3, to: Vec3): boolean {
  if (map.level) return false;
  const { dir, len } = between(from, to);
  return rayTerrain(map, from, dir, len) < len;
}

/** What blocked the last line of sight. The next one asked for often runs right beside it. */
const blocker: { boxes: readonly Box[] | null; box: Box | null } = { boxes: null, box: null };

export function hasLineOfSight(map: GameMap, from: Vec3, to: Vec3): boolean {
  const { dir, len } = between(from, to);
  if (len < 0.01) return true;
  if (blocker.box && blocker.boxes === map.boxes && rayBox(from, dir, blocker.box, len) < len) return false;
  // Any hit settles it, and boxes are the cheaper half to check.
  let clear = true;
  solidsAlong(map, from, dir, len, (b) => {
    clear = b.kind === "glass" || rayBox(from, dir, b, len) >= len;
    if (clear) return len;
    [blocker.boxes, blocker.box] = [map.boxes, b];
    return 0;
  });
  return clear && (map.level ? map.level.isClear(from, dir, len) : rayTerrain(map, from, dir, len) >= len);
}
