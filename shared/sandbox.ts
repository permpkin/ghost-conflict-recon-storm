import { footprint, ITEM_KINDS, type ItemKind, ITEMS, itemBoxes, type MapItem, plantsOf, type Turn } from "./items";
import { KIT_KINDS, type KitKind } from "./kits";
import { type Lamp, lampsOf } from "./lamps";
import { type Role, SQUAD_ROLES } from "./loadout";
import { type Foliage, type GameMap, terrainHeight } from "./map";
import type { Piece, Scenery } from "./scenery";
import { VEHICLE_KINDS, type VehicleKind } from "./vehicle";

/** Roles that enemies come in. */
export const FOE_ROLES = ["assault", "gunner", "sniper"] as const;
export type FoeRole = (typeof FOE_ROLES)[number];

/** Everything that can be put on the debug map while a match runs there. Supply crates only help people on foot, so guns come ready to man. */
export const PROP_KINDS = ITEM_KINDS.filter((k) => k !== "road" && k !== "supply");

export type Spawnable =
  | { as: "foe"; role: FoeRole; radio: boolean }
  | { as: "mate"; role: Role }
  | { as: "vehicle"; kind: VehicleKind; crew: number }
  | { as: "gun"; kind: KitKind }
  | { as: "prop"; kind: ItemKind; turn: Turn };

/** What can be taken off the map again, each with ids of its own. */
export const REMOVABLE = ["soldier", "vehicle", "gun", "prop"] as const;
export type Removable = (typeof REMOVABLE)[number];

/** Enemies who come aboard a vehicle that isn't empty. */
export const CREW = 2;

/** Most of each at the same time. `soldiers`, `cars` and `pieces` count those that are gone too, until everything is cleared. */
export const SANDBOX = { foes: 64, vehicles: 12, guns: 12, props: 200, soldiers: 240, cars: 60, pieces: 3000 } as const;

/** What changed about the props. Adding them in the same order gives the server and the browser the same ids. */
export type PropChange = { add: MapItem } | { remove: number } | "clear";

/** Returns null for anything malformed. */
export function parseSpawnable(v: unknown): Spawnable | null {
  if (typeof v !== "object" || v === null) return null;
  const { as, role, radio, kind, crew, turn } = v as Record<string, unknown>;
  switch (as) {
    case "foe": {
      const known = FOE_ROLES.find((r) => r === role);
      return known && typeof radio === "boolean" ? { as, role: known, radio } : null;
    }
    case "mate": {
      const known = SQUAD_ROLES.find((r) => r === role);
      return known ? { as, role: known } : null;
    }
    case "vehicle": {
      const known = VEHICLE_KINDS.find((k) => k === kind);
      return known && (crew === 0 || crew === CREW) ? { as, kind: known, crew } : null;
    }
    case "gun": {
      const known = KIT_KINDS.find((k) => k === kind);
      return known ? { as, kind: known } : null;
    }
    case "prop": {
      const known = PROP_KINDS.find((k) => k === kind);
      return known && (turn === 0 || turn === 1 || turn === 2 || turn === 3) ? { as, kind: known, turn } : null;
    }
    default:
      return null;
  }
}

export interface Prop {
  id: number;
  item: MapItem;
  pieces: readonly Piece[];
  plants: readonly Foliage[];
  lamps: readonly Lamp[];
}

/** Metres that two solid things may reach into each other, so that walls can meet in a corner. */
const OVERLAP = 0.5;

/** Whether an item covers a place, or comes within `room` metres of it. */
export function covers(item: MapItem, { x, z }: { x: number; z: number }, room = 0): boolean {
  const { w, d } = footprint(item);
  return Math.abs(x - item.x) < w / 2 + room && Math.abs(z - item.z) < d / 2 + room;
}

const isSolid = ({ kind }: MapItem) => ITEMS[kind].group !== "Foliage";

/** Things put on a map after it was built. The server and the browser each keep one, and tell it the same. */
export class Props {
  readonly all = new Map<number, Prop>();
  private nextId = 0;

  constructor(
    private readonly map: GameMap,
    private readonly scenery: Scenery,
  ) {}

  /** Whether something solid already stands where this one would. */
  collides(item: MapItem): boolean {
    if (!isSolid(item)) return false;
    const a = footprint(item);
    return [...this.all.values()].some(({ item: other }) => {
      if (!isSolid(other)) return false;
      const b = footprint(other);
      const into = (gap: number, one: number, two: number) => (one + two) / 2 - gap > Math.min(OVERLAP, one / 2, two / 2) + 1e-6;
      return into(Math.abs(item.x - other.x), a.w, b.w) && into(Math.abs(item.z - other.z), a.d, b.d);
    });
  }

  add(item: MapItem): Prop {
    const { map } = this;
    const ground = (x: number, z: number) => terrainHeight(map, x, z);
    const boxes = itemBoxes(item, ground);
    const lamps = lampsOf([item], () => boxes[0].y - boxes[0].hy);
    const plants = plantsOf([item]);
    map.foliage = [...map.foliage, ...plants];
    map.lamps = [...map.lamps, ...lamps];
    const prop: Prop = { id: this.nextId++, item, pieces: this.scenery.add(boxes), plants, lamps };
    this.all.set(prop.id, prop);
    return prop;
  }

  remove(id: number): Prop | null {
    const prop = this.all.get(id);
    if (!prop) return null;
    this.all.delete(id);
    this.map.foliage = this.map.foliage.filter((f) => !prop.plants.includes(f));
    this.map.lamps = this.map.lamps.filter((l) => !prop.lamps.includes(l));
    this.scenery.remove(prop.pieces);
    return prop;
  }

  /** Take everything away and count from the start again. Returns what there was. */
  clear(): Prop[] {
    const gone = [...this.all.keys()].map((id) => this.remove(id)!);
    this.scenery.forgetRemoved();
    this.nextId = 0;
    return gone;
  }
}
