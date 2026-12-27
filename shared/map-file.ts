import { isBuilding, ITEM_KINDS, ITEMS, type ItemKind, type MapItem, type Turn } from "./items";
import { KIT_KINDS } from "./kits";
import { type Weather, WEATHERS } from "./conditions";
import { type Biome, BIOMES, type EnemyZone, type Guard, type Route, type Site, SITE_USES, type Spawn, type VehicleSpawn, type WaveEntry } from "./map";
import { isLevelId } from "./level";
import { clamp } from "./math";
import { isMix } from "./surface";
import { VEHICLE_KINDS, VEHICLES } from "./vehicle";
import { MAX_WIND, type Wind } from "./wind";

/** What is placed on a map, whatever its ground is made of. */
export interface Contents {
  items: MapItem[];
  guards: Guard[];
  spawns: [Spawn, Spawn];
  vehicles: VehicleSpawn[];
  routes: Route[];
  /** Where the squad makes its stand in wave mode, if marked. */
  stands: Spawn[];
  /** Where waves come from, if marked. */
  entries: WaveEntry[];
  /** Missing from maps saved before there was wind. */
  wind?: Wind;
  /** Where enemies relieve themselves, and where they take the dead, if marked. */
  sites: Site[];
}

/** Saved form of a map. The editor writes it, and the server and every client build the same world from it. */
export interface MapFile extends Contents {
  v: 1;
  name: string;
  biome: Biome;
  /** Time of day, 0 to 24. */
  hour: number;
  /** The weather of one match. Missing for a map that is just as it was made. */
  weather?: Weather;
  size: MapSize;
  /** Height of a white pixel in metres. Black is 0. */
  relief: number;
  /** Greyscale heightmap: 16-bit little-endian samples in rows, as base64. */
  heights: string;
  /** Painted ground, packed like the heights (see surface.ts), or null when nothing is painted. */
  ground: string | null;
  /** Water level in metres, or null. */
  water: number | null;
  zones: EnemyZone[];
}

/**
 * A converted level with other contents. It names the level and holds nothing of it, so it only plays where the
 * level's own files are. `items` come on top of the level's trees and plants, and everything else replaces its own.
 */
export interface LevelEdit extends Contents {
  v: 1;
  name: string;
  /** Id of the level. */
  level: string;
}

export type SavedFile = MapFile | LevelEdit;
export const isLevelEdit = (file: SavedFile): file is LevelEdit => "level" in file;

/** Side length in metres. One height sample every two metres. */
export const MAP_SIZES = [120, 180, 240, 360, 480] as const;
export type MapSize = (typeof MAP_SIZES)[number];
export const samplesFor = (size: number) => size / 2 + 1;
/** Larger maps have room for more objects. */
export const MAX_ITEMS: Record<MapSize, number> = { 120: 900, 180: 900, 240: 900, 360: 1600, 480: 2400 };

export const WHITE = 65535;
export const LIMITS = {
  bytes: 640 * 1024,
  name: 32,
  zones: 16,
  vehicles: 12,
  crates: 8,
  routes: 12,
  stands: 1,
  entries: 16,
  sites: 8,
  routePoints: [2, 16],
  relief: [4, 60],
  zoneRadius: [2, 40],
  zoneCount: 16,
} as const;

/** The same for converted levels, whose own contents already pass some of the limits above. */
export const LEVEL_LIMITS = { ...LIMITS, items: 600, routes: 32, enemies: 64 } as const;
/** No level reaches further from its middle than this. */
const LEVEL_EDGE = 1000;
/** Levels have buildings and roads of their own, and no even ground to put more on. */
export const fitsLevel = (kind: ItemKind) => !isBuilding(kind) && kind !== "road";

export const cleanMapName = (v: string) =>
  v.normalize("NFC").replace(/[^\p{L}\p{N} _.'-]/gu, "").replace(/\s+/g, " ").trim().slice(0, LIMITS.name).trim();

/** 16-bit little-endian numbers as base64, for heights and painted ground. */
export function packSamples(levels: Uint16Array): string {
  let text = "";
  for (const v of levels) text += String.fromCharCode(v & 255, v >> 8);
  return btoa(text);
}

/** Returns null when the text isn't exactly `count` samples. */
export function unpackSamples(text: string, count: number): Uint16Array | null {
  if (text.length !== Math.ceil((count * 2) / 3) * 4) return null;
  let bytes: string;
  try {
    bytes = atob(text);
  } catch {
    return null;
  }
  if (bytes.length !== count * 2) return null;
  return Uint16Array.from({ length: count }, (_, i) => bytes.charCodeAt(i * 2) | (bytes.charCodeAt(i * 2 + 1) << 8));
}

// -- Validation. Uploaded maps are untrusted. ---------------------------------

class Invalid extends Error {}

function check(ok: boolean, what: string): asserts ok {
  if (!ok) throw new Invalid(what);
}

function record(v: unknown, what: string): Record<string, unknown> {
  check(typeof v === "object" && v !== null && !Array.isArray(v), what);
  return v as Record<string, unknown>;
}

function number(v: unknown, lo: number, hi: number, what: string): number {
  check(typeof v === "number" && v >= lo && v <= hi, what);
  // Rounding keeps saved files small and equal on every machine.
  return clamp(Math.round(v * 1000) / 1000, lo, hi);
}

function whole(v: unknown, lo: number, hi: number, what: string): number {
  check(Number.isInteger(v), what);
  return number(v, lo, hi, what);
}

function choice<T extends string | number>(v: unknown, from: readonly T[], what: string): T {
  check(from.includes(v as T), what);
  return v as T;
}

function list<T>(v: unknown, max: number, what: string, each: (o: Record<string, unknown>) => T): T[] {
  check(Array.isArray(v), what);
  check(v.length <= max, `Too many ${what} (the limit is ${max})`);
  return v.map((o) => each(record(o, what)));
}

/** Reads a spot's place. Which floor it is on is only kept for levels. */
type Place = (o: Record<string, unknown>) => { x: number; y?: number; z: number };
const MISPLACED = "Something is placed outside the map";

function parseName(v: unknown): string {
  check(typeof v === "string" && v.length <= 200, "Bad map name");
  const name = cleanMapName(v);
  check(name !== "", "The map needs a name");
  return name;
}

/** Older files lack `routes`, `stands`, `entries` and `sites`. */
function parseContents(m: Record<string, unknown>, place: Place, most: { items: number; routes: number; enemies: number }): Contents {
  const spawn = (o: Record<string, unknown>): Spawn => ({ ...place(o), yaw: number(o.yaw, -7, 7, "Bad direction") });
  const routes = list(m.routes ?? [], most.routes, "routes", (o): Route => {
    const [least, longest] = LIMITS.routePoints;
    const points = list(o.points, longest, "points on a route", place);
    check(points.length >= least, `A route needs at least ${least} points`);
    return { end: choice(o.end, ["return", "stay"] as const, "Bad route"), points };
  });
  const spawns = list(m.spawns, 2, "team starts", spawn);
  check(spawns.length === 2, "The map needs two team starts");
  return {
    items: list(m.items, most.items, "objects", (o) => parseItem(o, place)),
    guards: list(m.guards, most.enemies, "enemy spawn points", (o) => ({ ...spawn(o), ...parseRoute(o, routes) })),
    spawns: spawns as [Spawn, Spawn],
    vehicles: list(m.vehicles, LIMITS.vehicles, "vehicles", (o) => {
      const kind = choice(o.kind, VEHICLE_KINDS, "Bad vehicle");
      return {
        ...spawn(o),
        kind,
        team: choice(o.team, [0, 1] as const, "Bad vehicle team"),
        ...(o.crew === undefined ? {} : { crew: whole(o.crew, 0, VEHICLES[kind].seats.length, "Bad vehicle crew") }),
        ...parseRoute(o, routes),
      };
    }),
    routes,
    stands: list(m.stands ?? [], LIMITS.stands, "wave mode starts", spawn),
    entries: list(m.entries ?? [], LIMITS.entries, "wave entry points", (o) => ({
      ...place(o), by: choice(o.by, ["foot", "vehicle"] as const, "Bad wave entry point"),
    })),
    ...(m.wind === undefined ? {} : { wind: parseWind(m.wind) }),
    sites: list(m.sites ?? [], LIMITS.sites, "toilets and places for bodies", (o) => ({ ...place(o), use: choice(o.use, SITE_USES, "Bad place for enemies") })),
  };
}

function parseWind(v: unknown): Wind {
  const o = record(v, "Bad wind");
  return { speed: number(o.speed, 0, MAX_WIND, "Bad wind speed"), toward: number(o.toward, 0, 360, "Bad wind direction") };
}

const parseRoute = (o: Record<string, unknown>, routes: readonly Route[]) =>
  o.route === undefined ? {} : { route: whole(o.route, 0, routes.length - 1, "Bad route") };

/** Runs a check that ends with the first thing wrong. */
function attempt<T>(parse: () => T): { file: T } | { error: string } {
  try {
    return { file: parse() };
  } catch (e) {
    if (e instanceof Invalid) return { error: e.message };
    throw e;
  }
}

/** Checks the shape and every value, and copies only known fields. */
export const parseMapFile = (value: unknown): { file: MapFile } | { error: string } =>
  attempt(() => {
    const m = record(value, "Not a map");
    check(m.v === 1, "Unknown map version");
    const size = choice(m.size, MAP_SIZES, "Bad map size");
    const at = (v: unknown) => number(v, -size / 2, size / 2, MISPLACED);
    const place: Place = (o) => ({ x: at(o.x), z: at(o.z) });
    const name = parseName(m.name);
    const relief = number(m.relief, ...LIMITS.relief, "Bad terrain height");
    check(typeof m.heights === "string" && unpackSamples(m.heights, samplesFor(size) ** 2) !== null, "Bad heightmap");
    // Maps saved before the ground could be painted don't have this.
    const ground = m.ground ?? null;
    if (ground !== null) check(typeof ground === "string" && (unpackSamples(ground, samplesFor(size) ** 2)?.every(isMix) ?? false), "Bad painted ground");
    const contents = parseContents(m, place, { items: MAX_ITEMS[size], routes: LIMITS.routes, enemies: MAX_ENEMIES });
    return {
      v: 1,
      name,
      biome: choice(m.biome, BIOMES, "Bad landscape"),
      hour: number(m.hour, 0, 24, "Bad time of day"),
      ...(m.weather === undefined ? {} : { weather: choice(m.weather, WEATHERS, "Bad weather") }),
      size,
      relief,
      heights: m.heights,
      ground: ground as string | null,
      water: m.water === null ? null : number(m.water, 0, relief, "Bad water level"),
      zones: list(m.zones, LIMITS.zones, "enemy zones", (o) => ({
        ...place(o),
        radius: number(o.radius, ...LIMITS.zoneRadius, "Bad enemy zone size"),
        count: whole(o.count, 1, LIMITS.zoneCount, "Bad enemy count"),
        ...parseRoute(o, contents.routes),
      })),
      ...contents,
    };
  });

/** The same for the contents of a level. Whether they fit that level is for `levelProblems` to say. */
const parseLevelEdit = (value: unknown): { file: LevelEdit } | { error: string } =>
  attempt(() => {
    const m = record(value, "Not a map");
    check(m.v === 1, "Unknown map version");
    check(typeof m.level === "string" && isLevelId(m.level), "Unknown level");
    const at = (v: unknown) => number(v, -LEVEL_EDGE, LEVEL_EDGE, MISPLACED);
    const place: Place = (o) => ({ x: at(o.x), ...(o.y === undefined ? {} : { y: at(o.y) }), z: at(o.z) });
    const contents = parseContents(m, place, LEVEL_LIMITS);
    check(contents.items.every((o) => fitsLevel(o.kind)), "Buildings and roads can't be added to this level");
    return { v: 1, name: parseName(m.name), level: m.level, ...contents };
  });

/** The wind of a match, which doesn't come from a map file. */
export const isWind = (v: unknown): v is Wind => "file" in attempt(() => parseWind(v));

/** Checks anything that the editor can save. */
export const parseSaved = (value: unknown): { file: SavedFile } | { error: string } =>
  typeof value === "object" && value !== null && "level" in value ? parseLevelEdit(value) : parseMapFile(value);

export const countEnemies = ({ zones = [], guards, vehicles }: Pick<Contents, "guards" | "vehicles"> & { zones?: EnemyZone[] }) =>
  zones.reduce((sum, z) => sum + z.count, guards.length) + vehicles.reduce((sum, v) => sum + (v.crew ?? 0), 0);

/** Leaves room for both squads in one AI message and one snapshot. */
export const MAX_ENEMIES = 24;

function parseItem(o: Record<string, unknown>, place: Place): MapItem {
  const kind: ItemKind = choice(o.kind, ITEM_KINDS, "Unknown object");
  const spec = ITEMS[kind];
  const span = (v: unknown, [lo, , hi]: readonly [number, number, number]) => number(v, lo, hi, `Bad ${spec.label.toLowerCase()} size`);
  const h = span(o.h, spec.h);
  check(!spec.storeys || Number.isInteger(h), "Bad number of storeys");
  return {
    kind, ...place(o), turn: choice<Turn>(o.turn, [0, 1, 2, 3], "Bad direction"),
    w: span(o.w, spec.w), d: span(o.d, spec.d), h,
    ...(kind === "supply" ? { kit: choice(o.kit, KIT_KINDS, "Bad supply crate") } : {}),
  };
}
