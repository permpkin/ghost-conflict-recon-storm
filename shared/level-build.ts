import { Level, type LevelInfo } from "./level";
import { findCovers } from "./level-covers";
import { type LevelSource, partOf, triangulate } from "./level-source";
import { CELL, packWalk, Reach } from "./level-walk";
import type { Guard, WaveEntry } from "./map";

/** Turns the polygons of the 3D level editor into a level: what stops people, where they can walk, and what covers them. */

export type Spot = { x: number; y: number; z: number };
export const round = (v: number) => Math.round(v * 100) / 100;
export const tidy = ({ x, y, z }: Spot): Spot => ({ x: round(x), y: round(y), z: round(z) });
export const flat = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(a.x - b.x, a.z - b.z);

/** Enemies on levels that came without any. */
const [GUARDS, KEEP_AWAY, APART] = [20, 45, 18];
/** Room between the last place to walk and the edge of the map. */
const MARGIN = 10;
const MAX_SIZE = 1200;
const MAX_TRIANGLES = 1_000_000;
/** Squares to walk in that a start needs around it: about 6 by 6 metres. */
const LEAST_ROOM = 150;

/** Spread enemies over a level that came without any. The same ones every time. */
export function scatter(spots: readonly Spot[], start: Spot, keepAway = KEEP_AWAY, apart = APART): Guard[] {
  const out: Guard[] = [];
  // Steps through the list in an order that looks random.
  const step = 7919;
  for (let i = 0; i < spots.length && out.length < GUARDS; i++) {
    const p = spots[(i * step) % spots.length];
    if (flat(p, start) < keepAway || out.some((o) => flat(o, p) < apart)) continue;
    out.push({ ...tidy(p), yaw: Math.atan2(p.x - start.x, p.z - start.z) });
  }
  return out;
}

/** Up to twelve places around the start where waves of enemies arrive. */
export function wavesFrom(spots: readonly Spot[], start: Spot): WaveEntry[] {
  const best = new Map<number, Spot>();
  for (const p of spots) {
    const d = flat(p, start);
    if (d < 60 || d > 130) continue;
    const way = Math.floor(((Math.atan2(p.x - start.x, p.z - start.z) + Math.PI) / (Math.PI * 2)) * 12);
    const known = best.get(way);
    if (!known || flat(known, start) < d) best.set(way, p);
  }
  return [...best.values()].map((p) => ({ ...tidy(p), by: "foot" }));
}

export interface Built {
  /** Null when there are problems. */
  level: Level | null;
  /** What has to be put right first. */
  problems: string[];
  /** What changed by itself. */
  notes: string[];
}

/**
 * Build the level that is played. `info` has everything besides its shape. Where the floor moved since `before`, what
 * stood on it moves along.
 */
export function buildLevel(source: LevelSource, info: LevelInfo, before: Level | null): Built {
  const soup = trianglesOf(source);
  const problems: string[] = [];
  const failed = (...more: string[]): Built => ({ level: null, problems: [...problems, ...more], notes: [] });
  if (soup.parts.length === 0) return failed("There is nothing to stand on yet. Add some ground");
  if (soup.parts.length > MAX_TRIANGLES) return failed("The level has too many polygons");
  const nowhere = { n: 0, cell: CELL, counts: new Uint8Array(), heights: new Int16Array() };
  const make = (more: LevelInfo, walk: Level["walk"]) =>
    new Level("", { ...more, points: soup.points.length / 3, triangles: soup.parts.length, walk: { n: walk.n, cell: walk.cell, places: walk.heights.length } }, soup.points, soup.corners, soup.parts, soup.surfaces, walk);
  const bare = make(info, nowhere);

  /** How far the floor under a spot rose or sank. */
  const moved = (x: number, z: number, y: number): number => {
    const [was, is] = [before?.floorAt(x, z, y), bare.floorAt(x, z, y)];
    // Things may stand a little above or below their floor. Things in the air have none to follow.
    return is && was && Math.abs(was.y - y) < 3 ? is.y - was.y : 0;
  };
  const boxes = info.boxes.map((b) => ({ ...b, y: round(b.y + moved(b.x, b.z, b.y - b.hy)) }));
  const foliage = info.foliage.map((f) => (f.y === undefined ? f : { ...f, y: round(f.y + moved(f.x, f.z, f.y)) }));

  const [first, second] = info.spawns;
  const start = bare.floorAt(first.x, first.z, first.y);
  if (!start) return failed("Team 1 starts where there is no floor");
  let places: Spot[];
  try {
    ({ places } = new Reach(bare, boxes, [{ x: first.x, y: start.y, z: first.z }]));
  } catch (error) {
    return failed(error instanceof Error ? error.message : "The level is too large to walk");
  }
  if (places.length < LEAST_ROOM) return failed("Team 1 has no room to walk around its start");
  const reach = places.reduce((most, p) => Math.max(most, Math.abs(p.x), Math.abs(p.z)), 0);
  const size = Math.max(Math.ceil(reach + MARGIN) * 2, before?.info.size ?? 0);
  if (size > MAX_SIZE) return failed(`The level is too wide. Keep everything people can walk to within ${MAX_SIZE / 2 - MARGIN} m of the middle`);
  const walk = packWalk(places, size);
  const draft = make({ ...info, size }, walk);

  const settle = <T extends { x: number; z: number; y?: number }>(p: T, within = 1): T | null => {
    const y = draft.placeAt(p.x, p.z, bare.floorAt(p.x, p.z, p.y)?.y, within);
    return y === null ? null : { ...p, y: round(y) };
  };
  const spawns = [settle(first), settle(second)];
  if (!spawns[0]) problems.push("Team 1 starts too close to a wall");
  if (!spawns[1]) problems.push("Team 2 starts where nobody can walk to from the start of team 1");
  if (!spawns[0] || !spawns[1]) return failed();
  const from = spawns[0] as Spot;

  const notes: string[] = [];
  let { guards, entries, routes } = info;
  if (source.scatter) {
    // Smaller levels have them closer.
    const farthest = places.reduce((most, p) => Math.max(most, flat(p, from)), 0);
    guards = scatter(places, from, Math.min(KEEP_AWAY, farthest * 0.5), Math.min(APART, farthest / 5));
    entries = wavesFrom(places, from);
    routes = [];
    if (guards.length === 0) return failed("There is no room for enemies away from the start of team 1");
  } else {
    // Routes without enough points left go, and everyone on a later one has a new number for it.
    const numbers = new Map<number, number>();
    routes = info.routes.flatMap((r, i) => {
      const points = r.points.map((p) => settle(p, 3)).filter((p) => p !== null);
      if (points.length < 2) return [];
      numbers.set(i, numbers.size);
      return [{ ...r, points }];
    });
    guards = info.guards.flatMap((g): Guard[] => {
      const floor = bare.floorAt(g.x, g.z, g.y);
      if (!floor) return [];
      const { route, ...rest } = g;
      const next = route === undefined ? undefined : numbers.get(route);
      // Some of the original's stand on roofs that nobody can get to, so they only need a floor.
      return [{ ...rest, y: settle(g)?.y ?? round(floor.y), ...(next === undefined ? {} : { route: next }) }];
    });
    entries = info.entries.map((e) => settle(e, 3)).filter((e) => e !== null);
    const lost = info.guards.length - guards.length;
    if (lost > 0) notes.push(`${lost} ${lost === 1 ? "enemy" : "enemies"} had no floor left and ${lost === 1 ? "is" : "are"} gone`);
    if (guards.length === 0) return failed("No enemy has a floor to stand on");
  }
  const done = { ...info, size, boxes, foliage, spawns: spawns as LevelInfo["spawns"], guards, entries, routes };
  return { level: make({ ...done, covers: findCovers(draft) }, walk), problems: [], notes };
}

/** Everything that stops people or bullets, cut into triangles. */
function trianglesOf({ points, faces }: LevelSource): { points: Float32Array; corners: Uint32Array; parts: Uint8Array; surfaces: Uint8Array } {
  const numbers = new Map<number, number>();
  const [used, corners, parts, surfaces]: number[][] = [[], [], [], []];
  const number = (p: number) => {
    let n = numbers.get(p);
    if (n === undefined) {
      numbers.set(p, (n = used.length / 3));
      used.push(points[p * 3], points[p * 3 + 1], points[p * 3 + 2]);
    }
    return n;
  };
  for (const f of faces) {
    const part = partOf(points, f);
    if (part === 0) continue;
    const cut = triangulate(points, f.corners);
    for (let i = 0; i < cut.length; i += 3) {
      corners.push(number(f.corners[cut[i]]), number(f.corners[cut[i + 1]]), number(f.corners[cut[i + 2]]));
      parts.push(part);
      surfaces.push(f.surface);
    }
  }
  return { points: Float32Array.from(used), corners: Uint32Array.from(corners), parts: Uint8Array.from(parts), surfaces: Uint8Array.from(surfaces) };
}
