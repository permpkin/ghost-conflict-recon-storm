import type { CoverSolid } from "./cover";
import type { Level } from "./level";
import { type GameMap, MAX_WADE, standingHeight, STEP_HEIGHT, terrainHeight, waterDepth } from "./map";
import type { Vec3 } from "./math";
import { solidsAround } from "./solids";

/** Highest and deepest thing a soldier gets over in one go. */
export const VAULT_TOP = 1.3;
const VAULT_DEPTH = 1.4;
/** How close to it they must be, from the middle of the body, before their feet leave the ground. */
export const VAULT_REACH = 0.85;
/** Where they come down, past the far side. */
const LANDING = 0.5;
/** Room for the body: to either side of the middle, ahead of it, and above the top while going over. */
const HALF_WIDTH = 0.25;
const RADIUS = 0.35;
const HEADROOM = 1.1;
const DEEPEST_DROP = 1.6;
const HIGHEST_RISE = 0.6;
/** How squarely they must be heading at it: the cosine of the angle. */
const SQUARE = 0.8;

export interface Vault {
  /** Unit direction across, square to the side of the obstacle. */
  nx: number;
  nz: number;
  /** Height of the top in the world. */
  top: number;
  /** From here to the near side, and to the landing. */
  gap: number;
  length: number;
  land: Vec3;
}

/** What someone at `at`, moving toward (`dx`, `dz`), could vault over. */
export function findVault(
  map: GameMap, at: Vec3, dx: number, dz: number, vehicles: readonly CoverSolid[] = [], reach = VAULT_REACH, highest = VAULT_TOP,
): Vault | null {
  const { level } = map;
  const wall = level && overWall(map, level, at, dx, dz, reach, highest);
  if (wall) return wall;
  const alongX = Math.abs(dx) > Math.abs(dz);
  const sign = Math.sign(alongX ? dx : dz);
  if (Math.max(Math.abs(dx), Math.abs(dz)) < SQUARE * Math.hypot(dx, dz) || sign === 0) return null;
  const [nx, nz] = alongX ? [sign, 0] : [0, sign];

  const lane: { from: number; to: number; low: number; high: number }[] = [];
  const furthest = reach + VAULT_DEPTH + LANDING + RADIUS;
  for (const b of solidsAround(map, at.x, at.z, furthest)) {
    const [far, wide, hf, hw] = alongX ? [(b.x - at.x) * sign, b.z - at.z, b.hx, b.hz] : [(b.z - at.z) * sign, b.x - at.x, b.hz, b.hx];
    if (Math.abs(wide) >= hw + HALF_WIDTH || far + hf <= 0 || far - hf > furthest || b.y + b.hy <= at.y + STEP_HEIGHT) continue;
    lane.push({ from: far - hf, to: far + hf, low: b.y - b.hy, high: b.y + b.hy });
  }
  const way = wayAcross(lane, at.y, reach, highest);
  if (!way) return null;
  const { gap, top, length } = way;
  const [x, z] = [at.x + nx * length, at.z + nz * length];
  const edge = map.size / 2 - 4;
  if (Math.abs(x) > edge || Math.abs(z) > edge || waterDepth(map, x, z) > MAX_WADE - 0.15) return null;
  const y = standingHeight(map, x, z, at.y);
  if (at.y - y > DEEPEST_DROP || terrainHeight(map, x, z, at.y) - at.y > HIGHEST_RISE) return null;
  if (level && !isWayOpen(level, at, way, nx, nz, { x, y, z })) return null;
  for (let d = gap; d <= length; d += 0.4) if (vehicles.some((v) => isInside(v, at.x + nx * d, at.z + nz * d))) return null;
  if (vehicles.some((v) => isInside(v, x, z))) return null;
  return { nx, nz, top, gap, length, land: { x, y, z } };
}

/** Something ahead: where it starts and ends, and how low and high it reaches. */
interface Block {
  from: number;
  to: number;
  low: number;
  high: number;
}

/** How to get across the first thing ahead, if it is low and thin enough. */
function wayAcross(lane: Block[], y: number, reach: number, highest: number): Pick<Vault, "gap" | "top" | "length"> | null {
  lane.sort((a, b) => a.from - b.from);
  const inWay = lane.filter((s) => s.low < y + highest);
  const first = inWay[0];
  if (!first || first.from > reach) return null;
  let { to, high: top } = first;
  for (const s of inWay) {
    // Too close behind to land in between, so it has to be crossed as well.
    if (s.from >= to + LANDING + RADIUS) break;
    to = Math.max(to, s.to);
    top = Math.max(top, s.high);
  }
  const length = to + LANDING;
  if (top - y > highest || to - first.from > VAULT_DEPTH) return null;
  if (lane.some((s) => s.high > top && s.low < top + HEADROOM && s.from < length + RADIUS)) return null;
  return { gap: first.from, top, length };
}

/** Whether a level's own walls leave room to get over something that was put there, to where people are meant to be. */
function isWayOpen(level: Level, at: Vec3, { length, top }: Pick<Vault, "length" | "top">, nx: number, nz: number, land: Vec3): boolean {
  return level.placeAt(land.x, land.z, land.y, 0.5) !== null && level.lane(at, nx, nz, length + RADIUS, HALF_WIDTH, at.y + STEP_HEIGHT, top + HEADROOM).length === 0;
}

/** The same on levels, whose walls can face any way. */
function overWall(map: GameMap, level: Level, at: Vec3, dx: number, dz: number, reach: number, highest: number): Vault | null {
  const speed = Math.hypot(dx, dz);
  if (speed === 0) return null;
  const go = { x: dx / speed, y: 0, z: dz / speed };
  const wall = level.walls.ray({ x: at.x, y: at.y + STEP_HEIGHT + 0.1, z: at.z }, go, reach / SQUARE);
  if (!wall) return null;
  const n = level.normal(wall.triangle);
  const flat = Math.hypot(n.x, n.z);
  const square = flat > 0.5 ? (n.x * go.x + n.z * go.z) / flat : 0;
  if (Math.abs(square) < SQUARE) return null;
  const side = Math.sign(square) / flat;
  const [nx, nz] = [n.x * side, n.z * side];
  const low = at.y + STEP_HEIGHT;
  const lane = level.lane(at, nx, nz, reach + VAULT_DEPTH + LANDING + RADIUS, HALF_WIDTH, low, at.y + highest + HEADROOM + 0.1);
  const way = wayAcross(lane, at.y, reach, highest);
  if (!way) return null;
  const [x, z] = [at.x + nx * way.length, at.z + nz * way.length];
  // Only to where people are meant to be, or they could climb out of the level.
  const y = terrainHeight(map, x, z, at.y);
  if (level.placeAt(x, z, y, 0.5) === null || at.y - y > DEEPEST_DROP || y - at.y > HIGHEST_RISE) return null;
  return { nx, nz, ...way, land: { x, y, z } };
}

function isInside(v: CoverSolid, x: number, z: number): boolean {
  const [dx, dz] = [x - v.x, z - v.z];
  return Math.abs(dx * v.cos - dz * v.sin) < v.hx + RADIUS && Math.abs(dx * v.sin + dz * v.cos) < v.hz + RADIUS;
}

/** Whether something no higher than `top` is under a soldier who is going over it, or just ahead. */
export function isOver(map: GameMap, b: { x: number; y: number; z: number; vx: number; vz: number }, top: number, floor: number): boolean {
  const speed = Math.hypot(b.vx, b.vz) || 1;
  if (map.level && map.level.lane(b, b.vx / speed, b.vz / speed, 0.35, 0.1, floor + STEP_HEIGHT, top + 0.02).length > 0) return true;
  const [x, z] = [b.x + (b.vx / speed) * 0.3, b.z + (b.vz / speed) * 0.3];
  return solidsAround(map, b.x, b.z, 0.5).some((s) => {
    if (s.y + s.hy > top + 0.02 || s.y + s.hy < floor + STEP_HEIGHT) return false;
    const under = (px: number, pz: number) => Math.abs(px - s.x) < s.hx + 0.05 && Math.abs(pz - s.z) < s.hz + 0.05;
    return under(b.x, b.z) || under(x, z);
  });
}
