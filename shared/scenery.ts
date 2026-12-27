import { Ground, type GroundRow, MAX_DIG } from "./ground";
import { type Box, type BoxKind, type GameMap, terrainHeight } from "./map";
import { clamp, type Vec3 } from "./math";

interface Material {
  /** Damage one cell takes before it breaks. A rifle round does about 34. */
  hp: number;
  /** Cell width and height in metres. Leave out for things that break in one go. */
  cell?: readonly [number, number];
  /** How far a cell can hang from its nearest support before it falls. */
  span: number;
  /** Joules a vehicle spends to smash through. */
  ram: number;
  /** Share of bullet damage that counts. */
  bullets: number;
}

/** Kinds that are missing here never break: rocks and supply crates. */
export const MATERIALS: Partial<Record<BoxKind, Material>> = {
  wall: { hp: 400, cell: [0.7, 0.55], span: 1.6, ram: 45_000, bullets: 1 },
  brick: { hp: 130, cell: [0.5, 0.36], span: 1.1, ram: 12_000, bullets: 1 },
  fence: { hp: 60, cell: [0.25, 0.75], span: 0.6, ram: 1500, bullets: 1 },
  metal: { hp: 300, cell: [0.8, 0.75], span: 2.4, ram: 15_000, bullets: 0.5 },
  roof: { hp: 300, cell: [1.1, 1], span: 4.8, ram: 15_000, bullets: 0.5 },
  sandbag: { hp: 600, cell: [0.8, 0.4], span: 0.9, ram: 60_000, bullets: 0.25 },
  crate: { hp: 230, span: 0, ram: 4000, bullets: 1 },
  barrel: { hp: 60, span: 0, ram: 2000, bullets: 1 },
  trunk: { hp: 380, cell: [9, 0.5], span: 0, ram: 35_000, bullets: 1 },
  glass: { hp: 10, span: Infinity, ram: 50, bullets: 1 },
};

/** Materials that hold each other up where they touch. */
const STRUCTURAL: ReadonlySet<BoxKind> = new Set(["wall", "brick", "fence", "metal", "roof", "glass"]);
const TOUCH = 0.06;
/** Things that only rest on the ground. Everything else has footings that reach below any crater. */
const RESTING: ReadonlySet<BoxKind> = new Set(["crate", "barrel", "supply"]);
export const FOOTING = MAX_DIG + 0.1;

export interface Area {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** One breakable object, divided into a grid of cells. */
export interface Piece {
  readonly id: number;
  /** The object as built. */
  readonly whole: Box;
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  readonly broken: Uint8Array;
  /** Built on the ground, before any explosion moved it. */
  readonly grounded: boolean;
  /** Reaches into the ground, below any crater. Not on levels, where that could be the storey below. */
  readonly footed: boolean;
  /** Solid boxes covering the cells that remain. */
  boxes: Box[];
  /** Taken off the map for good, not broken. */
  removed: boolean;
}

/** Cells of one piece that broke together. */
export interface Break {
  piece: number;
  /** Destroyed directly. */
  cells: number[];
  /** Came down because nothing holds them up any more. */
  fell: number[];
  /** Direction and strength of the hit. */
  push: Vec3;
  /** Centre of the explosion that did it. */
  origin?: Vec3;
}

/** [piece, broken cells as hex, last push x, last push z] */
export type SceneryRow = [number, string, number, number];

/** What changed: one break, objects put on the map or taken off it, the shape of the ground, or everything at once. */
export type SceneryChange = Break | { added: readonly Piece[] } | { removed: readonly Piece[] } | "ground" | "reload";
export type SceneryListener = (area: Area, change: SceneryChange) => void;

interface Link {
  piece: number;
  cell: number;
  /** True when this neighbour sits on top, so weight passes straight down. */
  above: boolean;
}

/**
 * Everything that can break on one map. `map.boxes` always holds what is still solid, so
 * bullets, sight, movement and cover follow the damage without knowing about it.
 * The server decides damage; clients replay it with `apply` and `load`.
 */
export class Scenery {
  readonly pieces: Piece[];
  private readonly ground: Ground;
  private readonly health: Float32Array[];
  private readonly pushes: Vec3[];
  /** Links between touching pieces, by piece and cell. */
  private readonly links: Map<number, Link[]>[];
  private readonly groups: number[];
  private readonly listeners = new Set<SceneryListener>();

  constructor(readonly map: GameMap) {
    this.ground = new Ground(map);
    this.pieces = map.boxes.map((box, id) => this.pieceFrom(box, id));
    this.health = this.pieces.map((p) => new Float32Array(p.broken.length));
    this.pushes = this.pieces.map(() => ({ x: 0, y: 0, z: 0 }));
    this.links = this.pieces.map(() => new Map());
    this.groups = this.pieces.map((p) => p.id);
    this.linkPieces(this.pieces);
    this.reset();
  }

  private pieceFrom(box: Box, id: number): Piece {
    const { map } = this;
    const [nx, ny, nz] = gridOf(box);
    const grounded = onGround(map, box);
    const footed = grounded && !map.level && !RESTING.has(box.kind);
    return { id, whole: { ...box, piece: id }, nx, ny, nz, broken: new Uint8Array(nx * ny * nz), grounded, footed, boxes: [], removed: false };
  }

  // -- Putting things on the map and taking them off ---------------------------

  /** Put one more object on the map, made of these solids. They only hold each other up. */
  add(boxes: readonly Box[]): readonly Piece[] {
    const added = boxes.map((box, i) => this.pieceFrom(box, this.pieces.length + i));
    if (added.length === 0) return added;
    for (const p of added) {
      this.pieces.push(p);
      this.health.push(new Float32Array(p.broken.length).fill(MATERIALS[p.whole.kind]?.hp ?? Infinity));
      this.pushes.push({ x: 0, y: 0, z: 0 });
      this.links.push(new Map());
      this.groups.push(p.id);
      p.boxes = remainingBoxes(p);
    }
    this.linkPieces(added);
    this.rebuild();
    this.tell(added, { added });
    return added;
  }

  /** Take objects off the map without breaking them. */
  remove(pieces: readonly Piece[]): void {
    if (pieces.length === 0) return;
    for (const p of pieces) {
      p.removed = true;
      p.broken.fill(1);
      p.boxes = [];
    }
    this.rebuild();
    this.tell(pieces, { removed: pieces });
  }

  /** Give the numbers of removed objects free again, once nothing else is left. */
  forgetRemoved(): void {
    if (!this.pieces.every((p) => p.removed)) return;
    for (const list of [this.pieces, this.health, this.pushes, this.links, this.groups]) list.length = 0;
  }

  private tell(pieces: readonly Piece[], change: SceneryChange): void {
    const area = {
      minX: Math.min(...pieces.map(({ whole: b }) => b.x - b.hx)),
      maxX: Math.max(...pieces.map(({ whole: b }) => b.x + b.hx)),
      minZ: Math.min(...pieces.map(({ whole: b }) => b.z - b.hz)),
      maxZ: Math.max(...pieces.map(({ whole: b }) => b.z + b.hz)),
    };
    for (const fn of this.listeners) fn(area, change);
  }

  /** Calls back after every change. Returns an unsubscribe function. */
  listen(fn: SceneryListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  reset(): void {
    this.load([], []);
  }

  // -- Damage (server) ---------------------------------------------------------

  /** A bullet landing at `at`, travelling along `dir`. */
  hit(box: Box, at: Vec3, dir: Vec3, damage: number): Break[] {
    const p = this.pieceOf(box);
    const material = p && MATERIALS[p.whole.kind];
    if (!p || !material) return [];
    const inside = { x: at.x + dir.x * 0.03, y: at.y + dir.y * 0.03, z: at.z + dir.z * 0.03 };
    const cell = this.nearestCell(p, inside);
    if (cell < 0 || !this.wound(p, cell, damage * material.bullets)) return [];
    const force = damage / 34;
    const push = { x: dir.x * force, y: dir.y * force, z: dir.z * force };
    return this.settle(new Map([[p.id, [cell]]]), () => push);
  }

  /** An explosion. Damage fades from `power` at the centre to nothing at `radius`. */
  blast(at: Vec3, radius: number, power: number): Break[] {
    const broken = new Map<number, number[]>();
    for (const p of this.pieces) {
      if (!MATERIALS[p.whole.kind] || gapTo(p.whole, at) >= radius) continue;
      const cells: number[] = [];
      for (let i = 0; i < p.broken.length; i++) {
        if (p.broken[i]) continue;
        const near = 1 - gapTo(cellBox(p, i), at) / radius;
        if (near > 0 && this.wound(p, i, power * near * near)) cells.push(i);
      }
      if (cells.length > 0) broken.set(p.id, cells);
    }
    const pushFrom = (p: Piece): Vec3 => {
      const dx = p.whole.x - at.x;
      const dz = p.whole.z - at.z;
      const d = Math.hypot(dx, dz) || 1;
      const force = 6 * Math.max(0.2, 1 - gapTo(p.whole, at) / radius);
      return { x: (dx / d) * force, y: force * 0.5, z: (dz / d) * force };
    };
    return this.settle(broken, pushFrom, at);
  }

  /** What a moving body would do to a box. Changes nothing, so drivers can predict it. */
  wouldBreak(box: Box, speed: number, mass: number): { broke: boolean; loss: number } {
    const p = this.pieceOf(box);
    const cost = p && MATERIALS[p.whole.kind]?.ram;
    const left = cost ? speed * speed - (2 * cost) / mass : -1;
    return left > 0 ? { broke: true, loss: speed - Math.sqrt(left) } : { broke: false, loss: speed };
  }

  /** Drive something heavy into a box. When it breaks, a vehicle-sized gap opens around `at`. */
  ram(box: Box, at: Vec3, velocity: Vec3, mass: number): { broke: boolean; loss: number; breaks: Break[] } {
    const result = this.wouldBreak(box, Math.hypot(velocity.x, velocity.z), mass);
    const p = this.pieceOf(box);
    if (!result.broke || !p) return { ...result, broke: false, breaks: [] };
    const cells: number[] = [];
    const tree = p.whole.kind === "trunk";
    for (let i = 0; i < p.broken.length; i++) {
      if (p.broken[i]) continue;
      const c = cellBox(p, i);
      const near =
        Math.abs(c.x - at.x) < c.hx + 1.2 && Math.abs(c.z - at.z) < c.hz + 1.2 && Math.abs(c.y - at.y) < c.hy + (tree ? 0.1 : 1.3);
      if (near && this.wound(p, i, Infinity)) cells.push(i);
    }
    if (cells.length === 0) {
      const cell = this.nearestCell(p, at);
      if (cell < 0) return { broke: false, loss: 0, breaks: [] };
      this.wound(p, cell, Infinity);
      cells.push(cell);
    }
    const push = { x: velocity.x * 0.5, y: 1, z: velocity.z * 0.5 };
    return { ...result, breaks: this.settle(new Map([[p.id, cells]]), () => push) };
  }

  /** Dent the ground under an explosion. Call it after `blast`, so things it destroyed don't shield the ground. */
  dig(at: Vec3, radius: number): GroundRow[] {
    const cell = this.map.size / (this.map.samples - 1);
    const resting = this.pieces.filter((p) => p.grounded && RESTING.has(p.whole.kind) && p.boxes.length > 0);
    const rows = this.ground.dig(at, radius, (x, z) => {
      // Crates and drums would hang in the air over a dent.
      const under = resting.some(({ whole: b }) => Math.abs(x - b.x) < b.hx + cell && Math.abs(z - b.z) < b.hz + cell);
      return under ? 0 : MAX_DIG;
    });
    this.groundMoved(rows);
    return rows;
  }

  // -- Replication (clients) ---------------------------------------------------

  /** Replay a break from the server. Cells that are already gone are skipped. */
  apply(b: Break): void {
    const p = this.pieces[b.piece];
    if (!p) return;
    const fresh = (cells: number[]) => cells.filter((i) => p.broken[i] === 0);
    const change = { ...b, cells: fresh(b.cells), fell: fresh(b.fell) };
    if (change.cells.length + change.fell.length > 0) this.commit(change);
  }

  applyGround(rows: readonly GroundRow[]): void {
    this.ground.apply(rows);
    this.groundMoved(rows);
  }

  private groundMoved(rows: readonly GroundRow[]): void {
    if (rows.length === 0) return;
    // A new list tells anything lying still that what it rests on has changed.
    this.rebuild();
    const area = this.ground.areaOf(rows);
    for (const fn of this.listeners) fn(area, "ground");
  }

  groundState(): GroundRow[] {
    return this.ground.state();
  }

  /** Everything broken so far, for players who join late. */
  state(): SceneryRow[] {
    const rows: SceneryRow[] = [];
    for (const p of this.pieces) {
      if (p.removed || !p.broken.includes(1)) continue;
      let mask = "";
      for (let i = 0; i < p.broken.length; i += 4) {
        const bit = (k: number) => (p.broken[i + k] ? 1 << k : 0);
        mask += (bit(0) | bit(1) | bit(2) | bit(3)).toString(16);
      }
      const { x, z } = this.pushes[p.id];
      rows.push([p.id, mask, Math.round(x * 100) / 100, Math.round(z * 100) / 100]);
    }
    return rows;
  }

  /** Replace all damage with a state from the server. */
  load(rows: readonly SceneryRow[], ground: readonly GroundRow[]): void {
    this.ground.load(ground);
    for (const p of this.pieces) {
      p.broken.fill(p.removed ? 1 : 0);
      p.boxes = remainingBoxes(p);
      this.health[p.id].fill(MATERIALS[p.whole.kind]?.hp ?? Infinity);
      this.pushes[p.id] = { x: 0, y: 0, z: 0 };
    }
    for (const [id, mask, x, z] of rows) {
      const p = this.pieces[id];
      if (!p || p.removed) continue;
      for (let i = 0; i < p.broken.length; i++) p.broken[i] = (parseInt(mask[i >> 2] ?? "0", 16) >> (i & 3)) & 1;
      p.boxes = remainingBoxes(p);
      this.pushes[id] = { x, y: 0, z };
    }
    this.rebuild();
    const half = this.map.size / 2;
    for (const fn of this.listeners) fn({ minX: -half, maxX: half, minZ: -half, maxZ: half }, "reload");
  }

  pushOn(piece: number): Vec3 {
    return this.pushes[piece];
  }

  // -- Internals ---------------------------------------------------------------

  private pieceOf(box: Box): Piece | undefined {
    return box.piece === undefined ? undefined : this.pieces[box.piece];
  }

  private wound(p: Piece, cell: number, damage: number): boolean {
    return (this.health[p.id][cell] -= damage) <= 0;
  }

  private nearestCell(p: Piece, at: Vec3): number {
    let best = -1;
    let bestD = Infinity;
    for (let i = 0; i < p.broken.length; i++) {
      if (p.broken[i]) continue;
      const d = gapTo(cellBox(p, i), at);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best;
  }

  private commit(b: Break): void {
    const p = this.pieces[b.piece];
    for (const i of b.cells) p.broken[i] = 1;
    for (const i of b.fell) p.broken[i] = 1;
    p.boxes = remainingBoxes(p);
    this.pushes[p.id] = b.push;
    this.rebuild();
    this.tell([p], b);
  }

  private rebuild(): void {
    this.map.boxes = this.pieces.flatMap((p) => p.boxes);
  }

  /** Break the given cells, then everything they were holding up. */
  private settle(hits: Map<number, number[]>, push: (p: Piece) => Vec3, origin?: Vec3): Break[] {
    const breaks = new Map<number, Break>();
    const record = (id: number) => {
      let b = breaks.get(id);
      if (!b) breaks.set(id, (b = { piece: id, cells: [], fell: [], push: push(this.pieces[id]), origin }));
      return b;
    };
    for (const [id, cells] of hits) {
      record(id).cells = cells;
      for (const i of cells) this.pieces[id].broken[i] = 1;
    }
    for (const group of new Set([...hits.keys()].map((id) => this.groups[id]))) {
      for (const [id, cell] of this.unsupported(group)) record(id).fell.push(cell);
    }
    for (const b of breaks.values()) this.commit(b);
    return [...breaks.values()];
  }

  /**
   * Cells too far from anything that carries them to the ground. Weight passes down for free;
   * hanging sideways or below a support uses up the material's span.
   */
  unsupported(group: number): [number, number][] {
    const members = this.pieces.filter((p) => this.groups[p.id] === group);
    const reach = new Map(members.map((p) => [p.id, new Float32Array(p.broken.length).fill(Infinity)]));
    const queue: [Piece, number][] = [];
    const offer = (p: Piece, cell: number, cost: number) => {
      const costs = reach.get(p.id)!;
      if (p.broken[cell] || cost >= costs[cell] - 1e-4 || cost > (MATERIALS[p.whole.kind]?.span ?? Infinity)) return;
      costs[cell] = cost;
      queue.push([p, cell]);
    };
    for (const p of members) {
      const { nx, ny, nz } = p;
      if (!p.grounded) continue;
      for (let iz = 0; iz < nz; iz++) for (let ix = 0; ix < nx; ix++) offer(p, ix + nx * ny * iz, 0);
    }
    for (let head = 0; head < queue.length; head++) {
      const [p, cell] = queue[head];
      const cost = reach.get(p.id)![cell];
      const { nx, ny, nz, whole } = p;
      // Glass holds nothing up.
      if (whole.kind === "glass") continue;
      const [ix, iy, iz] = cellIndex(p, cell);
      const w = (whole.hx * 2) / nx;
      const h = (whole.hy * 2) / ny;
      const d = (whole.hz * 2) / nz;
      if (iy + 1 < ny) offer(p, cell + nx, cost);
      if (iy > 0) offer(p, cell - nx, cost + h);
      if (ix + 1 < nx) offer(p, cell + 1, cost + w);
      if (ix > 0) offer(p, cell - 1, cost + w);
      if (iz + 1 < nz) offer(p, cell + nx * ny, cost + d);
      if (iz > 0) offer(p, cell - nx * ny, cost + d);
      for (const l of this.links[p.id].get(cell) ?? []) {
        const other = this.pieces[l.piece];
        const side = Math.max((other.whole.hx * 2) / other.nx, (other.whole.hz * 2) / other.nz);
        offer(other, l.cell, cost + (l.above ? 0 : side));
      }
    }
    const out: [number, number][] = [];
    for (const p of members) {
      if (!MATERIALS[p.whole.kind]) continue;
      reach.get(p.id)!.forEach((cost, i) => {
        if (cost === Infinity && !p.broken[i]) out.push([p.id, i]);
      });
    }
    return out;
  }

  private linkPieces(pieces: readonly Piece[]): void {
    const structural = pieces.filter((p) => STRUCTURAL.has(p.whole.kind));
    for (const [n, a] of structural.entries()) {
      for (const b of structural.slice(n + 1)) {
        if (!joined(a.whole, b.whole)) continue;
        let linked = false;
        for (let i = 0; i < a.broken.length; i++) {
          const ca = cellBox(a, i);
          if (!joined(ca, b.whole)) continue;
          for (let k = 0; k < b.broken.length; k++) {
            const cb = cellBox(b, k);
            if (!joined(ca, cb)) continue;
            linked = true;
            this.link(a.id, i, { piece: b.id, cell: k, above: cb.y - cb.hy > ca.y + ca.hy - TOUCH });
            this.link(b.id, k, { piece: a.id, cell: i, above: ca.y - ca.hy > cb.y + cb.hy - TOUCH });
          }
        }
        if (!linked) continue;
        const [keep, merge] = [this.groups[a.id], this.groups[b.id]];
        for (let g = 0; g < this.groups.length; g++) if (this.groups[g] === merge) this.groups[g] = keep;
      }
    }
  }

  private link(piece: number, cell: number, to: Link): void {
    const list = this.links[piece].get(cell);
    if (list) list.push(to);
    else this.links[piece].set(cell, [to]);
  }
}

/** How many cells a solid is divided into along each axis. */
export function gridOf(box: Box): [number, number, number] {
  const cell = MATERIALS[box.kind]?.cell;
  const count = (size: number, step: number) => (cell && size > 0.45 ? Math.max(1, Math.round(size / step)) : 1);
  return [count(box.hx * 2, cell?.[0] ?? 1), count(box.hy * 2, cell?.[1] ?? 1), count(box.hz * 2, cell?.[0] ?? 1)];
}

/**
 * Estimated steps needed to set up a map's solids, stopping once past `limit`. Many large walls piled
 * on one spot would otherwise tie up the server, so uploaded maps are checked against this first.
 */
export function sceneryCost(boxes: readonly Box[], limit: number): number {
  const grids = boxes.map(gridOf);
  const cells = grids.map(([x, y, z]) => x * y * z);
  let cost = cells.reduce((sum, n) => sum + n, 0);
  for (let i = 0; i < boxes.length; i++) {
    if (!STRUCTURAL.has(boxes[i].kind)) continue;
    for (let k = i + 1; k < boxes.length; k++) {
      const [a, b] = [boxes[i], boxes[k]];
      if (!STRUCTURAL.has(b.kind) || !joined(a, b)) continue;
      const shared = (axis: "x" | "y" | "z", half: "hx" | "hy" | "hz", n: number) => {
        const overlap = Math.min(a[axis] + a[half], b[axis] + b[half]) - Math.max(a[axis] - a[half], b[axis] - b[half]);
        return Math.min(n, Math.ceil((Math.max(0, overlap) / (a[half] * 2)) * n) + 1);
      };
      const [nx, ny, nz] = grids[i];
      cost += boxes.length + cells[i] + shared("x", "hx", nx) * shared("y", "hy", ny) * shared("z", "hz", nz) * cells[k];
      if (cost > limit) return cost;
    }
  }
  return cost;
}

export const cellIndex = (p: Piece, cell: number): [number, number, number] => [
  cell % p.nx,
  Math.floor(cell / p.nx) % p.ny,
  Math.floor(cell / (p.nx * p.ny)),
];

/** The solid covering cells [x0, x1) × [y0, y1) × [z0, z1). */
function cellRange(p: Piece, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): Box {
  const b = p.whole;
  const w = (b.hx * 2) / p.nx;
  const h = (b.hy * 2) / p.ny;
  const d = (b.hz * 2) / p.nz;
  return {
    x: b.x - b.hx + ((x0 + x1) / 2) * w,
    y: b.y - b.hy + ((y0 + y1) / 2) * h,
    z: b.z - b.hz + ((z0 + z1) / 2) * d,
    hx: ((x1 - x0) * w) / 2,
    hy: ((y1 - y0) * h) / 2,
    hz: ((z1 - z0) * d) / 2,
    kind: b.kind,
    look: b.look,
    piece: p.id,
  };
}

export function cellBox(p: Piece, cell: number): Box {
  const [x, y, z] = cellIndex(p, cell);
  return cellRange(p, x, x + 1, y, y + 1, z, z + 1);
}

const onGround = (map: GameMap, b: Box) => b.y - b.hy <= terrainHeight(map, b.x, b.z, b.y - b.hy) + 0.3;

/** Extend the bottom of a solid downward. */
export const withFooting = (b: Box): Box => ({ ...b, y: b.y - FOOTING / 2, hy: b.hy + FOOTING / 2 });

/**
 * Cover the remaining cells with few boxes by growing each one as far as it goes. Upward comes first, so whatever
 * still reaches the ground is one solid that a soldier can take cover behind.
 */
function remainingBoxes(p: Piece): Box[] {
  if (!p.broken.includes(1)) return [p.footed ? withFooting(p.whole) : p.whole];
  const { nx, ny, nz } = p;
  const used = p.broken.slice();
  const free = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) => {
    for (let z = z0; z < z1; z++)
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (used[x + nx * (y + ny * z)]) return false;
    return true;
  };
  const out: Box[] = [];
  for (let i = 0; i < used.length; i++) {
    if (used[i]) continue;
    const [x, y, z] = cellIndex(p, i);
    let [x1, y1, z1] = [x + 1, y + 1, z + 1];
    while (y1 < ny && free(x, x1, y1, y1 + 1, z, z1)) y1++;
    while (x1 < nx && free(x1, x1 + 1, y, y1, z, z1)) x1++;
    while (z1 < nz && free(x, x1, y, y1, z1, z1 + 1)) z1++;
    for (let c = z; c < z1; c++)
      for (let b = y; b < y1; b++) for (let a = x; a < x1; a++) used[a + nx * (b + ny * c)] = 1;
    const box = cellRange(p, x, x1, y, y1, z, z1);
    out.push(y === 0 && p.footed ? withFooting(box) : box);
  }
  return out;
}

const touching = (a: Box, b: Box) =>
  Math.abs(a.x - b.x) < a.hx + b.hx + TOUCH &&
  Math.abs(a.y - b.y) < a.hy + b.hy + TOUCH &&
  Math.abs(a.z - b.z) < a.hz + b.hz + TOUCH;

/** Whether one solid can hold up the other. A pane only stands on its sill, and drops out when that goes. */
function joined(a: Box, b: Box): boolean {
  if (!touching(a, b)) return false;
  if (b.kind === "glass") return a.kind !== "glass" && isUnder(a, b);
  return a.kind !== "glass" || isUnder(b, a);
}

const isUnder = (sill: Box, pane: Box) =>
  sill.y + sill.hy < pane.y &&
  Math.abs(sill.x - pane.x) < sill.hx + pane.hx - TOUCH &&
  Math.abs(sill.z - pane.z) < sill.hz + pane.hz - TOUCH;

/** Distance from a point to the surface of a box, or 0 inside it. */
export function gapTo(b: Box, p: Vec3): number {
  const dx = p.x - clamp(p.x, b.x - b.hx, b.x + b.hx);
  const dy = p.y - clamp(p.y, b.y - b.hy, b.y + b.hy);
  const dz = p.z - clamp(p.z, b.z - b.hz, b.z + b.hz);
  return Math.hypot(dx, dy, dz);
}
