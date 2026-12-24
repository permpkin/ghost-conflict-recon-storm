import type { Box, GameMap } from "./map";
import type { Vec3 } from "./math";

/** Side of a tile in metres. */
const TILE = 8;
/** With fewer solids than this, looking at all of them is quicker than sorting them into tiles. */
const FEW = 48;

/** A map's solids sorted into square tiles, so that finding those near a place takes no longer on a large map. */
interface Tiles {
  /** Tiles per side. Whatever lies past the edge of the map counts as in the outermost ones. */
  n: number;
  half: number;
  /** Positions in the map's list, in order. */
  lists: (number[] | undefined)[];
}

/** By list of solids. Those lists are replaced when something breaks and never changed. */
const known = new WeakMap<readonly Box[], Tiles>();

const tileAt = ({ n, half }: Tiles, v: number) => Math.min(n - 1, Math.max(0, Math.floor((v + half) / TILE)));

function tilesOf(map: GameMap): Tiles {
  let tiles = known.get(map.boxes);
  if (tiles) return tiles;
  const n = Math.ceil(map.size / TILE);
  tiles = { n, half: map.size / 2, lists: new Array(n * n) };
  for (let i = 0; i < map.boxes.length; i++) {
    const b = map.boxes[i];
    const [x0, x1] = [tileAt(tiles, b.x - b.hx), tileAt(tiles, b.x + b.hx)];
    const [z0, z1] = [tileAt(tiles, b.z - b.hz), tileAt(tiles, b.z + b.hz)];
    for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) (tiles.lists[z * n + x] ??= []).push(i);
  }
  known.set(map.boxes, tiles);
  return tiles;
}

/** Every solid within `reach` of a spot along both axes, and some a little further away. Same order as `map.boxes`. */
export function solidsAround(map: GameMap, x: number, z: number, reach: number): readonly Box[] {
  const { boxes } = map;
  if (boxes.length < FEW) return boxes;
  const tiles = tilesOf(map);
  const [x0, x1] = [tileAt(tiles, x - reach), tileAt(tiles, x + reach)];
  const [z0, z1] = [tileAt(tiles, z - reach), tileAt(tiles, z + reach)];
  const found: number[] = [];
  for (let iz = z0; iz <= z1; iz++) {
    for (let ix = x0; ix <= x1; ix++) {
      const list = tiles.lists[iz * tiles.n + ix];
      if (list) for (const i of list) found.push(i);
    }
  }
  if (x0 !== x1 || z0 !== z1) found.sort((a, b) => a - b);
  const out: Box[] = [];
  for (let k = 0; k < found.length; k++) if (k === 0 || found[k] !== found[k - 1]) out.push(boxes[found[k]]);
  return out;
}

/**
 * Offer the solids along a ray, nearest tiles first. `meet` returns how much of the ray is still of interest, so
 * shortening it on a hit ends the search early. The same solid may be offered more than once.
 */
export function solidsAlong(map: GameMap, o: Vec3, d: Vec3, max: number, meet: (b: Box) => number): void {
  const { boxes } = map;
  let limit = max;
  if (boxes.length < FEW) {
    for (const b of boxes) if ((limit = meet(b)) <= 0) return;
    return;
  }
  const tiles = tilesOf(map);
  const { n, half, lists } = tiles;
  let [ix, iz] = [Math.floor((o.x + half) / TILE), Math.floor((o.z + half) / TILE)];
  const [stepX, stepZ] = [Math.sign(d.x), Math.sign(d.z)];
  /** Distance along the ray at which it enters the next tile, on each axis. */
  const next = (at: number, from: number, dir: number) =>
    Math.abs(dir) < 1e-9 ? Infinity : ((at + (dir > 0 ? 1 : 0)) * TILE - half - from) / dir;
  let [nextX, nextZ] = [next(ix, o.x, d.x), next(iz, o.z, d.z)];
  const inside = (i: number) => Math.min(n - 1, Math.max(0, i));
  for (let last = -1, entered = 0; entered <= limit; ) {
    const tile = inside(iz) * n + inside(ix);
    const list = tile === last ? undefined : lists[tile];
    if (list) for (const i of list) if ((limit = meet(boxes[i])) <= 0) return;
    last = tile;
    if (nextX < nextZ) {
      entered = nextX;
      nextX = next((ix += stepX), o.x, d.x);
    } else {
      entered = nextZ;
      nextZ = next((iz += stepZ), o.z, d.z);
    }
  }
}
