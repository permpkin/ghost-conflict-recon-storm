import type { Crate, KitKind } from "./kits";
import type { Box, BoxKind, Foliage, Look } from "./map";

/** Everything the editor's picker can place, apart from enemies, starts and vehicles. */
export const ITEM_KINDS = [
  "pine", "oak", "palm", "cypress", "dead",
  "bush", "grass",
  "house", "hut", "cabin", "block",
  "wall", "brickwall", "fence", "sandbags",
  "crate", "barrel", "supply", "rock", "road",
  "lamp", "floodlight",
] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

/** Quarter turns. A building's door faces south, east, north, then west. */
export type Turn = 0 | 1 | 2 | 3;

export interface MapItem {
  kind: ItemKind;
  x: number;
  /** Which floor, where a level has several above each other. */
  y?: number;
  z: number;
  turn: Turn;
  /** Width and depth in metres before turning. */
  w: number;
  d: number;
  /** Height in metres, or the number of storeys for buildings. */
  h: number;
  /** What a supply crate holds. Nothing else has this. */
  kit?: KitKind;
}

/** Size of the glass on top of a lamp's post. */
export const LANTERN = { across: 0.36, high: 0.3 } as const;

type Span = readonly [min: number, usual: number, max: number];

export interface ItemSpec {
  label: string;
  group: "Trees and rocks" | "Foliage" | "Buildings" | "Walls" | "Props";
  w: Span;
  d: Span;
  h: Span;
  /** What `h` counts, when it isn't metres. */
  storeys?: true;
}

const fixed = (v: number): Span => [v, v, v];
const tree = (label: string, min: number, usual: number, max: number): ItemSpec => ({
  label, group: "Trees and rocks", w: fixed(0.4), d: fixed(0.4), h: [min, usual, max],
});
const building = (label: string, w: Span, d: Span, storeys: Span): ItemSpec => ({
  label, group: "Buildings", w, d, h: storeys, storeys: true,
});
const wall = (label: string, w: Span, thick: number, h: Span): ItemSpec => ({
  label, group: "Walls", w, d: fixed(thick), h,
});

export const ITEMS: Record<ItemKind, ItemSpec> = {
  pine: tree("Pine", 5, 9, 13),
  oak: tree("Broadleaf", 4, 6, 9),
  palm: tree("Palm", 4, 5.5, 7),
  cypress: tree("Swamp cypress", 5, 8, 12),
  dead: tree("Dead tree", 3, 5, 8),
  rock: { label: "Rock", group: "Trees and rocks", w: [0.8, 2.6, 6], d: [0.8, 2.2, 6], h: [0.4, 1.6, 4] },
  bush: { label: "Bushes", group: "Foliage", w: [1.2, 2.8, 6], d: [1.2, 2.6, 6], h: [0.8, 1.5, 2.4] },
  grass: { label: "Tall grass", group: "Foliage", w: [2, 6, 14], d: [2, 5, 14], h: [0.5, 1.25, 2] },
  house: building("House", [5, 8, 16], [5, 7, 14], [1, 1, 2]),
  hut: building("Metal hut", [4, 6, 14], [4, 5, 10], [1, 1, 1]),
  cabin: building("Cabin", [4, 7, 12], [4, 6, 9], [1, 1, 1]),
  block: building("City block", [8, 14, 22], [8, 12, 18], [2, 3, 4]),
  wall: wall("Wall", [2, 8, 40], 0.4, [1, 2.2, 4]),
  brickwall: wall("Low brick wall", [1, 5, 20], 0.24, [0.8, 1.25, 2.4]),
  fence: wall("Wooden fence", [1, 6, 20], 0.1, [0.8, 1.65, 2.4]),
  sandbags: wall("Sandbags", [1.6, 4, 12], 0.9, [0.8, 1.2, 1.6]),
  crate: { label: "Crate", group: "Props", w: [0.6, 1.3, 2.4], d: [0.6, 1.3, 2.4], h: [0.6, 1.2, 2.4] },
  barrel: { label: "Fuel drum", group: "Props", w: fixed(0.62), d: fixed(0.62), h: fixed(1.05) },
  supply: { label: "Supply crate", group: "Props", w: fixed(1.5), d: fixed(0.8), h: fixed(0.95) },
  road: { label: "Road", group: "Props", w: [2, 7, 12], d: [2, 40, 240], h: fixed(0) },
  lamp: { label: "Street light", group: "Props", w: fixed(LANTERN.across), d: fixed(LANTERN.across), h: [2.6, 4.2, 6] },
  floodlight: { label: "Floodlight", group: "Props", w: fixed(LANTERN.across), d: fixed(LANTERN.across), h: [2.6, 5.5, 8] },
};

export const isBuilding = (kind: ItemKind) => ITEMS[kind].group === "Buildings";
/** Hides people without stopping them or bullets. */
export const isFoliage = (kind: ItemKind) => ITEMS[kind].group === "Foliage";
export const isTree = (kind: ItemKind) => ITEMS[kind].d[2] === 0.4 && ITEMS[kind].group === "Trees and rocks";

export const usualItem = (kind: ItemKind, x: number, z: number, turn: Turn = 0): MapItem => ({
  kind, x, z, turn, w: ITEMS[kind].w[1], d: ITEMS[kind].d[1], h: ITEMS[kind].h[1],
  ...(kind === "supply" ? { kit: "turret" as const } : {}),
});

/** Size on the map after turning. */
export const footprint = ({ w, d, turn }: Pick<MapItem, "w" | "d" | "turn">): { w: number; d: number } =>
  turn % 2 ? { w: d, d: w } : { w, d };

const onFloor = ({ x, y, z }: MapItem) => (y === undefined ? { x, z } : { x, y, z });

export const plantsOf = (items: readonly MapItem[]): Foliage[] =>
  items.filter((i) => isFoliage(i.kind)).map((i) => ({ kind: i.kind as Foliage["kind"], ...onFloor(i), rx: footprint(i).w / 2, rz: footprint(i).d / 2, h: i.h }));

export const cratesOf = (items: readonly MapItem[]): Crate[] =>
  items.flatMap((i) => (i.kind === "supply" && i.kit ? [{ ...onFloor(i), kit: i.kit }] : []));

type Ground = (x: number, z: number) => number;

/** Rocks go this far into the ground, so slopes never expose their undersides. */
const SUNK = 0.8;
export const BURIED = 0.15;
/** How thick the posts of lamps are. */
const POST = 0.14;

/** The solids an item is made of. Roads and foliage have none. */
export function itemBoxes(item: MapItem, ground: Ground): Box[] {
  const { kind, x, z, h } = item;
  const { w, d } = footprint(item);
  const box = (solid: BoxKind, base: number, height: number, look?: Look): Box => ({
    x, y: base + height / 2, z, hx: w / 2, hy: height / 2, hz: d / 2, kind: solid, look,
  });
  switch (kind) {
    case "road":
    case "bush":
    case "grass":
      return [];
    case "house":
      return buildingBoxes(item, ground(x, z) - BURIED, "wall");
    case "hut":
      return buildingBoxes(item, ground(x, z) - BURIED, "metal");
    case "cabin":
      return buildingBoxes(item, ground(x, z) - BURIED, "wall", "timber");
    case "block":
      return buildingBoxes(item, ground(x, z) - BURIED, "wall", "concrete");
    case "rock":
      return [box("rock", ground(x, z) - SUNK, h + SUNK)];
    case "wall":
    case "brickwall":
    case "fence":
    case "sandbags": {
      // On a slope, reach down to the lowest point so there is no gap underneath.
      const middle = ground(x, z);
      let low = middle;
      for (let t = -1; t <= 1; t += 0.25) low = Math.min(low, ground(x + (t * w) / 2, z + (t * d) / 2));
      const solid = ({ wall: "wall", brickwall: "brick", fence: "fence", sandbags: "sandbag" } as const)[kind];
      return [box(solid, low - BURIED, h + middle - low)];
    }
    case "crate":
    case "barrel":
    case "supply":
      return [box(kind, ground(x, z) - BURIED, h)];
    case "lamp":
    case "floodlight": {
      const base = ground(x, z) - BURIED;
      return [{ ...box("metal", base, h), hx: POST / 2, hz: POST / 2 }, box("glass", base + h, LANTERN.high)];
    }
    default:
      return [box("trunk", ground(x, z) - BURIED, h, kind)];
  }
}

const THICK = 0.3;
const DOOR = 2;
const WINDOW = 1.4;
const SILL = 1.15;
const HEAD = 2.1;
export const STOREY = 3.2;
const SIDES = ["s", "e", "n", "w"] as const;
const PANE = 0.03;
type Put = (offset: number, length: number, from: number, to: number, glass?: boolean) => void;

function buildingBoxes(item: MapItem, base: number, kind: BoxKind, look?: Look): Box[] {
  const { x: cx, z: cz, turn, h: storeys } = item;
  const { w, d } = footprint(item);
  const out: Box[] = [];
  const add = (solid: BoxKind, x: number, z: number, bw: number, bd: number, y0: number, y1: number, surface?: Look) =>
    out.push({ x, y: base + (y0 + y1) / 2, z, hx: bw / 2, hy: (y1 - y0) / 2, hz: bd / 2, kind: solid, look: surface, foot: base });

  const cover = kind === "wall" ? "tiles" : undefined;
  const small = storeys === 1 && Math.max(w, d) < 10;
  for (const side of ["n", "s", "e", "w"] as const) {
    const alongX = side === "n" || side === "s";
    const length = alongX ? w : d - THICK * 2;
    const fixed = (side === "n" || side === "w" ? -1 : 1) * ((alongX ? d : w) / 2 - THICK / 2);
    const put: Put = (offset, len, y0, y1, glass) => {
      const [x, z] = alongX ? [cx + offset, cz + fixed] : [cx + fixed, cz + offset];
      const thick = glass ? PANE : THICK;
      add(glass ? "glass" : kind, x, z, alongX ? len : thick, alongX ? thick : len, y0, y1, glass ? undefined : look);
    };
    if (small) smallSide(put, length, side === SIDES[turn]);
    else tallSide(put, length, side === SIDES[turn], storeys);
  }
  if (small) {
    add("roof", cx, cz, w + 0.5, d + 0.5, 3, 3.2, cover);
    return out;
  }

  const inner = { w: w - THICK * 2, d: d - THICK * 2 };
  // Floors span up to 4.8 m, so wide ones need pillars.
  const columns = Math.min(inner.w, inner.d) > 7.4 ? [Math.ceil(inner.w / 4.5) - 1, Math.ceil(inner.d / 4.5) - 1] : [0, 0];
  for (let s = 0; s < storeys; s++) {
    const floor = s * STOREY;
    for (let i = 1; i <= columns[0]; i++) {
      for (let k = 1; k <= columns[1]; k++) {
        const x = cx - inner.w / 2 + (i * inner.w) / (columns[0] + 1);
        const z = cz - inner.d / 2 + (k * inner.d) / (columns[1] + 1);
        add(kind, x, z, 0.4, 0.4, floor, floor + STOREY - 0.2, look);
      }
    }
    add("roof", cx, cz, inner.w, inner.d, floor + STOREY - 0.2, floor + STOREY, look === "concrete" ? "slab" : s === storeys - 1 ? cover : undefined);
  }
  return out;
}

/** One gap in the middle: the door, or a window. */
function smallSide(put: Put, length: number, door: boolean): void {
  const top = 3;
  const gap = door ? DOOR : WINDOW;
  const flank = (length - gap) / 2;
  put(-(gap + flank) / 2, flank, 0, top);
  put((gap + flank) / 2, flank, 0, top);
  put(0, gap, door ? 2.35 : HEAD, top);
  if (door) return;
  put(0, gap, 0, SILL);
  put(0, gap, SILL, HEAD, true);
}

/** A row of windows on every storey, with one wide strip of wall between storeys. */
function tallSide(put: Put, length: number, door: boolean, storeys: number): void {
  let bays = Math.max(1, Math.floor(length / 4.5));
  // An odd number puts the door in the middle.
  if (door && bays % 2 === 0) bays--;
  const bay = length / bays;
  const entry = door ? Math.floor(bays / 2) : -1;
  const gaps = Array.from({ length: bays }, (_, i) => (i + 0.5) * bay - length / 2);
  for (let s = 0; s < storeys; s++) {
    const floor = s * STOREY;
    const low = s === 0 ? 0 : SILL;
    let from = -length / 2;
    gaps.forEach((middle, i) => {
      const half = s === 0 && i === entry ? DOOR / 2 : WINDOW / 2;
      const edge = middle - half;
      put((from + edge) / 2, edge - from, floor + low, floor + HEAD);
      if (s === 0 && i !== entry) put(middle, WINDOW, 0, SILL);
      if (s > 0 || i !== entry) put(middle, WINDOW, floor + SILL, floor + HEAD, true);
      from = middle + half;
    });
    put((from + length / 2) / 2, length / 2 - from, floor + low, floor + HEAD);
    const top = s === storeys - 1 ? floor + STOREY + 0.5 : floor + STOREY + SILL;
    put(0, length, floor + HEAD, top);
  }
}
