import { ITEM_KINDS, ITEMS, type ItemKind, type MapItem, type Turn } from "./items";
import { KIT_KINDS } from "./kits";
import { type Biome, BIOMES, type EnemyZone, type Guard, type Route, type Spawn, type VehicleSpawn, type WaveEntry } from "./map";
import { clamp } from "./math";
import { isMix } from "./surface";
import { VEHICLES } from "./vehicle";

/** Saved form of a map. The editor writes it, and the server and every client build the same world from it. */
export interface MapFile {
  v: 1;
  name: string;
  biome: Biome;
  /** Time of day, 0 to 24. */
  hour: number;
  size: MapSize;
  /** Height of a white pixel in metres. Black is 0. */
  relief: number;
  /** Greyscale heightmap: 16-bit little-endian samples in rows, as base64. */
  heights: string;
  /** Painted ground, packed like the heights (see surface.ts), or null when nothing is painted. */
  ground: string | null;
  /** Water level in metres, or null. */
  water: number | null;
  items: MapItem[];
  zones: EnemyZone[];
  guards: Guard[];
  spawns: [Spawn, Spawn];
  vehicles: VehicleSpawn[];
  routes: Route[];
  /** Where the squad makes its stand in wave mode, if marked. */
  stands: Spawn[];
  /** Where waves come from, if marked. */
  entries: WaveEntry[];
}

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
  vehicles: 8,
  crates: 8,
  routes: 12,
  stands: 1,
  entries: 16,
  routePoints: [2, 16],
  relief: [4, 60],
  zoneRadius: [2, 40],
  zoneCount: 16,
} as const;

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

/** Checks the shape and every value, and copies only known fields. */
export function parseMapFile(value: unknown): { file: MapFile } | { error: string } {
  try {
    const m = record(value, "Not a map");
    check(m.v === 1, "Unknown map version");
    const size = choice(m.size, MAP_SIZES, "Bad map size");
    const at = (v: unknown) => number(v, -size / 2, size / 2, "Something is placed outside the map");
    const spawn = (o: Record<string, unknown>): Spawn => ({
      x: at(o.x), z: at(o.z), yaw: number(o.yaw, -7, 7, "Bad direction"),
    });
    check(typeof m.name === "string" && m.name.length <= 200, "Bad map name");
    const name = cleanMapName(m.name);
    check(name !== "", "The map needs a name");
    const relief = number(m.relief, ...LIMITS.relief, "Bad terrain height");
    check(typeof m.heights === "string" && unpackSamples(m.heights, samplesFor(size) ** 2) !== null, "Bad heightmap");
    // Maps saved before the ground could be painted don't have this.
    const ground = m.ground ?? null;
    if (ground !== null) check(typeof ground === "string" && (unpackSamples(ground, samplesFor(size) ** 2)?.every(isMix) ?? false), "Bad painted ground");
    // Maps saved before routes existed don't have this field.
    const routes = list(m.routes ?? [], LIMITS.routes, "routes", (o): Route => {
      const [least, most] = LIMITS.routePoints;
      const points = list(o.points, most, "points on a route", (p) => ({ x: at(p.x), z: at(p.z) }));
      check(points.length >= least, `A route needs at least ${least} points`);
      return { end: choice(o.end, ["return", "stay"] as const, "Bad route"), points };
    });
    const routed = (o: Record<string, unknown>) =>
      o.route === undefined ? {} : { route: whole(o.route, 0, routes.length - 1, "Bad route") };
    const spawns = list(m.spawns, 2, "team starts", spawn);
    check(spawns.length === 2, "The map needs two team starts");
    return {
      file: {
        v: 1,
        name,
        biome: choice(m.biome, BIOMES, "Bad landscape"),
        hour: number(m.hour, 0, 24, "Bad time of day"),
        size,
        relief,
        heights: m.heights,
        ground: ground as string | null,
        water: m.water === null ? null : number(m.water, 0, relief, "Bad water level"),
        items: list(m.items, MAX_ITEMS[size], "objects", (o) => parseItem(o, at)),
        zones: list(m.zones, LIMITS.zones, "enemy zones", (o) => ({
          x: at(o.x),
          z: at(o.z),
          radius: number(o.radius, ...LIMITS.zoneRadius, "Bad enemy zone size"),
          count: whole(o.count, 1, LIMITS.zoneCount, "Bad enemy count"),
          ...routed(o),
        })),
        guards: list(m.guards, MAX_ENEMIES, "enemy spawn points", (o) => ({ ...spawn(o), ...routed(o) })),
        spawns: spawns as [Spawn, Spawn],
        vehicles: list(m.vehicles, LIMITS.vehicles, "vehicles", (o) => {
          const kind = choice(o.kind, ["jeep", "truck"] as const, "Bad vehicle");
          return {
            ...spawn(o),
            kind,
            team: choice(o.team, [0, 1] as const, "Bad vehicle team"),
            ...(o.crew === undefined ? {} : { crew: whole(o.crew, 0, VEHICLES[kind].seats.length, "Bad vehicle crew") }),
            ...routed(o),
          };
        }),
        routes,
        // Maps saved before wave mode existed don't have these.
        stands: list(m.stands ?? [], LIMITS.stands, "wave mode starts", spawn),
        entries: list(m.entries ?? [], LIMITS.entries, "wave entry points", (o) => ({
          x: at(o.x), z: at(o.z), by: choice(o.by, ["foot", "vehicle"] as const, "Bad wave entry point"),
        })),
      },
    };
  } catch (e) {
    if (e instanceof Invalid) return { error: e.message };
    throw e;
  }
}

export const countEnemies = ({ zones, guards, vehicles }: Pick<MapFile, "zones" | "guards" | "vehicles">) =>
  zones.reduce((sum, z) => sum + z.count, guards.length) + vehicles.reduce((sum, v) => sum + (v.crew ?? 0), 0);

/** Leaves room for both squads in one AI message and one snapshot. */
export const MAX_ENEMIES = 24;

function parseItem(o: Record<string, unknown>, at: (v: unknown) => number): MapItem {
  const kind: ItemKind = choice(o.kind, ITEM_KINDS, "Unknown object");
  const spec = ITEMS[kind];
  const span = (v: unknown, [lo, , hi]: readonly [number, number, number]) => number(v, lo, hi, `Bad ${spec.label.toLowerCase()} size`);
  const h = span(o.h, spec.h);
  check(!spec.storeys || Number.isInteger(h), "Bad number of storeys");
  return {
    kind, x: at(o.x), z: at(o.z), turn: choice<Turn>(o.turn, [0, 1, 2, 3], "Bad direction"),
    w: span(o.w, spec.w), d: span(o.d, spec.d), h,
    ...(kind === "supply" ? { kit: choice(o.kit, KIT_KINDS, "Bad supply crate") } : {}),
  };
}
