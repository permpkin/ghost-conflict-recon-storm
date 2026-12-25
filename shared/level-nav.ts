import type { Walk } from "./level";
import type { GameMap } from "./map";
import type { Area } from "./scenery";
import { MinHeap, type Nav, type Point, type Waypoint } from "./nav";

/** Highest step between neighbouring places, in centimetres. A little more than when they were worked out, for rounding. */
const CLIMB = 51;
/** Places within this height of somebody, in centimetres, are on the same floor. */
const FLOOR = 150;
/** Looking a little too hard toward the goal finds a way much sooner, and hardly ever a longer one. Harder still far away. */
const EAGER = 1.15;
const EAGER_FAR = 1.6;
const FAR = 40;
/** Things lower than this don't stop anyone, and neither do those that hang higher than the second number, in metres. */
const [LOW, HIGH] = [0.35, 1.75];
/** Clearance that people need. Anyone who asks for more is driving. */
const ON_FOOT = 0.42;
/** Highest step between places that a wheel can take, in centimetres. */
const WHEEL_CLIMB = 25;
/** How far from a road drivers look for the place on it that is closest to where they should go, in metres. */
const OFF_ROAD = 60;
/** Why a place is closed for now. */
const Shut = { Tight: 1, Solid: 2, Parked: 4 } as const;
const AROUND = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]] as const;

/** Places too tight for vehicles, which stay the same for a level. */
const narrow = new WeakMap<Walk, Uint8Array>();

const grown = (a: Area, by: number): Area => ({ minX: a.minX - by, maxX: a.maxX + by, minZ: a.minZ - by, maxZ: a.maxZ + by });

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
  /** Flags from `Shut` for each place. */
  private readonly shut: Uint8Array;
  private readonly parked: number[] = [];
  /** Whether anything closes places now. */
  private solid = false;

  constructor(
    private readonly walk: Walk,
    /** Where to find what was put on the level later on. Its own walls and trees are in the places already. */
    private readonly map: Pick<GameMap, "boxes"> | null = null,
    /** Clearance to keep from solids, in metres. */
    private readonly pad = ON_FOOT,
  ) {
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
    this.shut = new Uint8Array(heights.length);
    if (pad > ON_FOOT) this.shut.set(this.tight(pad));
    this.refresh({ minX: -this.half, maxX: this.half, minZ: -this.half, maxZ: this.half });
  }

  /** Close every place that is too near a wall or a drop for something this wide. */
  private tight(room: number): Uint8Array {
    let found = narrow.get(this.walk);
    if (found) return found;
    const { n, cell, heights } = this.walk;
    found = new Uint8Array(heights.length);
    const gap = new Float32Array(heights.length).fill(Infinity);
    const beside = (i: number, k: number) => {
      const s = this.square[i];
      const [x, z] = [(s % n) + AROUND[k][0], Math.floor(s / n) + AROUND[k][1]];
      return x < 0 || z < 0 || x >= n || z >= n ? -1 : this.placeNear(z * n + x, heights[i], k < 4 ? WHEEL_CLIMB : WHEEL_CLIMB * 1.4);
    };
    let edge: number[] = [];
    for (let i = 0; i < heights.length; i++) {
      if ([0, 1, 2, 3].every((k) => beside(i, k) >= 0)) continue;
      gap[i] = 0;
      edge.push(i);
    }
    // A place at the edge already has room for a person.
    const wanted = room - ON_FOOT;
    while (edge.length > 0) {
      const next: number[] = [];
      for (const i of edge) {
        found[i] = Shut.Tight;
        for (let k = 0; k < 8; k++) {
          const to = beside(i, k);
          const d = gap[i] + (k < 4 ? cell : cell * 1.414);
          if (to < 0 || d >= wanted || d >= gap[to]) continue;
          gap[to] = d;
          next.push(to);
        }
      }
      edge = next;
    }
    narrow.set(this.walk, found);
    return found;
  }

  /** The squares from one corner to another, as far as they are on the level. */
  private squaresIn({ minX, maxX, minZ, maxZ }: Area): number[] {
    const { n, cell } = this.walk;
    const at = (v: number) => Math.min(n - 1, Math.max(0, Math.floor((v + this.half) / cell)));
    const out: number[] = [];
    if (maxX < -this.half || minX > this.half || maxZ < -this.half || minZ > this.half) return out;
    for (let z = at(minZ); z <= at(maxZ); z++) for (let x = at(minX); x <= at(maxX); x++) out.push(z * n + x);
    return out;
  }

  /** A felled tree opens hardly any new ways, so only what was put on the level counts. */
  refresh(area: Area): void {
    if (!this.map) return;
    this.setParked([]);
    const { shut, first, pad, walk: { n, cell, heights } } = this;
    const added = this.map.boxes.filter((b) => !b.tree);
    const touched = grown(area, pad);
    if (this.solid) for (const s of this.squaresIn(touched)) for (let i = first[s]; i < first[s + 1]; i++) shut[i] &= ~Shut.Solid;
    this.solid = added.length > 0;
    for (const b of added) {
      const near = grown({ minX: b.x - b.hx, maxX: b.x + b.hx, minZ: b.z - b.hz, maxZ: b.z + b.hz }, pad);
      if (near.minX > touched.maxX || near.maxX < touched.minX || near.minZ > touched.maxZ || near.maxZ < touched.minZ) continue;
      for (const s of this.squaresIn(near)) {
        const [x, z] = [((s % n) + 0.5) * cell - this.half, (Math.floor(s / n) + 0.5) * cell - this.half];
        if (Math.abs(x - b.x) >= b.hx + pad || Math.abs(z - b.z) >= b.hz + pad) continue;
        for (let i = first[s]; i < first[s + 1]; i++) {
          const y = heights[i] / 100;
          if (b.y + b.hy > y + LOW && b.y - b.hy < y + HIGH) shut[i] |= Shut.Solid;
        }
      }
    }
  }

  setParked(around: readonly Point[], reach = 0, covers: (x: number, z: number) => boolean = () => false): void {
    const { shut, first, parked, walk: { n, cell, heights } } = this;
    for (const i of parked) shut[i] &= ~Shut.Parked;
    parked.length = 0;
    for (const p of around) {
      for (const s of this.squaresIn({ minX: p.x - reach, maxX: p.x + reach, minZ: p.z - reach, maxZ: p.z + reach })) {
        if (first[s] === first[s + 1] || !covers(((s % n) + 0.5) * cell - this.half, (Math.floor(s / n) + 0.5) * cell - this.half)) continue;
        for (let i = first[s]; i < first[s + 1]; i++) {
          if (shut[i] & Shut.Parked || (p.y !== undefined && Math.abs(heights[i] / 100 - p.y) > 2)) continue;
          shut[i] |= Shut.Parked;
          parked.push(i);
        }
      }
    }
  }

  isOpen(x: number, z: number, y?: number): boolean {
    return this.placeIn(this.squareAt(x, z), y, y === undefined ? Infinity : FLOOR) >= 0;
  }

  nearestOpen(p: Point, reach = 6): Required<Point> | null {
    const i = this.nearest(p, reach, p.y);
    return i < 0 ? null : this.settle(p, i);
  }

  reachable(from: Point): (p: Point, reach?: number) => boolean {
    const { n, heights } = this.walk;
    const seen = new Uint8Array(heights.length);
    const start = this.nearest(from, 6, from.y);
    const queue = start < 0 ? [] : [start];
    for (const i of queue) seen[i] = 1;
    for (let head = 0; head < queue.length; head++) {
      const s = this.square[queue[head]];
      for (let k = 0; k < 4; k++) {
        const [x, z] = [(s % n) + AROUND[k][0], Math.floor(s / n) + AROUND[k][1]];
        const next = x < 0 || z < 0 || x >= n || z >= n ? -1 : this.placeNear(z * n + x, heights[queue[head]], CLIMB);
        if (next < 0 || seen[next]) continue;
        seen[next] = 1;
        queue.push(next);
      }
    }
    return (p, reach = 6) => {
      const i = this.nearest(p, reach, p.y);
      return i >= 0 && seen[i] === 1;
    };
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
    const driving = this.pad > ON_FOOT;
    const goal = this.nearest(b, driving ? OFF_ROAD : 6, b.y, a.y);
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
    /** The closest a vehicle has come. Roads rarely lead all the way. */
    let [closest, left] = [start, estimate(start)];
    for (let cur = open.pop(); cur !== undefined; cur = open.pop()) {
      if (closed[cur] === run) continue;
      if (cur === goal) return this.smooth(a, goal, end);
      closed[cur] = run;
      if (estimate(cur) < left) [closest, left] = [cur, estimate(cur)];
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
    return driving && closest !== start ? this.smooth(a, closest, this.point(closest)) : null;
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
    const { shut } = this;
    if (cm === undefined) {
      for (let i = to - 1; i >= from; i--) if (shut[i] === 0) return i;
      return -1;
    }
    let best = -1;
    let gap = most;
    for (let i = from; i < to; i++) {
      if (shut[i] !== 0) continue;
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
