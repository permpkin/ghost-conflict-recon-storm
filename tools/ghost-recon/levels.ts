import { type LevelInfo, Level, Part, Hard, type Theme } from "../../shared/level.ts";
import type { Box, Foliage, Guard, Route, Spawn, WaveEntry } from "../../shared/map.ts";
import { surfaceId } from "../../shared/surface.ts";
import { findCovers } from "./covers.ts";
import { Flag, type GameLevel, type MapShape, type Placed, type Solid } from "./map.ts";
import type { Mission, Surroundings, Zone } from "./mission.ts";
import { CELL, packWalk, Reach } from "./walk.ts";

/** From Z up to Y up, and from the level's own middle to the middle of where people can go. */
export interface Placement {
  x: number;
  z: number;
}

export type Spot = { x: number; y: number; z: number };
export const upright = ([x, y, z]: readonly number[], { x: ox, z: oz }: Placement = { x: 0, z: 0 }): Spot => ({ x: x - ox, y: z, z: -y - oz });
/** Where a point of a shape ends up once the shape is put in its place. */
export const placed = (m: readonly number[], [x, y, z]: readonly number[]): number[] =>
  [0, 1, 2].map((i) => x * m[i] + y * m[3 + i] + z * m[6 + i] + m[9 + i]);
/** The original turns people against the clock from the east. */
const turn = (facing: number) => facing - Math.PI / 2;

const SURFACE: Record<number, number> = {
  1: Hard.Wood, 2: Hard.Wood, 3: Hard.Metal, 5: surfaceId("sand"), 6: surfaceId("dirt"), 20: surfaceId("mud"),
};
/** What stops people and bullets reaches this far past where anyone can go. Whatever lies further off is only seen. */
const PAST = 40;
/** Room between the last place to walk and the edge of the map. */
const MARGIN = 10;
/** Enemies on levels that came without any. */
const [GUARDS, KEEP_AWAY, APART] = [20, 45, 18];
/** People further above a floor than this stay out. */
const DROP = 15;
/** Water deeper than this is no place to stand and wait. */
const WADE = 1.2;
const MAX_ROUTE = 16;

export const isWatery = (texture: string) => /water/i.test(texture) && !/tower|rocks/i.test(texture);

/** Water stops bullets, but people wade through it. Some indoor floors aren't marked as such, which would close the way through. */
function named(solid: Solid, texture: string, points: number[][]): Solid[] {
  if (solid.flags & (Flag.Floor | Flag.Passable)) return [solid];
  if (isWatery(texture)) return [{ ...solid, flags: solid.flags | Flag.Passable }];
  if (!/floor/i.test(texture)) return [solid];
  const [level, steep]: [number[], number[]] = [[], []];
  for (let i = 0; i < solid.corners.length; i += 3) {
    const three = solid.corners.slice(i, i + 3);
    const heights = three.map((k) => points[k][2]);
    (Math.max(...heights) - Math.min(...heights) < 0.05 ? level : steep).push(...three);
  }
  return [{ ...solid, corners: steep }, { ...solid, corners: level, flags: solid.flags | Flag.Floor }];
}

/** Collects the triangles that stop people or bullets. */
class Soup {
  readonly points: number[] = [];
  readonly corners: number[] = [];
  readonly parts: number[] = [];
  readonly surfaces: number[] = [];

  add(shape: MapShape, matrix?: readonly number[]): void {
    this.lay(shape.points, shape.seen.flatMap((s, i) => named(s, shape.parts[i].texture ?? "", shape.points)), matrix);
    this.lay(shape.solidPoints, shape.solids, matrix);
  }

  /** Only the water of a shape, as a floor. */
  addWater(shape: MapShape, matrix?: readonly number[]): void {
    this.lay(shape.points, shape.seen.filter((_, i) => isWatery(shape.parts[i].texture ?? "")).map((s) => ({ ...s, flags: Flag.Floor })), matrix);
  }

  private lay(points: number[][], solids: Solid[], matrix?: readonly number[]): void {
    const numbers = new Map<number, number>();
    const number = (i: number) => {
      let n = numbers.get(i);
      if (n === undefined) {
        const { x, y, z } = upright(matrix ? placed(matrix, points[i]) : points[i]);
        numbers.set(i, (n = this.points.push(x, y, z) / 3 - 1));
      }
      return n;
    };
    for (const { flags, surface, corners } of solids) {
      const floor = flags & Flag.Floor && !(flags & Flag.Passable);
      const part = (floor ? Part.Floor : flags & Flag.Passable ? 0 : Part.Wall) | (flags & Flag.BulletsPass ? 0 : Part.Shot);
      if (part === 0) continue;
      for (let i = 0; i < corners.length; i += 3) {
        this.corners.push(number(corners[i]), number(corners[i + 1]), number(corners[i + 2]));
        this.parts.push(part);
        this.surfaces.push(SURFACE[surface] ?? 0);
      }
    }
  }

  /** The triangles inside a square, moved so that its middle is the origin. */
  within({ x, z }: Placement, half: number): Soup {
    const out = new Soup();
    const numbers = new Map<number, number>();
    for (let t = 0; t < this.parts.length; t++) {
      const three = this.corners.slice(t * 3, t * 3 + 3);
      const [xs, zs] = [three.map((i) => this.points[i * 3] - x), three.map((i) => this.points[i * 3 + 2] - z)];
      if (Math.min(...xs) > half || Math.max(...xs) < -half || Math.min(...zs) > half || Math.max(...zs) < -half) continue;
      three.forEach((i, k) => {
        if (!numbers.has(i)) numbers.set(i, out.points.push(xs[k], this.points[i * 3 + 1], zs[k]) / 3 - 1);
        out.corners.push(numbers.get(i)!);
      });
      out.parts.push(this.parts[t]);
      out.surfaces.push(this.surfaces[t]);
    }
    return out;
  }

  level(info: LevelInfo, walk: Level["walk"]): Level {
    const size = { points: this.points.length / 3, triangles: this.parts.length, walk: { n: walk.n, cell: walk.cell, places: walk.heights.length } };
    return new Level("", { ...info, ...size }, Float32Array.from(this.points), Uint32Array.from(this.corners), Uint8Array.from(this.parts), Uint8Array.from(this.surfaces), walk);
  }
}

/** A trunk to walk around and fell, or a bush to hide in. */
interface Plant {
  shape: string;
  at: Spot;
  scale: number;
  turn: number;
  /** Half the width of the trunk and its height, or null for plants that stop nobody. */
  trunk: { half: number; height: number } | null;
  /** Half the width and the height of all of it. */
  half: number;
  height: number;
}

function readPlant({ shape: name, matrix: m }: Placed, props: GameLevel["props"]): Plant | null {
  const shape = props.get(name);
  if (!shape || shape.points.length === 0) return null;
  const scale = Math.hypot(m[6], m[7], m[8]);
  const top = Math.max(...shape.points.map((p) => p[2]));
  const widths = shape.points.map((p) => Math.hypot(p[0], p[1])).sort((a, b) => a - b);
  const bark = shape.solids.filter((s) => !(s.flags & Flag.Passable)).flatMap((s) => s.corners.map((i) => shape.solidPoints[i]));
  const trunk = bark.length === 0 ? null : {
    half: Math.min(0.6, Math.max(0.08, (Math.max(...bark.map((p) => Math.hypot(p[0], p[1]))) * scale) / Math.SQRT2)),
    height: Math.min(Math.max(...bark.map((p) => p[2])), top) * scale,
  };
  return {
    shape: name, at: upright(m.slice(9)), scale, turn: Math.atan2(m[1], m[0]), trunk: trunk && trunk.height > 1 ? trunk : null,
    half: widths[Math.floor(widths.length * 0.9)] * scale, height: top * scale,
  };
}

/** Levels under bright fog are lit as by day, however early it is. */
const hourOf = ({ hour }: Mission, { fog: { color } }: Surroundings) => {
  const bright = ((color >> 16) + ((color >> 8) & 255) + (color & 255)) / 3 > 110;
  return bright ? Math.min(16, Math.max(8, hour)) : hour;
};

/** Bushes shorter than this hide nobody, and wider ones than the other are trees whose trunk was left out. */
const [HIDES, WIDEST] = [0.6, 3];

export interface Converted {
  level: Level;
  /** Where the level's own middle went. */
  shift: Placement;
  /** Shapes of trees that can be felled, by the number in `Box.tree`. */
  trees: string[];
  /** Plants that never change, to draw as part of the level. */
  bushes: Placed[];
}

export function convertLevel(source: GameLevel, mission: Mission, around: Surroundings, theme?: Theme): Converted {
  const [soup, water] = [new Soup(), new Soup()];
  const lay = (shape: MapShape, matrix?: readonly number[]) => {
    soup.add(shape, matrix);
    water.addWater(shape, matrix);
  };
  for (const room of source.rooms) lay(room);
  for (const { shape, matrix } of source.things) {
    const prop = source.props.get(shape);
    if (prop) lay(prop, matrix);
  }
  const plants = source.plants.map((p) => ({ source: p, plant: readPlant(p, source.props) })).filter((p) => p.plant !== null) as { source: Placed; plant: Plant }[];

  const nowhere = { n: 0, cell: CELL, counts: new Uint8Array(), heights: new Int16Array() };
  const info: LevelInfo = {
    name: mission.name, theme, hour: hourOf(mission, around), sight: 1, size: 0, fog: around.fog, spawns: [{ x: 0, z: 0, yaw: 0 }, { x: 0, z: 0, yaw: 0 }],
    guards: [], routes: [], entries: [], foliage: [], boxes: [], covers: [], points: 0, triangles: 0, walk: { n: 0, cell: CELL, places: 0 },
  };
  const trees: string[] = [];
  const trunks = plants.flatMap(({ plant: { trunk, at, shape, scale, turn } }): Box[] => {
    if (!trunk) return [];
    if (!trees.includes(shape)) trees.push(shape);
    const { half, height } = trunk;
    return [{ x: at.x, y: at.y + height / 2, z: at.z, hx: half, hy: height / 2, hz: half, kind: "trunk", look: "pine", tree: { model: trees.indexOf(shape), scale, turn } }];
  });

  // First find out how far people can go from where the squad starts.
  const all = soup.level(info, nowhere);
  const starts = mission.starts.map((zone) => ({ zone, spots: spotsIn(all, zone) }));
  const first = starts.findIndex((s) => s.spots.length > 0);
  if (first < 0) throw new Error("The squad has nowhere to start");
  const { places } = new Reach(all, trunks, starts[first].spots);
  if (places.length < 400) throw new Error("There is no room to walk where the squad starts");
  const range = (pick: (p: Spot) => number) => places.reduce(([low, high], p) => [Math.min(low, pick(p)), Math.max(high, pick(p))], [Infinity, -Infinity]);
  const [[x0, x1], [z0, z1]] = [range((p) => p.x), range((p) => p.z)];
  // Whole squares, so that places stay in the middle of theirs.
  const shift = { x: Math.round((x0 + x1) / 2), z: Math.round((z0 + z1) / 2) };
  const size = Math.ceil((Math.max(x1 - x0, z1 - z0) + MARGIN * 2) / 2) * 2 + 2;
  const moved = <T extends { x: number; z: number }>(p: T): T => ({ ...p, x: p.x - shift.x, z: p.z - shift.z });
  const isNear = (p: { x: number; z: number }) => Math.abs(p.x) < size / 2 && Math.abs(p.z) < size / 2;

  const walk = packWalk(places.map(moved), size);
  const near = soup.within(shift, size / 2 + PAST);
  const draft = near.level({ ...info, size }, walk);
  const onFloor = (p: Spot): Spot => ({ ...p, y: draft.placeAt(p.x, p.z, p.y, 1) ?? p.y });
  /** Some missions leave people hanging in the air, and the original lets them drop. */
  const dropped = (p: Spot): Spot | null => {
    if (draft.placeAt(p.x, p.z, p.y, 1) !== null) return onFloor(p);
    const under = draft.floors.ray({ ...p, y: p.y + 1 }, { x: 0, y: -1, z: 0 }, DROP);
    return under && onFloor({ ...p, y: p.y + 1 - under.t });
  };

  const middles = starts.filter((s) => s.spots.length > 0).flatMap(({ zone, spots }): Spawn[] => {
    const inside = spots.map(moved).filter((p) => draft.placeAt(p.x, p.z, p.y) !== null);
    const middle = { x: mean(inside, (p) => p.x), z: mean(inside, (p) => p.z) };
    const best = inside.sort((a, b) => flat(a, middle) - flat(b, middle))[0];
    return best ? [{ ...tidy(best), yaw: turn(zone.facing) }] : [];
  });
  const spawn = middles[0];
  // Nobody waits under water.
  const surface = water.level(info, nowhere).floors;
  const isDeep = ({ x, y, z }: Spot) => {
    let deep = false;
    surface.over(x, z, (top) => (deep ||= top > y + WADE));
    return deep;
  };
  const spots = places.filter((p) => !isDeep(p)).map(moved);
  // The other team starts as far away as it can.
  const farthest = (list: readonly Spot[]) => list.reduce((a, b) => (flat(b, spawn) > flat(a, spawn) ? b : a));
  const others = middles.slice(1) as (Spawn & Spot)[];
  const second: Spawn & Spot = others.length > 0 ? (farthest(others) as Spawn & Spot) : withRoom(spots, spawn, size);

  const routes: Route[] = [];
  const guards = mission.enemies.length > 0
    ? mission.enemies.flatMap(({ at, facing, plan }): (Guard & Spot)[] => {
        const spot = dropped(moved(upright(at)));
        if (!spot || !isNear(spot)) return [];
        const path = plan === null ? undefined : mission.paths.get(plan);
        const points = path?.map((p) => dropped(moved(upright(p)))).filter((p) => p !== null).filter((p) => draft.placeAt(p.x, p.z, p.y) !== null).slice(0, MAX_ROUTE).map(tidy);
        const route = points && points.length > 1 ? routes.push({ end: "return", points }) - 1 : undefined;
        return [{ ...tidy(spot), yaw: turn(facing), ...(route === undefined ? {} : { route }) }];
      })
    : scatter(spots, spawn as Spot);

  const bushes = plants.filter((p) => !p.plant.trunk);
  const foliage = bushes.flatMap(({ plant: { at, half, height } }): Foliage[] => {
    const { x, y, z } = tidy(moved(at));
    return height >= HIDES && half <= WIDEST && isNear({ x, z }) ? [{ kind: "bush", x, y, z, rx: round(half), rz: round(half), h: round(height) }] : [];
  });
  const level = near.level({
    ...info, size, sight: Math.min(1, around.fog.far / 110), spawns: [spawn, second], guards, routes, foliage,
    entries: wavesFrom(spots, spawn as Spot),
    boxes: trunks.map(moved).filter(isNear).map((b) => ({ ...b, x: round(b.x), y: round(b.y), z: round(b.z), hx: round(b.hx), hy: round(b.hy), hz: round(b.hz) })),
    covers: findCovers(draft),
  }, walk);
  return { level, shift, trees, bushes: bushes.map((b) => b.source) };
}

const round = (v: number) => Math.round(v * 100) / 100;
const tidy = ({ x, y, z }: Spot): Spot => ({ x: round(x), y: round(y), z: round(z) });
const flat = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(a.x - b.x, a.z - b.z);
const mean = <T>(list: readonly T[], of: (v: T) => number) => list.reduce((sum, v) => sum + of(v), 0) / list.length;

/** Floors in the area where a squad starts. */
function spotsIn(level: Level, { corners: [a, b] }: Zone): Spot[] {
  const [p, q] = [upright(a), upright(b)];
  const [low, high] = [Math.min(p.y, q.y) - 3, Math.max(p.y, q.y) + 3];
  const out: Spot[] = [];
  for (let i = 1; i < 10; i++) {
    for (let k = 1; k < 10; k++) {
      const [x, z] = [p.x + ((q.x - p.x) * i) / 10, p.z + ((q.z - p.z) * k) / 10];
      level.floors.over(x, z, (y) => y > low && y < high && out.push({ x, y, z }));
    }
  }
  return out;
}

/** The place furthest from the start that has some room around it. */
function withRoom(spots: readonly Spot[], from: Spawn, size: number): Spawn & Spot {
  const taken = new Set(spots.map((p) => `${Math.floor(p.x)},${Math.floor(p.z)}`));
  const roomy = spots.filter((p) => [-3, 0, 3].every((dx) => [-3, 0, 3].every((dz) => taken.has(`${Math.floor(p.x + dx)},${Math.floor(p.z + dz)}`))));
  const best = (roomy.length > 0 ? roomy : spots).reduce((a, b) => (flat(b, from) > flat(a, from) ? b : a));
  // Look back over the level.
  return { ...tidy(best), yaw: size > 0 ? Math.atan2(best.x - from.x, best.z - from.z) : 0 };
}

/** Spread enemies over a level that came without any. The same ones every time. */
function scatter(spots: readonly Spot[], start: Spot): Guard[] {
  const out: Guard[] = [];
  // Steps through the list in an order that looks random.
  const step = 7919;
  for (let i = 0; i < spots.length && out.length < GUARDS; i++) {
    const p = spots[(i * step) % spots.length];
    if (flat(p, start) < KEEP_AWAY || out.some((o) => flat(o, p) < APART)) continue;
    out.push({ ...tidy(p), yaw: Math.atan2(p.x - start.x, p.z - start.z) });
  }
  return out;
}

/** Up to twelve places around the start where waves of enemies arrive. */
function wavesFrom(spots: readonly Spot[], start: Spot): WaveEntry[] {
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
