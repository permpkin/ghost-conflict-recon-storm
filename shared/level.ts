import type { Box, BoxKind, Foliage, GameMap, Guard, Route, Spawn, WaveEntry } from "./map";
import { climateOf, nightSight } from "./conditions";
import { BURIED, cratesOf, itemBoxes, plantsOf } from "./items";
import { lampsOf } from "./lamps";
import { daylight } from "./sun";
import type { LevelEdit } from "./map-file";
import type { Vec3 } from "./math";
import type { LevelRef } from "./protocol";
import { type Surface, SURFACES } from "./surface";
import { LevelNav } from "./level-nav";
import { cut, type Mesh, Triangles } from "./triangles";
import { USUAL_WIND } from "./wind";

/**
 * A level made of triangles instead of a height for every place, so floors can lie above each other: tunnels, caves,
 * bridges and buildings with stairs. These come from the original Ghost Recon, converted at home with
 * `npm run convert`, or from the 3D level editor, and are never part of the game itself.
 */

/** What a triangle is for. One can be several things. */
export const Part = {
  /** Can be stood on. */
  Floor: 1,
  /** Stops people. */
  Wall: 2,
  /** Stops bullets and sight. */
  Shot: 4,
} as const;

/** Numbers for hard surfaces, after those of the ground that can be painted. */
export const Hard = { Metal: 100, Wood: 101 } as const;

/** Something to take cover behind: a thin upright wall, turned by `yaw`. */
export type CoverRow = [x: number, z: number, yaw: number, half: number, low: number, high: number];

/** Where people, weapons and plants of a look of their own come from. */
export type Theme = "desert" | "island";

/** The part of a level file that isn't long lists of numbers. */
export interface LevelInfo {
  name: string;
  theme?: Theme;
  hour: number;
  /** How far AI sees here compared with a clear day. */
  sight: number;
  /** Side of the square that people can be in, in metres. */
  size: number;
  /** Colour of the fog, and where it starts and hides everything. */
  fog: { color: number; near: number; far: number };
  spawns: [Spawn, Spawn];
  guards: Guard[];
  routes: Route[];
  entries: WaveEntry[];
  foliage: Foliage[];
  boxes: Box[];
  covers: CoverRow[];
  points: number;
  triangles: number;
  /** Walkable places: squares a side, their size in metres, and how many places there are. */
  walk: { n: number; cell: number; places: number };
}

/** Where people can walk, as places above each other in squares. */
export interface Walk {
  n: number;
  cell: number;
  /** How many places each square has. */
  counts: Uint8Array;
  /** Height of every place in centimetres, square by square and lowest first. */
  heights: Int16Array;
}

export interface LevelHit {
  t: number;
  kind: "ground" | BoxKind;
  normal: Vec3;
}

/** Side of the squares that levels are drawn in, which is also that of the zones of other maps. */
export const ZONE = 60;

/** Highest step that people take on a level. A little more than the ways through it need. */
export const LEVEL_STEP = 0.52;
/** Floors that end this close to a spot still hold whoever stands there. */
const LEDGE = 0.15;

export class Level {
  readonly mesh: Mesh;
  readonly floors: Triangles;
  readonly walls: Triangles;
  readonly shots: Triangles;
  /** Height of the lowest floor. */
  readonly bottom: number;
  /** Tells versions of a level from the 3D editor apart. Converted ones have none. */
  stamp = 0;
  /** Finds ways through it. */
  private readonly nav: LevelNav;

  constructor(
    /** Names the level's files. */
    readonly id: string,
    readonly info: LevelInfo,
    points: Float32Array,
    corners: Uint32Array,
    /** Flags from `Part` for each triangle. */
    readonly parts: Uint8Array,
    /** Number of each triangle's surface, as in painted ground. 0 is none in particular. */
    readonly surfaces: Uint8Array,
    readonly walk: Walk,
  ) {
    this.mesh = { points, corners };
    this.nav = new LevelNav(walk);
    const chosen = (flag: number) => Array.from(parts.keys()).filter((t) => parts[t] & flag);
    this.floors = new Triangles(this.mesh, chosen(Part.Floor));
    this.walls = new Triangles(this.mesh, chosen(Part.Wall));
    this.shots = new Triangles(this.mesh, chosen(Part.Shot));
    let bottom = Infinity;
    for (const t of chosen(Part.Floor)) for (let k = 0; k < 3; k++) bottom = Math.min(bottom, points[corners[t * 3 + k] * 3 + 1]);
    this.bottom = Number.isFinite(bottom) ? bottom : 0;
  }

  /** The highest floor no more than a step above `near`, or else the lowest one above it. Null where there is none. */
  floorAt(x: number, z: number, near = Infinity): { y: number; triangle: number } | null {
    const here = this.floorUnder(x, z, near);
    if (here && (near === Infinity || Math.abs(here.y - near) < 0.6)) return here;
    // Standing on the very edge, or over a crack between two floors.
    let best = here;
    for (const [dx, dz] of [[LEDGE, 0], [-LEDGE, 0], [0, LEDGE], [0, -LEDGE]]) {
      const f = this.floorUnder(x + dx, z + dz, near);
      if (f && f.y <= near + LEVEL_STEP && (!best || best.y > near + LEVEL_STEP || f.y > best.y)) best = f;
    }
    return best;
  }

  private floorUnder(x: number, z: number, near: number): { y: number; triangle: number } | null {
    let [under, above] = [-Infinity, Infinity];
    let [lower, upper] = [-1, -1];
    this.floors.over(x, z, (y, t) => {
      if (y <= near + LEVEL_STEP) {
        if (y > under) [under, lower] = [y, t];
      } else if (y < above) [above, upper] = [y, t];
    });
    if (lower >= 0) return { y: under, triangle: lower };
    return upper >= 0 ? { y: above, triangle: upper } : null;
  }

  /** Height of the place to walk within `reach` of a spot, on the floor nearest to `near`. Null where nobody can get to. */
  placeAt(x: number, z: number, near?: number, reach = 0): number | null {
    const at = this.nav.nearestOpen({ x, y: near, z }, reach);
    return at && (near === undefined || Math.abs(at.y - near) < 1.5) ? at.y : null;
  }

  surfaceAt(x: number, z: number, near?: number): Surface | null {
    const floor = this.floorAt(x, z, near);
    const id = floor ? this.surfaces[floor.triangle] : 0;
    return id === 0 ? null : (SURFACES[id - 1] ?? null);
  }

  /** What a bullet or a look runs into. */
  hit(o: Vec3, d: Vec3, max: number): LevelHit | null {
    const found = this.shots.ray(o, d, max);
    if (!found) return null;
    const { t, triangle } = found;
    const n = this.normal(triangle);
    // Seen from behind, it faces the other way.
    const side = n.x * d.x + n.y * d.y + n.z * d.z > 0 ? -1 : 1;
    const made = this.surfaces[triangle];
    const kind = made === Hard.Metal ? "metal" : made === Hard.Wood ? "crate" : this.parts[triangle] & Part.Floor ? "ground" : "wall";
    return { t, kind, normal: { x: n.x * side, y: n.y * side, z: n.z * side } };
  }

  isClear(o: Vec3, d: Vec3, max: number): boolean {
    return this.shots.ray(o, d, max) === null;
  }

  normal(t: number): Vec3 {
    const { points: p, corners } = this.mesh;
    const [a, b, c] = [corners[t * 3] * 3, corners[t * 3 + 1] * 3, corners[t * 3 + 2] * 3];
    const [ux, uy, uz] = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]];
    const [vx, vy, vz] = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
    const [x, y, z] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const length = Math.hypot(x, y, z) || 1;
    return { x: x / length, y: y / length, z: z / length };
  }

  /** Move an upright cylinder out of the walls it touches between two heights. Returns how far it is still inside one. */
  pushOut(at: { x: number; z: number }, radius: number, low: number, high: number): number {
    let worst = 0;
    // Pushed out of one wall, they may end up in the next.
    for (let round = 0; round < 4; round++) {
      worst = 0;
      const region = { minX: at.x - radius, maxX: at.x + radius, minZ: at.z - radius, maxZ: at.z + radius, minY: low, maxY: high };
      const near: number[] = [];
      this.walls.within(region, (t) => near.push(t));
      for (const t of near) {
        const away = wayOut(this.walls.slice(t, low, high), at.x, at.z, radius);
        if (!away) continue;
        at.x += away[0];
        at.z += away[1];
        worst = Math.max(worst, Math.hypot(...away));
      }
      if (worst < 0.001) return 0;
    }
    return worst;
  }

  /** Whether there is less than `radius` of room around a spot between two heights. */
  isBlocked({ x, z }: { x: number; z: number }, radius: number, low: number, high: number): boolean {
    const region = { minX: x - radius, maxX: x + radius, minZ: z - radius, maxZ: z + radius, minY: low, maxY: high };
    let blocked = false;
    this.walls.within(region, (t) => {
      blocked ||= wayOut(this.walls.slice(t, low, high), x, z, radius) !== null;
    });
    return blocked;
  }

  /**
   * The walls in a lane that leads from `at` in direction (`nx`, `nz`), between two heights. Each comes with how far
   * along it starts and ends, and how low and high it reaches.
   */
  lane(at: Vec3, nx: number, nz: number, reach: number, half: number, low: number, high: number): { from: number; to: number; low: number; high: number }[] {
    const [ends, sides] = [[0, nx * reach], [0, nz * reach]].map((v) => [Math.min(...v) - half, Math.max(...v) + half]);
    const region = { minX: at.x + ends[0], maxX: at.x + ends[1], minZ: at.z + sides[0], maxZ: at.z + sides[1], minY: low, maxY: high };
    const out: { from: number; to: number; low: number; high: number }[] = [];
    this.walls.within(region, (t) => {
      const slice = this.walls.slice(t, low, high);
      // Turned so that x runs along the lane and z across it.
      for (let i = 0; i < slice.length; i += 3) {
        const [dx, dz] = [slice[i] - at.x, slice[i + 2] - at.z];
        slice[i] = dx * nx + dz * nz;
        slice[i + 2] = dz * nx - dx * nz;
      }
      const p = cut(cut(cut(cut(slice, 2, -half, 1), 2, half, -1), 0, 0, 1), 0, reach, -1);
      if (p.length === 0) return;
      const found = { from: Infinity, to: -Infinity, low: Infinity, high: -Infinity };
      for (let i = 0; i < p.length; i += 3) {
        found.from = Math.min(found.from, p[i]);
        found.to = Math.max(found.to, p[i]);
        found.low = Math.min(found.low, p[i + 1]);
        found.high = Math.max(found.high, p[i + 1]);
      }
      out.push(found);
    });
    return out;
  }
}

/** The shortest way for a circle to get clear of a flat convex shape, seen from above, or null when it is clear already. */
function wayOut(p: readonly number[], x: number, z: number, radius: number): [number, number] | null {
  const n = p.length;
  if (n === 0) return null;
  let best = Infinity;
  let [bx, bz] = [0, 0];
  let [left, right] = [false, false];
  for (let i = 0; i < n; i += 3) {
    const j = (i + 3) % n;
    const [ax, az] = [p[i], p[i + 2]];
    const [ex, ez] = [p[j] - ax, p[j + 2] - az];
    const length = ex * ex + ez * ez;
    const t = length > 1e-12 ? Math.min(1, Math.max(0, ((x - ax) * ex + (z - az) * ez) / length)) : 0;
    const [dx, dz] = [x - (ax + ex * t), z - (az + ez * t)];
    const d = dx * dx + dz * dz;
    if (d < best) [best, bx, bz] = [d, dx, dz];
    const side = ex * (z - az) - ez * (x - ax);
    if (side > 1e-6) left = true;
    else if (side < -1e-6) right = true;
  }
  const d = Math.sqrt(best);
  // On the same side of every edge means inside.
  const inside = left !== right && n > 6;
  if (!inside && d >= radius) return null;
  if (d < 1e-6) return null;
  const by = inside ? -(radius + d) / d : (radius - d) / d;
  return [bx * by, bz * by];
}

// -- Files ---------------------------------------------------------------------

/** "GRLV" */
const MAGIC = 0x564c5247;
const VERSION = 1;
const MAX_TRIANGLES = 1_000_000;
const pad = (size: number) => Math.ceil(size / 4) * 4;

/** Whether this names a level from the 3D level editor, rather than a converted one. */
export const isMadeId = (id: string): boolean => /^my-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id);
/** Names of levels, which are also the ids of their maps. */
export const isLevelId = (id: string): boolean => /^gr-[a-z0-9-]{1,40}$/.test(id) || isMadeId(id);

export function packLevel(level: Pick<Level, "info" | "mesh" | "parts" | "surfaces" | "walk">): Uint8Array {
  const { info, mesh, parts, surfaces, walk } = level;
  const text = new TextEncoder().encode(JSON.stringify(info));
  const lists = [mesh.points, mesh.corners, parts, surfaces, walk.counts, walk.heights];
  const out = new Uint8Array(12 + pad(text.length) + lists.reduce((sum, l) => sum + pad(l.byteLength), 0));
  new Uint32Array(out.buffer, 0, 3).set([MAGIC, VERSION, text.length]);
  out.set(text, 12);
  let at = 12 + pad(text.length);
  for (const l of lists) {
    out.set(new Uint8Array(l.buffer, l.byteOffset, l.byteLength), at);
    at += pad(l.byteLength);
  }
  return out;
}

/** Read a level file. Throws when it isn't one. */
export function parseLevel(id: string, bytes: ArrayBuffer): Level {
  if (bytes.byteLength < 12) throw new Error("Not a level");
  const [magic, version, textSize] = new Uint32Array(bytes, 0, 3);
  if (magic !== MAGIC) throw new Error("Not a level");
  if (version !== VERSION) throw new Error("This level was converted for another version of the game. Run npm run convert again");
  let at = 12;
  const take = <T>(List: new (b: ArrayBuffer, from: number, count: number) => T, count: number, size: number): T => {
    if (!Number.isInteger(count) || count < 0 || at + count * size > bytes.byteLength) throw new Error("The level ends too early");
    const from = at;
    at += pad(count * size);
    return new List(bytes, from, count);
  };
  const info = JSON.parse(new TextDecoder().decode(take(Uint8Array, textSize, 1))) as LevelInfo;
  if (!(info.triangles <= MAX_TRIANGLES)) throw new Error("The level is too large");
  const points = take(Float32Array, info.points * 3, 4);
  const corners = take(Uint32Array, info.triangles * 3, 4);
  const parts = take(Uint8Array, info.triangles, 1);
  const surfaces = take(Uint8Array, info.triangles, 1);
  const { n, cell, places } = info.walk;
  const walk = { n, cell, counts: take(Uint8Array, n * n, 1), heights: take(Int16Array, places, 2) };
  if (corners.some((c) => c >= info.points)) throw new Error("A triangle has no corner");
  if (walk.counts.reduce((sum, c) => sum + c, 0) !== places) throw new Error("The places to walk don't add up");
  return new Level(id, info, points, corners, parts, surfaces, walk);
}

/** The world that the game plays a level in, with its own contents or those of an edited version. */
export function levelMap(level: Level, edit?: LevelEdit, { hour = level.info.hour, weather }: Partial<Pick<LevelRef, "hour" | "weather">> = {}): GameMap {
  const { info } = level;
  const { items, guards, spawns, vehicles, routes, stands, entries, sites } = edit ? settled(level, edit) : { ...info, items: [], vehicles: [], stands: [], sites: [] };
  return {
    name: edit?.name ?? info.name,
    biome: "forest",
    hour,
    weather,
    water: null,
    // Already as dark as the level was made.
    sight: (info.sight * nightSight(daylight(hour)) * climateOf({ weather }).sight) / nightSight(daylight(info.hour)),
    wind: edit?.wind ?? USUAL_WIND,
    size: info.size,
    // The ground is in the level. This one is never seen or stood on.
    samples: 2,
    heights: new Float32Array(4).fill(level.bottom),
    ground: null,
    boxes: [...info.boxes, ...items.flatMap((o) => itemBoxes(o, (x, z) => sameFloor(level, x, z, o.y!)))],
    roads: [],
    foliage: [...info.foliage, ...plantsOf(items)],
    zones: [],
    guards,
    spawns,
    vehicles,
    routes,
    stands,
    entries,
    sites,
    crates: cratesOf(items),
    lamps: lampsOf(items, ({ x, y, z }) => sameFloor(level, x, z, y!) - BURIED),
    level,
  };
}

/** The same edit with everything on a floor. The level may have changed since it was made. */
export function settled(level: Level, edit: LevelEdit): LevelEdit {
  const settle = <T extends { x: number; y?: number; z: number }>(o: T): T => ({ ...o, y: level.floorAt(o.x, o.z, o.y)?.y ?? o.y ?? level.bottom });
  return {
    ...edit,
    items: edit.items.map(settle),
    guards: edit.guards.map(settle),
    spawns: edit.spawns.map(settle) as [Spawn, Spawn],
    vehicles: edit.vehicles.map(settle),
    routes: edit.routes.map((r) => ({ ...r, points: r.points.map(settle) })),
    stands: edit.stands.map(settle),
    entries: edit.entries.map(settle),
    sites: edit.sites.map(settle),
  };
}

/** Height of the floor there, unless it is another storey or a drop. */
function sameFloor(level: Level, x: number, z: number, y: number): number {
  const floor = level.floorAt(x, z, y);
  return floor && Math.abs(floor.y - y) < 1.5 ? floor.y : y;
}
