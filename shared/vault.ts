import type { CoverSolid } from "./cover";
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
  lane.sort((a, b) => a.from - b.from);
  const inWay = lane.filter((s) => s.low < at.y + highest);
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
  if (top - at.y > highest || to - first.from > VAULT_DEPTH) return null;
  if (lane.some((s) => s.high > top && s.low < top + HEADROOM && s.from < length + RADIUS)) return null;

  const [x, z] = [at.x + nx * length, at.z + nz * length];
  const edge = map.size / 2 - 4;
  if (Math.abs(x) > edge || Math.abs(z) > edge || waterDepth(map, x, z) > MAX_WADE - 0.15) return null;
  const y = standingHeight(map, x, z, at.y);
  if (at.y - y > DEEPEST_DROP || terrainHeight(map, x, z) - at.y > HIGHEST_RISE) return null;
  for (let d = first.from; d <= length; d += 0.4) if (vehicles.some((v) => isInside(v, at.x + nx * d, at.z + nz * d))) return null;
  if (vehicles.some((v) => isInside(v, x, z))) return null;
  return { nx, nz, top, gap: first.from, length, land: { x, y, z } };
}

function isInside(v: CoverSolid, x: number, z: number): boolean {
  const [dx, dz] = [x - v.x, z - v.z];
  return Math.abs(dx * v.cos - dz * v.sin) < v.hx + RADIUS && Math.abs(dx * v.sin + dz * v.cos) < v.hz + RADIUS;
}

/** Whether something no higher than `top` is under a soldier who is going over it, or just ahead. */
export function isOver(map: GameMap, b: { x: number; y: number; z: number; vx: number; vz: number }, top: number, floor: number): boolean {
  const speed = Math.hypot(b.vx, b.vz) || 1;
  const [x, z] = [b.x + (b.vx / speed) * 0.3, b.z + (b.vz / speed) * 0.3];
  return solidsAround(map, b.x, b.z, 0.5).some((s) => {
    if (s.y + s.hy > top + 0.02 || s.y + s.hy < floor + STEP_HEIGHT) return false;
    const under = (px: number, pz: number) => Math.abs(px - s.x) < s.hx + 0.05 && Math.abs(pz - s.z) < s.hz + 0.05;
    return under(b.x, b.z) || under(x, z);
  });
}
