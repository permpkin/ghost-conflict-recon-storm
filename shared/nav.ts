import { type GameMap, MAX_WADE, terrainHeight, waterDepth } from "./map";
import type { Area } from "./scenery";
import { solidsAround } from "./solids";
import { LevelNav } from "./level-nav";
import { findVault, VAULT_TOP } from "./vault";

export interface Point {
  x: number;
  /** Which floor, where a level has several above each other. */
  y?: number;
  z: number;
}

/** A step on the way somewhere. */
export interface Waypoint extends Point {
  /** Reached by vaulting over what lies between it and the step before. */
  over?: boolean;
}

/** Finds ways across a map on foot or by vehicle. */
export interface Nav {
  /** Read the solids again after something in this area changed. */
  refresh(area: Area): void;
  /** Route around these outlines until the next call. `covers` tells whether a point is inside one. */
  setParked(around: readonly Point[], reach: number, covers: (x: number, z: number) => boolean): void;
  isOpen(x: number, z: number, y?: number): boolean;
  /** The nearest open spot, searching outward up to `reach` metres. */
  nearestOpen(p: Point, reach?: number): Point | null;
  /** Everywhere that can be got to from `from`. */
  reachable(from: Point): (p: Point, reach?: number) => boolean;
  /** Whether the straight way is open. */
  walkable(a: Point, b: Point): boolean;
  /** Waypoints from `a` to `b`, excluding the start, or null when unreachable. */
  findPath(a: Point, b: Point): Waypoint[] | null;
}

/** The kind of navigation that suits a map. See `NavGrid` for what can be asked of it. Levels bring their own. */
export const navFor = (map: GameMap, pad?: number, maxGrade?: number, vaults?: boolean): Nav =>
  map.level ? new LevelNav(map.level.walk, map, pad) : new NavGrid(map, pad, maxGrade, vaults);

/** What a vault costs on top of its length, in metres of walking. Low enough that they rarely run round something instead. */
const VAULT_COST = 0.5;
/** From the middle of the last open square to the obstacle, at most. */
const VAULT_RUN_UP = 1.45;

const TILE = 8;
const STEEP_COST = 8;

/** Rise per metre of the ground, across about the length of a wheelbase. */
function gradeAt(map: GameMap, x: number, z: number): number {
  const slope = (dx: number, dz: number) => (terrainHeight(map, x + dx, z + dz) - terrainHeight(map, x - dx, z - dz)) / 2.4;
  return Math.hypot(slope(1.2, 0), slope(0, 1.2));
}

/** One-metre walkability grid with A* search. */
export class NavGrid implements Nav {
  private readonly n: number;
  private readonly half: number;
  private readonly blocked: Uint8Array;
  /** Open, but only worth crossing when there is no other way. */
  private readonly steep: Uint8Array;
  private readonly cost: Float32Array;
  private readonly from: Int32Array;
  private readonly stamp: Uint32Array;
  private readonly closed: Uint32Array;
  /** Squares that a vault leads to, by where it starts, and how each square was reached in the current search. */
  private readonly hops = new Map<number, { to: number; cost: number }[]>();
  private readonly hopped: Uint8Array;
  private run = 0;
  /** Cells closed for now by parked vehicles. */
  private parked: number[] = [];

  constructor(
    private readonly map: GameMap,
    /** Clearance to keep from solids, in metres. */
    private readonly pad = 0.42,
    /** Rise per metre above which ground counts as steep. */
    private readonly maxGrade = Infinity,
    /** Whether whoever uses this can climb over low things. */
    private readonly vaults = false,
  ) {
    this.n = Math.floor(map.size);
    this.half = map.size / 2;
    const cells = this.n * this.n;
    this.blocked = new Uint8Array(cells);
    this.steep = new Uint8Array(cells);
    this.cost = new Float32Array(cells);
    this.from = new Int32Array(cells);
    this.stamp = new Uint32Array(cells);
    this.closed = new Uint32Array(cells);
    this.hopped = new Uint8Array(cells);
    this.refresh({ minX: -this.half, maxX: this.half, minZ: -this.half, maxZ: this.half });
  }

  refresh(area: Area): void {
    // Parked vehicles are marked again on the next setParked call.
    this.setParked([], 0, () => false);
    const { map, pad } = this;
    const edge = this.half - 4.6 - pad;
    const minX = Math.floor(area.minX - pad);
    const maxX = area.maxX + pad;
    const minZ = Math.floor(area.minZ - pad);
    const maxZ = area.maxZ + pad;
    for (let z = minZ; z <= maxZ; z++) {
      for (let x = minX; x <= maxX; x++) {
        const i = this.index(x + 0.5, z + 0.5);
        const outside = Math.abs(x + 0.5) > edge || Math.abs(z + 0.5) > edge;
        if (i < 0) continue;
        this.blocked[i] = outside || waterDepth(map, x + 0.5, z + 0.5) > MAX_WADE - 0.15 ? 1 : 0;
        if (this.maxGrade < Infinity) this.steep[i] = gradeAt(map, x + 0.5, z + 0.5) > this.maxGrade ? 1 : 0;
      }
    }
    for (const b of map.boxes) {
      if (b.x + b.hx + pad < minX || b.x - b.hx - pad > maxX + 1) continue;
      if (b.z + b.hz + pad < minZ || b.z - b.hz - pad > maxZ + 1) continue;
      const ground = terrainHeight(map, b.x, b.z);
      if (b.y + b.hy < ground + 0.35 || b.y - b.hy > ground + 1.75) continue;
      // A thin fence between two rows of cells has to close at least one of them.
      const reachX = Math.max(b.hx + pad, 0.501);
      const reachZ = Math.max(b.hz + pad, 0.501);
      for (let z = Math.floor(b.z - reachZ); z <= b.z + reachZ; z++) {
        for (let x = Math.floor(b.x - reachX); x <= b.x + reachX; x++) {
          const inside = Math.abs(x + 0.5 - b.x) < reachX && Math.abs(z + 0.5 - b.z) < reachZ;
          const i = this.index(x + 0.5, z + 0.5);
          if (inside && i >= 0) this.blocked[i] = 1;
        }
      }
    }
    if (this.vaults) this.findHops(minX - 3, maxX + 3, minZ - 3, maxZ + 3);
  }

  /** Work in tiles, so that each square is only checked against the few solids near it. */
  private findHops(minX: number, maxX: number, minZ: number, maxZ: number): void {
    for (let z = minZ; z <= maxZ; z += TILE) {
      for (let x = minX; x <= maxX; x += TILE) {
        const middle = TILE / 2;
        const near = { ...this.map, boxes: [...solidsAround(this.map, x + middle, z + middle, middle + 4.5)] };
        for (let dz = 0; dz < TILE && z + dz <= maxZ; dz++) {
          for (let dx = 0; dx < TILE && x + dx <= maxX; dx++) this.findHopsFrom(near, this.index(x + dx + 0.5, z + dz + 0.5));
        }
      }
    }
  }

  private findHopsFrom(map: GameMap, i: number): void {
    const { blocked, n } = this;
    if (i < 0) return;
    this.hops.delete(i);
    if (blocked[i] || map.boxes.length === 0) return;
    const from = this.point(i);
    const at = { ...from, y: terrainHeight(map, from.x, from.z) };
    const found: { to: number; cost: number }[] = [];
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      // Something as narrow as a drum is quicker to sidestep, and so is the very end of a wall.
      const [ahead, side] = [i + dx + dz * n, dz + dx * n];
      if (!blocked[ahead] || !blocked[ahead + side] || !blocked[ahead - side]) continue;
      const seen = findVault(map, at, dx, dz, [], VAULT_RUN_UP, VAULT_TOP);
      if (!seen) continue;
      // The ground may slope on the way there, so measure again from right beside it.
      const beside = { x: at.x + dx * (seen.gap - 0.4), z: at.z + dz * (seen.gap - 0.4) };
      const vault = findVault(map, { ...beside, y: terrainHeight(map, beside.x, beside.z) }, dx, dz, [], VAULT_RUN_UP, VAULT_TOP - 0.05);
      if (!vault) continue;
      const to = this.index(vault.land.x, vault.land.z);
      // Coming down at the near edge of a closed square, the next one is where they can walk on.
      const open = [to, to + dx + dz * n].find((c) => !blocked[c]);
      if (open === undefined) continue;
      const p = this.point(open);
      found.push({ to: open, cost: Math.hypot(p.x - from.x, p.z - from.z) + VAULT_COST });
    }
    if (found.length > 0) this.hops.set(i, found);
  }

  private index(x: number, z: number): number {
    const ix = Math.floor(x + this.half);
    const iz = Math.floor(z + this.half);
    return ix < 0 || iz < 0 || ix >= this.n || iz >= this.n ? -1 : iz * this.n + ix;
  }

  private point(i: number): Point {
    return { x: (i % this.n) + 0.5 - this.half, z: Math.floor(i / this.n) + 0.5 - this.half };
  }

  setParked(around: readonly Point[], reach: number, covers: (x: number, z: number) => boolean): void {
    for (const i of this.parked) this.blocked[i] = 0;
    this.parked = [];
    for (const p of around) {
      for (let dz = -reach; dz <= reach; dz++) {
        for (let dx = -reach; dx <= reach; dx++) {
          const i = this.index(p.x + dx, p.z + dz);
          if (i < 0 || this.blocked[i]) continue;
          const c = this.point(i);
          if (!covers(c.x, c.z)) continue;
          this.blocked[i] = 1;
          this.parked.push(i);
        }
      }
    }
  }

  isOpen(x: number, z: number): boolean {
    const i = this.index(x, z);
    return i >= 0 && this.blocked[i] === 0;
  }

  /** Nearest open cell centre, searching outward up to `reach` metres. */
  nearestOpen(p: Point, reach = 6): Point | null {
    if (this.isOpen(p.x, p.z)) return p;
    for (let r = 1; r <= reach; r++) {
      let best: Point | null = null;
      let bestD = Infinity;
      for (let dz = -r; dz <= r; dz++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
          const i = this.index(p.x + dx, p.z + dz);
          if (i < 0 || this.blocked[i]) continue;
          const c = this.point(i);
          const d = Math.hypot(c.x - p.x, c.z - p.z);
          if (d < bestD) {
            bestD = d;
            best = c;
          }
        }
      }
      if (best) return best;
    }
    return null;
  }

  reachable(from: Point): (p: Point, reach?: number) => boolean {
    const seen = new Uint8Array(this.blocked.length);
    const start = this.nearestOpen(from);
    const queue = start ? [this.index(start.x, start.z)] : [];
    for (const i of queue) seen[i] = 1;
    for (let head = 0; head < queue.length; head++) {
      for (const step of [1, -1, this.n, -this.n]) {
        const next = queue[head] + step;
        // The map edge is always blocked, so rows never wrap.
        if (this.blocked[next] || seen[next]) continue;
        seen[next] = 1;
        queue.push(next);
      }
    }
    return (p, reach) => {
      const open = this.nearestOpen(p, reach);
      return open !== null && seen[this.index(open.x, open.z)] === 1;
    };
  }

  walkable(a: Point, b: Point): boolean {
    const d = Math.hypot(b.x - a.x, b.z - a.z);
    const steps = Math.ceil(d / 0.3);
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const cell = this.index(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t);
      if (cell < 0 || this.blocked[cell] || this.steep[cell]) return false;
    }
    return true;
  }

  findPath(a: Point, b: Point): Waypoint[] | null {
    const startAt = this.nearestOpen(a);
    const goalAt = this.nearestOpen(b);
    if (!startAt || !goalAt) return null;
    if (this.walkable(a, goalAt)) return [goalAt];
    const start = this.index(startAt.x, startAt.z);
    const goal = this.index(goalAt.x, goalAt.z);
    const { n, blocked, steep, cost, from, stamp, closed } = this;
    const run = ++this.run;
    const gx = goal % n;
    const gz = Math.floor(goal / n);
    const estimate = (i: number) => {
      const dx = Math.abs((i % n) - gx);
      const dz = Math.abs(Math.floor(i / n) - gz);
      return Math.max(dx, dz) + 0.414 * Math.min(dx, dz);
    };
    const open = new MinHeap();
    const reach = (next: number, cur: number, c: number, hop: 0 | 1) => {
      if (stamp[next] === run && c >= cost[next]) return;
      stamp[next] = run;
      cost[next] = c;
      from[next] = cur;
      this.hopped[next] = hop;
      open.push(next, c + estimate(next));
    };
    cost[start] = 0;
    from[start] = -1;
    this.hopped[start] = 0;
    stamp[start] = run;
    open.push(start, estimate(start));
    for (let cur = open.pop(); cur !== undefined; cur = open.pop()) {
      if (closed[cur] === run) continue;
      if (cur === goal) return this.smooth(a, cur, goalAt);
      closed[cur] = run;
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          const next = cur + dz * n + dx;
          // The map edge is always blocked, so rows never wrap.
          if ((dx === 0 && dz === 0) || blocked[next] || closed[next] === run) continue;
          if (dx !== 0 && dz !== 0 && (blocked[cur + dx] || blocked[cur + dz * n])) continue;
          reach(next, cur, cost[cur] + (dx !== 0 && dz !== 0 ? 1.414 : 1) * (steep[next] ? STEEP_COST : 1), 0);
        }
      }
      for (const { to, cost: c } of this.hops.get(cur) ?? []) {
        if (!blocked[to] && closed[to] !== run) reach(to, cur, cost[cur] + c, 1);
      }
    }
    return null;
  }

  private smooth(a: Point, goal: number, end: Point): Waypoint[] {
    const step = (i: number, p: Point): Waypoint => (this.hopped[i] ? { x: p.x, z: p.z, over: true } : p);
    const cells: Waypoint[] = [step(goal, end)];
    for (let i = this.from[goal]; i !== -1; i = this.from[i]) cells.push(step(i, this.point(i)));
    cells.reverse();
    const path: Waypoint[] = [];
    let at = a;
    let i = 0;
    while (i < cells.length) {
      let far = i;
      while (!cells[i].over && far + 1 < cells.length && !cells[far + 1].over && this.walkable(at, cells[far + 1])) far++;
      at = cells[far];
      path.push(at);
      i = far + 1;
    }
    return path;
  }
}

/**
 * Take off the steps of a path that are done with: those within `near`, and those before a vault when already standing
 * between the run-up and the obstacle. The last step stays unless `whole` is set.
 */
export function dropPassed(at: Point, path: Waypoint[], near: number, whole: boolean): void {
  const over = path.findIndex((p) => p.over);
  if (over > 0 && over < 4 && isBetween(at, path[over - 1], path[over])) path.splice(0, over);
  while (path.length > (whole ? 0 : 1) && Math.hypot(at.x - path[0].x, at.z - path[0].z) < near) path.shift();
}

function isBetween(at: Point, a: Point, b: Point): boolean {
  const [gx, gz] = [b.x - a.x, b.z - a.z];
  const [dx, dz] = [at.x - a.x, at.z - a.z];
  const length = Math.hypot(gx, gz);
  const along = (dx * gx + dz * gz) / length;
  return along > 0 && along < length && Math.abs(dx * gz - dz * gx) / length < 0.8;
}

export class MinHeap {
  private readonly items: number[] = [];
  private readonly keys: number[] = [];

  push(item: number, key: number): void {
    const { items, keys } = this;
    let i = items.length;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (keys[parent] <= key) break;
      items[i] = items[parent];
      keys[i] = keys[parent];
      i = parent;
    }
    items[i] = item;
    keys[i] = key;
  }

  pop(): number | undefined {
    const { items, keys } = this;
    const top = items[0];
    const item = items.pop();
    const key = keys.pop();
    if (item === undefined || key === undefined || items.length === 0) return top;
    let i = 0;
    for (;;) {
      let child = i * 2 + 1;
      if (child >= items.length) break;
      if (child + 1 < items.length && keys[child + 1] < keys[child]) child++;
      if (keys[child] >= key) break;
      items[i] = items[child];
      keys[i] = keys[child];
      i = child;
    }
    items[i] = item;
    keys[i] = key;
    return top;
  }
}
