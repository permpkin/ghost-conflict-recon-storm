import type { MapItem } from "../../shared/items";
import { footprint, isTree, type Turn } from "../../shared/items";
import type { EnemyZone, Guard, Route, Site, Spawn, VehicleSpawn, WaveEntry } from "../../shared/map";
import { type Level, settled } from "../../shared/level";
import { isLevelEdit, LEVEL_LIMITS, type LevelEdit, LIMITS, type MapFile, type MapSize, MAX_ENEMIES, MAX_ITEMS, packSamples, type SavedFile, samplesFor, unpackSamples, WHITE } from "../../shared/map-file";
import { rimAt, sketch } from "../../shared/maps/sketch";
import { clamp } from "../../shared/math";
import { VEHICLES } from "../../shared/vehicle";
import { reframe, reframeLevels } from "./brush";

export type Lists = "items" | "zones" | "guards" | "spawns" | "vehicles" | "stands" | "entries" | "sites";
/** One placed thing, or one point of a route. */
export type Ref = { list: Lists; index: number } | { list: "routes"; index: number; point: number };
/** What can be sent along a route. */
export type Traveller = EnemyZone | Guard | VehicleSpawn;

/** Converted levels have sizes of their own. */
type Body = Omit<MapFile, "heights" | "ground" | "size"> & { size: number };
interface State {
  body: Body;
  levels: Uint16Array;
  ground: Uint16Array;
}

const HISTORY = 60;
/** Metres over which land added around a map evens out. */
const NEW_LAND = 40;
/** Room for a squad between its start and the edge of the map. */
const EDGE_ROOM = 12;
/** What the editor changes of a level. The fields of its ground are only there to be read. */
function bodyOf({ level: _id, ...contents }: LevelEdit, { info: { hour, size } }: Level): Body {
  return { ...contents, biome: "forest", hour, size, relief: 1, water: null, zones: [] };
}

export const round = (v: number, digits = 2) => Number(v.toFixed(digits));

/** The map being edited, with undo. Call `begin` before a change and `changed` after it. */
export class MapDocument {
  body!: Body;
  levels!: Uint16Array;
  /** Painted ground: one mix of surfaces per level. */
  ground!: Uint16Array;
  /** Id under which this browser saved the map, or null for a new one. */
  id: string | null = null;
  /** The converted level that this is an edited version of, if any. It has no terrain to shape. */
  level: Level | null = null;
  private past: State[] = [];
  private future: State[] = [];

  /** `level` belongs to a file that is an edited level. */
  constructor(
    file: SavedFile,
    id: string | null,
    private readonly onChange: () => void,
  ) {
    this.open(file, id);
  }

  open(file: SavedFile, id: string | null, level: Level | null = null): void {
    if (isLevelEdit(file)) {
      if (level?.id !== file.level) throw new Error("This map belongs to another level");
      const none = new Uint16Array();
      Object.assign(this, { body: bodyOf(settled(level, structuredClone(file)), level), levels: none, ground: none, id, level, past: [], future: [] });
      this.onChange();
      return;
    }
    const { heights, ground: painted, ...body } = structuredClone(file);
    const count = samplesFor(file.size) ** 2;
    const levels = unpackSamples(heights, count);
    const ground = painted === null ? new Uint16Array(count) : unpackSamples(painted, count);
    if (!levels || !ground) throw new Error("Map heights don't match its size");
    Object.assign(this, { body, levels, ground, id, level: null, past: [], future: [] });
    this.onChange();
  }

  toFile(): SavedFile {
    if (this.level) {
      const { v, name, items, guards, spawns, vehicles, routes, stands, entries, sites, wind } = structuredClone(this.body);
      return { v, name, level: this.level.id, items, guards, spawns, vehicles, routes, stands, entries, sites, ...(wind && { wind }) };
    }
    return this.toMap();
  }

  /** The same for maps with terrain. */
  toMap(): MapFile {
    return { ...structuredClone(this.body), size: this.body.size as MapSize, heights: packSamples(this.levels), ground: this.ground.some((v) => v > 0) ? packSamples(this.ground) : null };
  }

  private state = (): State => ({ body: structuredClone(this.body), levels: this.levels.slice(), ground: this.ground.slice() });

  begin(): void {
    this.past.push(this.state());
    if (this.past.length > HISTORY) this.past.shift();
    this.future = [];
  }

  changed(): void {
    this.onChange();
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }
  get canRedo(): boolean {
    return this.future.length > 0;
  }

  undo = (): void => this.travel(this.past, this.future);
  redo = (): void => this.travel(this.future, this.past);
  private travel(from: State[], to: State[]): void {
    const next = from.pop();
    if (!next) return;
    to.push(this.state());
    Object.assign(this, next);
    this.onChange();
  }

  /** The most of everything that this map can have. */
  get limits() {
    return this.level ? LEVEL_LIMITS : { ...LIMITS, items: MAX_ITEMS[this.body.size as MapSize], enemies: MAX_ENEMIES };
  }

  // -- Terrain -----------------------------------------------------------------

  get samples(): number {
    return samplesFor(this.body.size);
  }

  /** Grey level at a place on the map. */
  levelAt(x: number, z: number): number {
    const n = this.samples;
    const at = (v: number) => clamp(Math.round((v + this.body.size / 2) / 2), 0, n - 1);
    return this.levels[at(z) * n + at(x)];
  }

  /** A water level that floods about a fifth of the map, or up to the brim of flat ground. */
  lowGround(): number {
    const sorted = this.levels.slice().sort();
    return round((sorted[Math.floor(sorted.length / 5)] / WHITE) * this.body.relief, 1);
  }

  /** Share of the map under water. */
  flooded(): number {
    const level = ((this.body.water ?? 0) / this.body.relief) * WHITE;
    return this.levels.reduce((sum, v) => sum + (v < level ? 1 : 0), 0) / this.levels.length;
  }

  metresAt = (x: number, z: number) => (this.levelAt(x, z) / WHITE) * this.body.relief;

  /**
   * Add land around the map, or cut some off all round. Everything keeps its place, since moving buildings and walls
   * apart would break up what they form. New land is unpainted. Returns how many things lay on the land cut off and are gone.
   */
  resize(size: MapSize): number {
    const [from, to] = [this.samples, samplesFor(size)];
    this.levels = reframeLevels(this.levels, from, to, NEW_LAND / 2);
    this.ground = reframe(this.ground, from, to);
    this.body.size = size;
    const { body } = this;
    let lost = 0;
    const inside = <T extends { x: number; z: number }>(list: T[]): T[] => {
      const kept = list.filter((o) => Math.max(Math.abs(o.x), Math.abs(o.z)) <= size / 2);
      lost += list.length - kept.length;
      return kept;
    };
    body.items = inside(body.items);
    body.zones = inside(body.zones);
    body.guards = inside(body.guards);
    body.vehicles = inside(body.vehicles);
    body.stands = inside(body.stands);
    body.entries = inside(body.entries);
    body.sites = inside(body.sites);
    // Both teams need a start, and travellers refer to routes by number, so these move in from the edge.
    const edge = size / 2 - EDGE_ROOM;
    for (const o of [...body.spawns, ...body.routes.flatMap((r) => r.points)]) {
      o.x = clamp(o.x, -edge, edge);
      o.z = clamp(o.z, -edge, edge);
    }
    return lost;
  }

  // -- Objects -----------------------------------------------------------------

  get(ref: Ref): MapItem | EnemyZone | Spawn | VehicleSpawn | WaveEntry | Site | Route["points"][number] | undefined {
    if (ref.list === "routes") return this.body.routes[ref.index]?.points[ref.point];
    return this.body[ref.list][ref.index];
  }

  remove(ref: Ref): void {
    const { list, index } = ref;
    if (list === "routes") {
      const { points } = this.body.routes[index];
      if (points.length > LIMITS.routePoints[0]) points.splice(ref.point, 1);
      else this.removeRoute(index);
      // Both teams always need somewhere to start.
    } else if (list !== "spawns") this.body[list].splice(index, 1);
  }

  get travellers(): Traveller[] {
    return [...this.body.zones, ...this.body.guards, ...this.body.vehicles];
  }

  removeRoute(index: number): void {
    this.body.routes.splice(index, 1);
    for (const o of this.travellers) {
      if (o.route === undefined || o.route < index) continue;
      if (o.route === index) delete o.route;
      else o.route--;
    }
  }

  moveTo(ref: Ref, x: number, z: number): void {
    const o = this.get(ref);
    if (!o) return;
    const edge = this.body.size / 2;
    o.x = round(clamp(x, -edge, edge));
    o.z = round(clamp(z, -edge, edge));
    // On a level it stays on its storey for as long as that goes on.
    if (this.level && !("radius" in o)) this.setFloor(o, this.level.floorAt(o.x, o.z, o.y)?.y ?? o.y);
  }

  setFloor(o: { y?: number }, y: number | undefined): void {
    if (y !== undefined) o.y = round(y);
  }

  /** Heights of the floors at a spot of a level, lowest first. */
  floorsAt(x: number, z: number): number[] {
    const found: number[] = [];
    this.level?.floors.over(x, z, (y) => found.push(round(y, 1)));
    return found.sort((a, b) => a - b).filter((y, i, all) => i === 0 || y - all[i - 1] > 0.5);
  }

  /** Turn an object to the right: buildings and walls by a quarter, the rest by an eighth. */
  turn(o: NonNullable<ReturnType<MapDocument["get"]>>): void {
    if ("turn" in o) o.turn = ((o.turn + 3) % 4) as Turn;
    else if ("yaw" in o) o.yaw = round((o.yaw - Math.PI / 4) % (Math.PI * 2), 3);
  }

  /** The object under a point, out of those in view. Small things win over what they stand on. */
  pick(x: number, z: number, slack: number, inView: (o: { x: number; y?: number; z: number }) => boolean = () => true): Ref | null {
    let best: Ref | null = null;
    let bestSize = Infinity;
    this.body.routes.forEach((r, index) => r.points.forEach((p, point) => {
      if (Math.hypot(x - p.x, z - p.z) >= 1.2 + slack || !inView(p)) return;
      best = { list: "routes", index, point };
      bestSize = 0.4;
    }));
    const offer = (list: Lists, index: number, size: number, hit: boolean) => {
      if (!hit || size >= bestSize || !inView(this.body[list][index])) return;
      best = { list, index };
      bestSize = size;
    };
    this.body.items.forEach((o, i) => {
      const { w, d } = isTree(o.kind) ? { w: 1.6, d: 1.6 } : footprint(o);
      const hit = Math.abs(x - o.x) < w / 2 + slack && Math.abs(z - o.z) < d / 2 + slack;
      offer("items", i, o.kind === "road" ? 5000 + w * d : w * d, hit);
    });
    this.body.vehicles.forEach((o, i) => {
      const { x: half, z: long } = VEHICLES[o.kind].hull.half;
      offer("vehicles", i, half * long, Math.hypot(x - o.x, z - o.z) < long + slack);
    });
    this.body.guards.forEach((o, i) => offer("guards", i, 0.5, Math.hypot(x - o.x, z - o.z) < 1.4 + slack));
    this.body.spawns.forEach((o, i) => offer("spawns", i, 0.6, Math.abs(x - o.x) < 3.6 + slack && Math.abs(z - o.z) < 1.4 + slack));
    this.body.stands.forEach((o, i) => offer("stands", i, 0.6, Math.abs(x - o.x) < 3.6 + slack && Math.abs(z - o.z) < 1.4 + slack));
    this.body.entries.forEach((o, i) => offer("entries", i, 0.55, Math.hypot(x - o.x, z - o.z) < 2 + slack));
    this.body.sites.forEach((o, i) => offer("sites", i, 0.55, Math.hypot(x - o.x, z - o.z) < 1.6 + slack));
    this.body.zones.forEach((o, i) => {
      const d = Math.hypot(x - o.x, z - o.z);
      // Zones are picked by their middle or their rim, so they don't cover everything inside.
      offer("zones", i, 0.7, d < 1.8 + slack);
      offer("zones", i, 4000, Math.abs(d - o.radius) < 0.6 + slack);
    });
    return best;
  }
}

/** Something playable to start from: gentle ground with a raised rim, two starts and one enemy zone. */
export function blankMap(): MapFile {
  const size = 180;
  return sketch({
    name: "New map",
    biome: "forest",
    hour: 10,
    size,
    relief: 30,
    water: null,
    height: (x, z) => 8 + rimAt(size, x, z, 0.14) ** 2 * 10,
    zones: [{ x: 0, z: 0, radius: 14, count: 5 }],
    spawns: [{ x: 0, z: 68, yaw: 0 }, { x: 0, z: -68, yaw: 3.142 }],
    vehicles: [
      { kind: "jeep", x: 9, z: 68, yaw: 0, team: 0 },
      { kind: "jeep", x: -9, z: -68, yaw: 3.142, team: 1 },
    ],
  });
}
