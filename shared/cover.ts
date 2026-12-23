import type { GameMap } from "./map";
import { clamp } from "./math";
import { type Body, BODY_RADIUS, DT } from "./soldier";

/** How far from a solid a crouched soldier starts being drawn in. */
const REACH = 0.65;
/** Shorter things than this don't hide a crouched body. */
const MIN_HEIGHT = 0.7;
const PULL_SPEED = 1.3;
/** A crouched soldier tucked into cover takes up less room, so they really do sit against it. */
const TUCKED_RADIUS = 0.24;

export interface Cover {
  /** Free space between the soldier and the solid. */
  gap: number;
  /** Unit direction toward it. */
  x: number;
  z: number;
}

export const bodyRadius = (b: { coverX: number; coverZ: number }) =>
  BODY_RADIUS + (TUCKED_RADIUS - BODY_RADIUS) * Math.min(1, Math.hypot(b.coverX, b.coverZ));

export function nearestCover(map: GameMap, b: Body): Cover | null {
  let best: Cover | null = null;
  for (const box of map.boxes) {
    if (box.y + box.hy < b.y + MIN_HEIGHT || box.y - box.hy > b.y + 0.4) continue;
    const dx = box.x + clamp(b.x - box.x, -box.hx, box.hx) - b.x;
    const dz = box.z + clamp(b.z - box.z, -box.hz, box.hz) - b.z;
    const d = Math.hypot(dx, dz);
    const gap = d - TUCKED_RADIUS;
    if (d > 1e-4 && gap < REACH && (!best || gap < best.gap)) best = { gap, x: dx / d, z: dz / d };
  }
  return best;
}

/**
 * Draw a crouched soldier gently against nearby cover. `moveX` and `moveZ` are where they are trying
 * to go, in world space: moving away lets go at once.
 */
export function stepCover(map: GameMap, b: Body, crouched: boolean, moveX: number, moveZ: number): void {
  const cover = crouched ? nearestCover(map, b) : null;
  const held = cover && moveX * cover.x + moveZ * cover.z > -0.3 ? cover : null;
  const ease = 1 - Math.exp(-9 * DT);
  b.coverX += ((held?.x ?? 0) - b.coverX) * ease;
  b.coverZ += ((held?.z ?? 0) - b.coverZ) * ease;
  if (held) {
    const pull = Math.min(Math.max(0, held.gap), PULL_SPEED * DT);
    b.x += held.x * pull;
    b.z += held.z * pull;
  } else if (Math.hypot(b.coverX, b.coverZ) < 0.01) {
    b.coverX = b.coverZ = 0;
  }
}
