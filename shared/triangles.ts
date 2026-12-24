import type { Vec3 } from "./math";

/** Triangles of a level, three corners each, in no particular order. */
export interface Mesh {
  /** x, y and z of each point. */
  points: Float32Array;
  /** Three points for each triangle. */
  corners: Uint32Array;
}

/** A region with sides along the axes. */
export interface Region {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

const LEAF = 6;
/** Points this far outside a triangle still count as on it, so nothing slips through the seam between two. */
const SEAM = 0.002;

/**
 * Some of the triangles of a mesh, sorted into boxes within boxes, so that finding those along a ray or in a place
 * only looks at a few of them.
 */
export class Triangles {
  /** The triangles, ordered so that each box holds a run of them. */
  private readonly order: Uint32Array;
  /** Six numbers a box: its lowest corner, then its highest. */
  private readonly bounds: Float32Array;
  /** For each box, where its triangles start and how many there are. None means it holds two boxes instead. */
  private readonly start: Uint32Array;
  private readonly count: Uint32Array;
  private readonly stack = new Int32Array(128);

  constructor(private readonly mesh: Mesh, chosen: ArrayLike<number>) {
    this.order = Uint32Array.from(chosen);
    const n = this.order.length;
    const most = Math.max(1, n * 2);
    this.bounds = new Float32Array(most * 6);
    this.start = new Uint32Array(most);
    this.count = new Uint32Array(most);
    this.build();
  }

  get size(): number {
    return this.order.length;
  }

  private build(): void {
    const { order, bounds, start, count, mesh: { points, corners } } = this;
    const middle = (t: number, axis: number) =>
      points[corners[t * 3] * 3 + axis] + points[corners[t * 3 + 1] * 3 + axis] + points[corners[t * 3 + 2] * 3 + axis];
    let made = 1;
    const open: [box: number, from: number, to: number, depth: number][] = [[0, 0, order.length, 0]];
    for (let next = open.pop(); next; next = open.pop()) {
      const [box, from, to, depth] = next;
      const at = box * 6;
      bounds.fill(Infinity, at, at + 3).fill(-Infinity, at + 3, at + 6);
      const [low, high] = [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]];
      for (let i = from; i < to; i++) {
        const t = order[i];
        for (let axis = 0; axis < 3; axis++) {
          for (let k = 0; k < 3; k++) {
            const v = points[corners[t * 3 + k] * 3 + axis];
            if (v < bounds[at + axis]) bounds[at + axis] = v;
            if (v > bounds[at + 3 + axis]) bounds[at + 3 + axis] = v;
          }
          const m = middle(t, axis);
          low[axis] = Math.min(low[axis], m);
          high[axis] = Math.max(high[axis], m);
        }
      }
      // The boxes also keep the seam, and the rounding of their own corners.
      for (let axis = 0; axis < 3; axis++) {
        bounds[at + axis] -= SEAM;
        bounds[at + 3 + axis] += SEAM;
      }
      const spread = high.map((v, i) => v - low[i]);
      const axis = spread.indexOf(Math.max(...spread));
      if (to - from <= LEAF || !(spread[axis] > 0)) {
        start[box] = from;
        count[box] = to - from;
        continue;
      }
      const cut = (low[axis] + high[axis]) / 2;
      let split = from;
      for (let i = from; i < to; i++) {
        if (middle(order[i], axis) >= cut) continue;
        [order[i], order[split]] = [order[split], order[i]];
        split++;
      }
      // Lopsided piles would make the search too deep, so those are cut into equal halves.
      if (split === from || split === to || depth > 40) {
        order.subarray(from, to).sort((a, b) => middle(a, axis) - middle(b, axis));
        split = (from + to) >> 1;
      }
      start[box] = made;
      count[box] = 0;
      open.push([made, from, split, depth + 1], [made + 1, split, to, depth + 1]);
      made += 2;
    }
  }

  /** The first triangle along a ray, from either side of it. */
  ray(o: Vec3, d: Vec3, max: number): { t: number; triangle: number } | null {
    const { order, bounds, start, count, stack } = this;
    if (order.length === 0) return null;
    const { points, corners } = this.mesh;
    const [ix, iy, iz] = [1 / d.x, 1 / d.y, 1 / d.z];
    let limit = max;
    let triangle = -1;
    const enter = (box: number): number => {
      const at = box * 6;
      let near = 0;
      let far = limit;
      const x0 = (bounds[at] - o.x) * ix, x1 = (bounds[at + 3] - o.x) * ix;
      // Comparisons with NaN, from a ray along the face of a box, are false and leave the range as it is.
      if (x0 < x1) { if (x0 > near) near = x0; if (x1 < far) far = x1; } else { if (x1 > near) near = x1; if (x0 < far) far = x0; }
      const y0 = (bounds[at + 1] - o.y) * iy, y1 = (bounds[at + 4] - o.y) * iy;
      if (y0 < y1) { if (y0 > near) near = y0; if (y1 < far) far = y1; } else { if (y1 > near) near = y1; if (y0 < far) far = y0; }
      const z0 = (bounds[at + 2] - o.z) * iz, z1 = (bounds[at + 5] - o.z) * iz;
      if (z0 < z1) { if (z0 > near) near = z0; if (z1 < far) far = z1; } else { if (z1 > near) near = z1; if (z0 < far) far = z0; }
      return near <= far ? near : Infinity;
    };
    let depth = 0;
    if (enter(0) === Infinity) return null;
    stack[depth++] = 0;
    while (depth > 0) {
      const box = stack[--depth];
      if (count[box] === 0) {
        const [a, b] = [start[box], start[box] + 1];
        const [ta, tb] = [enter(a), enter(b)];
        // The nearer one goes on top.
        if (ta <= tb) {
          if (tb < limit) stack[depth++] = b;
          if (ta < limit) stack[depth++] = a;
        } else {
          if (ta < limit) stack[depth++] = a;
          if (tb < limit) stack[depth++] = b;
        }
        continue;
      }
      for (let i = start[box]; i < start[box] + count[box]; i++) {
        const t = order[i] * 3;
        const a = corners[t] * 3, b = corners[t + 1] * 3, c = corners[t + 2] * 3;
        const ax = points[a], ay = points[a + 1], az = points[a + 2];
        const ux = points[b] - ax, uy = points[b + 1] - ay, uz = points[b + 2] - az;
        const vx = points[c] - ax, vy = points[c + 1] - ay, vz = points[c + 2] - az;
        const px = d.y * vz - d.z * vy, py = d.z * vx - d.x * vz, pz = d.x * vy - d.y * vx;
        const det = ux * px + uy * py + uz * pz;
        if (Math.abs(det) < 1e-9) continue;
        const sx = o.x - ax, sy = o.y - ay, sz = o.z - az;
        const u = (sx * px + sy * py + sz * pz) / det;
        if (u < -1e-4 || u > 1.0001) continue;
        const qx = sy * uz - sz * uy, qy = sz * ux - sx * uz, qz = sx * uy - sy * ux;
        const v = (d.x * qx + d.y * qy + d.z * qz) / det;
        if (v < -1e-4 || u + v > 1.0001) continue;
        const along = (vx * qx + vy * qy + vz * qz) / det;
        if (along < 0 || along >= limit) continue;
        limit = along;
        triangle = order[i];
      }
    }
    return triangle < 0 ? null : { t: limit, triangle };
  }

  /** Offer every triangle whose own bounds touch a region. Some others just outside it may come along. */
  within(r: Region, meet: (triangle: number) => void): void {
    const { order, bounds, start, count, stack } = this;
    if (order.length === 0) return;
    const apart = (box: number) => {
      const at = box * 6;
      return bounds[at] > r.maxX || bounds[at + 3] < r.minX || bounds[at + 1] > r.maxY || bounds[at + 4] < r.minY ||
        bounds[at + 2] > r.maxZ || bounds[at + 5] < r.minZ;
    };
    let depth = 0;
    stack[depth++] = 0;
    while (depth > 0) {
      const box = stack[--depth];
      if (apart(box)) continue;
      if (count[box] === 0) {
        stack[depth++] = start[box] + 1;
        stack[depth++] = start[box];
        continue;
      }
      for (let i = start[box]; i < start[box] + count[box]; i++) meet(order[i]);
    }
  }

  /** Offer the height and number of every triangle straight above or below a spot. */
  over(x: number, z: number, meet: (y: number, triangle: number) => void): void {
    const { points, corners } = this.mesh;
    this.within({ minX: x, maxX: x, minZ: z, maxZ: z, minY: -Infinity, maxY: Infinity }, (t) => {
      const a = corners[t * 3] * 3, b = corners[t * 3 + 1] * 3, c = corners[t * 3 + 2] * 3;
      const ux = points[b] - points[a], uz = points[b + 2] - points[a + 2];
      const vx = points[c] - points[a], vz = points[c + 2] - points[a + 2];
      const area = ux * vz - uz * vx;
      if (Math.abs(area) < 1e-9) return;
      const px = x - points[a], pz = z - points[a + 2];
      const u = (px * vz - pz * vx) / area;
      const v = (ux * pz - uz * px) / area;
      // The margin is a length, so it shrinks as the triangle grows.
      const slack = SEAM / Math.sqrt(Math.abs(area));
      if (u < -slack || v < -slack || u + v > 1 + slack) return;
      meet(points[a + 1] + (points[b + 1] - points[a + 1]) * u + (points[c + 1] - points[a + 1]) * v, t);
    });
  }

  /** The corners of the part of a triangle between two heights, as x, y, z in turn. */
  slice(t: number, low: number, high: number): number[] {
    const { points, corners } = this.mesh;
    const whole: number[] = [];
    for (let k = 0; k < 3; k++) {
      const at = corners[t * 3 + k] * 3;
      whole.push(points[at], points[at + 1], points[at + 2]);
    }
    return cut(cut(whole, 1, low, 1), 1, high, -1);
  }
}

/** The part of a polygon on one side of a plane across an axis. `side` is 1 to keep what is above `at`, -1 for below. */
export function cut(polygon: readonly number[], axis: 0 | 1 | 2, at: number, side: 1 | -1): number[] {
  const out: number[] = [];
  const n = polygon.length;
  for (let i = 0; i < n; i += 3) {
    const j = (i + 3) % n;
    const a = (polygon[i + axis] - at) * side;
    const b = (polygon[j + axis] - at) * side;
    if (a >= 0) out.push(polygon[i], polygon[i + 1], polygon[i + 2]);
    if ((a < 0 && b > 0) || (a > 0 && b < 0)) {
      const t = a / (a - b);
      for (let k = 0; k < 3; k++) out.push(polygon[i + k] + (polygon[j + k] - polygon[i + k]) * t);
    }
  }
  return out;
}
