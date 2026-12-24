import { type Level, LEVEL_STEP, type Walk } from "../../shared/level.ts";
import type { Box } from "../../shared/map.ts";

/** Side of a square in metres. */
export const CELL = 0.5;
/** Room that a soldier takes up. */
const RADIUS = 0.35;
const HEIGHT = 1.77;
/**
 * Middles of squares this close to a wall still count, since whoever walks there is pushed aside a little. Any more, and
 * the squares on both sides of a thin wall would count, with a way through it.
 */
const NUDGE = 0.09;
/** Highest step between two squares. */
const CLIMB = 0.5;
const MAX_PLACES = 6_000_000;

type Spot = { x: number; y: number; z: number };

/** Everywhere that can be walked to from the given spots, in squares lined up with the origin. */
export class Reach {
  /** Heights of the places in each square that was looked at, lowest first, by square. */
  private readonly open = new Map<number, number[]>();
  private readonly seen = new Set<string>();
  readonly places: Spot[] = [];

  constructor(private readonly level: Level, private readonly trunks: readonly Box[], from: readonly Spot[]) {
    const queue: [ix: number, iz: number, y: number][] = [];
    const visit = (ix: number, iz: number, near: number, most: number) => {
      const y = this.placesIn(ix, iz).reduce((best, h) => (Math.abs(h - near) < Math.abs(best - near) ? h : best), Infinity);
      const key = `${ix},${iz},${y.toFixed(2)}`;
      if (Math.abs(y - near) > most || this.seen.has(key)) return;
      this.seen.add(key);
      this.places.push({ x: (ix + 0.5) * CELL, y, z: (iz + 0.5) * CELL });
      if (this.places.length > MAX_PLACES) throw new Error("The level is too large to walk");
      queue.push([ix, iz, y]);
    };
    for (const { x, y, z } of from) {
      for (let dz = -3; dz <= 3; dz++) for (let dx = -3; dx <= 3; dx++) visit(Math.floor(x / CELL) + dx, Math.floor(z / CELL) + dz, y, 1);
    }
    for (let next = queue.pop(); next; next = queue.pop()) {
      const [ix, iz, y] = next;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) visit(ix + dx, iz + dz, y, CLIMB);
    }
  }

  private placesIn(ix: number, iz: number): number[] {
    const key = ix * 100_003 + iz;
    const known = this.open.get(key);
    if (known) return known;
    const [x, z] = [(ix + 0.5) * CELL, (iz + 0.5) * CELL];
    const floors: number[] = [];
    this.level.floors.over(x, z, (y) => floors.push(y));
    floors.sort((a, b) => a - b);
    // A floor just above another one hides it.
    const found = floors.filter((y, i) => !(floors[i + 1] < y + 1.2) && this.fits(x, y, z));
    this.open.set(key, found);
    return found;
  }

  private fits(x: number, y: number, z: number): boolean {
    const at = { x, z };
    if (this.level.pushOut(at, RADIUS, y + LEVEL_STEP, y + HEIGHT) > 0.01 || Math.hypot(at.x - x, at.z - z) > NUDGE) return false;
    return !this.trunks.some((b) => Math.abs(b.x - x) < b.hx + RADIUS && Math.abs(b.z - z) < b.hz + RADIUS && b.y - b.hy < y + 1.5 && b.y + b.hy > y + LEVEL_STEP);
  }
}

/** The places as a list by square, for a square area around the origin. */
export function packWalk(places: readonly Spot[], size: number): Walk {
  const n = Math.round(size / CELL);
  const squares = new Map<number, number[]>();
  for (const { x, y, z } of places) {
    const [ix, iz] = [Math.floor(x / CELL + n / 2), Math.floor(z / CELL + n / 2)];
    if (ix < 0 || iz < 0 || ix >= n || iz >= n) continue;
    squares.set(iz * n + ix, [...(squares.get(iz * n + ix) ?? []), Math.round(y * 100)]);
  }
  const order = [...squares].sort((a, b) => a[0] - b[0]);
  const counts = new Uint8Array(n * n);
  for (const [i, list] of order) counts[i] = list.length;
  return { n, cell: CELL, counts, heights: Int16Array.from(order.flatMap(([, list]) => list.sort((a, b) => a - b))) };
}
