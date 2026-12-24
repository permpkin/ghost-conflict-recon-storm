import type { Walk } from "./level";
import { MinHeap, type Nav, type Point, type Waypoint } from "./nav";

/** Highest step between neighbouring places, in centimetres. A little more than when they were worked out, for rounding. */
const CLIMB = 51;
/** Places within this height of somebody, in centimetres, are on the same floor. */
const FLOOR = 150;
/** Looking a little too hard toward the goal finds a way much sooner, and hardly ever a longer one. Harder still far away. */
const EAGER = 1.15;
const EAGER_FAR = 1.6;
const FAR = 40;
const AROUND = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]] as const;

/**
 * Finds ways through a level, whose floors can lie above each other. The places to walk come with the level, worked
 * out from where the squad starts, so each can be reached from every other.
 */
export class LevelNav implements Nav {
  private readonly half: number;
  /** Number of the first place in each square, with one more at the end. */
  private readonly first: Uint32Array;
  /** The square each place is in. */
  private readonly square: Uint32Array;
  private readonly cost: Float32Array;
  private readonly from: Int32Array;
  private readonly stamp: Uint32Array;
  private readonly closed: Uint32Array;
  private run = 0;

  constructor(private readonly walk: Walk) {
    const { n, cell, counts, heights } = walk;
    this.half = (n * cell) / 2;
    this.first = new Uint32Array(n * n + 1);
    this.square = new Uint32Array(heights.length);
    for (let i = 0; i < n * n; i++) {
      this.first[i + 1] = this.first[i] + counts[i];
      this.square.fill(i, this.first[i], this.first[i + 1]);
    }
    this.cost = new Float32Array(heights.length);
    this.from = new Int32Array(heights.length);
    this.stamp = new Uint32Array(heights.length);
    this.closed = new Uint32Array(heights.length);
  }

  /** A felled tree opens hardly any new ways, so they stay as they were. */
  refresh(): void {}

  /** Levels have no vehicles. */
  setParked(): void {}

  isOpen(x: number, z: number, y?: number): boolean {
    return this.placeIn(this.squareAt(x, z), y, y === undefined ? Infinity : FLOOR) >= 0;
  }

  nearestOpen(p: Point, reach = 6): Required<Point> | null {
    const i = this.nearest(p, reach, p.y);
    return i < 0 ? null : this.settle(p, i);
  }

  reachable(): (p: Point, reach?: number) => boolean {
    return (p, reach) => this.nearestOpen(p, reach) !== null;
  }

  walkable(a: Point, b: Point): boolean {
    const d = Math.hypot(b.x - a.x, b.z - a.z);
    const steps = Math.ceil(d / 0.2);
    let y = a.y === undefined ? undefined : a.y * 100;
    let last = -1;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const square = this.squareAt(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t);
      if (square === last) continue;
      last = square;
      const place = this.placeNear(square, y, y === undefined ? Infinity : CLIMB + 15);
      if (place < 0) return false;
      y = this.walk.heights[place];
    }
    return b.y === undefined || y === undefined || Math.abs(y / 100 - b.y) < 1;
  }

  findPath(a: Point, b: Point): Waypoint[] | null {
    const start = this.nearest(a, 6, a.y);
    const goal = this.nearest(b, 6, b.y, a.y);
    if (start < 0 || goal < 0) return null;
    const end = this.settle(b, goal);
    if (this.walkable(a, end)) return [end];
    const { cost, from, stamp, closed, square, first, walk: { n, cell, heights } } = this;
    const run = ++this.run;
    const [gx, gz] = [square[goal] % n, Math.floor(square[goal] / n)];
    const eager = Math.hypot(b.x - a.x, b.z - a.z) > FAR ? EAGER_FAR : EAGER;
    const estimate = (i: number) => {
      const dx = Math.abs((square[i] % n) - gx);
      const dz = Math.abs(Math.floor(square[i] / n) - gz);
      return (Math.max(dx, dz) + 0.414 * Math.min(dx, dz)) * cell * eager;
    };
    const open = new MinHeap();
    cost[start] = 0;
    from[start] = -1;
    stamp[start] = run;
    open.push(start, estimate(start));
    /** Whether the four straight neighbours are open, in the order of AROUND. */
    const beside = [false, false, false, false];
    for (let cur = open.pop(); cur !== undefined; cur = open.pop()) {
      if (closed[cur] === run) continue;
      if (cur === goal) return this.smooth(a, goal, end);
      closed[cur] = run;
      const [ix, iz] = [square[cur] % n, Math.floor(square[cur] / n)];
      for (let k = 0; k < 8; k++) {
        const [dx, dz] = AROUND[k];
        if (k < 4) beside[k] = false;
        if (ix + dx < 0 || iz + dz < 0 || ix + dx >= n || iz + dz >= n) continue;
        // No cutting corners.
        if (k >= 4 && !(beside[dx > 0 ? 0 : 1] && beside[dz > 0 ? 2 : 3])) continue;
        const to = square[cur] + dx + dz * n;
        if (first[to] === first[to + 1]) continue;
        const next = this.placeNear(to, heights[cur], k < 4 ? CLIMB : CLIMB * 1.4);
        if (next < 0) continue;
        if (k < 4) beside[k] = true;
        if (closed[next] === run) continue;
        const c = cost[cur] + (k < 4 ? cell : cell * 1.414);
        if (stamp[next] === run && c >= cost[next]) continue;
        stamp[next] = run;
        cost[next] = c;
        from[next] = cur;
        open.push(next, c + estimate(next));
      }
    }
    return null;
  }

  private smooth(a: Point, goal: number, end: Required<Point>): Waypoint[] {
    const places: Required<Point>[] = [end];
    for (let i = this.from[goal]; i !== -1; i = this.from[i]) places.push(this.point(i));
    places.reverse();
    const path: Waypoint[] = [];
    let at = a;
    for (let i = 0; i < places.length; i++) {
      while (i + 1 < places.length && this.walkable(at, places[i + 1])) i++;
      at = places[i];
      path.push(at);
    }
    return path;
  }

  private squareAt(x: number, z: number): number {
    const { n, cell } = this.walk;
    const [ix, iz] = [Math.floor((x + this.half) / cell), Math.floor((z + this.half) / cell)];
    return ix < 0 || iz < 0 || ix >= n || iz >= n ? -1 : iz * n + ix;
  }

  private point(i: number): Required<Point> {
    const { n, cell, heights } = this.walk;
    const s = this.square[i];
    return { x: ((s % n) + 0.5) * cell - this.half, y: heights[i] / 100, z: (Math.floor(s / n) + 0.5) * cell - this.half };
  }

  /** A spot itself when it lies in the square of this place, or else the middle of that square. */
  private settle(p: Point, i: number): Required<Point> {
    return this.squareAt(p.x, p.z) === this.square[i] ? { x: p.x, y: this.walk.heights[i] / 100, z: p.z } : this.point(i);
  }

  private placeIn(square: number, y: number | undefined, most: number): number {
    return this.placeNear(square, y === undefined ? undefined : y * 100, most);
  }

  /** The place in a square closest to a height in centimetres, or the highest one. -1 when none is within `most`. */
  private placeNear(square: number, cm: number | undefined, most: number): number {
    if (square < 0) return -1;
    const [from, to] = [this.first[square], this.first[square + 1]];
    if (cm === undefined) return to - 1 < from ? -1 : to - 1;
    let best = -1;
    let gap = most;
    for (let i = from; i < to; i++) {
      const d = Math.abs(this.walk.heights[i] - cm);
      if (d <= gap) [best, gap] = [i, d];
    }
    return best;
  }

  /**
   * The closest place around a spot. With `y` it has to be on that floor, if there is any. `rather` is the floor to
   * pick where nobody said which.
   */
  private nearest(p: Point, reach: number, y: number | undefined, rather?: number): number {
    const found = this.search(p, reach, y ?? rather, y === undefined ? Infinity : FLOOR);
    return found < 0 && y !== undefined ? this.search(p, reach, y, Infinity) : found;
  }

  private search(p: Point, reach: number, y: number | undefined, most: number): number {
    const here = this.placeIn(this.squareAt(p.x, p.z), y, most);
    if (here >= 0) return here;
    const { cell } = this.walk;
    for (let r = 1; r * cell <= reach; r++) {
      let best = -1;
      let bestD = Infinity;
      for (let dz = -r; dz <= r; dz++) {
        for (let dx = -r; dx <= r; dx += Math.abs(dz) === r ? 1 : r * 2) {
          const i = this.placeIn(this.squareAt(p.x + dx * cell, p.z + dz * cell), y, most);
          if (i < 0) continue;
          const d = Math.hypot(dx, dz);
          if (d < bestD) [best, bestD] = [i, d];
        }
      }
      if (best >= 0) return best;
    }
    return -1;
  }
}
