import { clamp, lerp, seededRandom, type Vec3 } from "./math";

export type BoxKind = "wall" | "roof" | "metal" | "crate" | "sandbag" | "rock" | "trunk" | "brick" | "fence" | "barrel";

/** Axis-aligned solid. Centre plus half extents. */
export interface Box {
  x: number;
  y: number;
  z: number;
  hx: number;
  hy: number;
  hz: number;
  kind: BoxKind;
  /** Index of the breakable object this belongs to. Set by Scenery. */
  piece?: number;
}

export interface EnemyZone {
  x: number;
  z: number;
  radius: number;
  count: number;
}

export interface Spawn {
  x: number;
  z: number;
  yaw: number;
}

export interface VehicleSpawn extends Spawn {
  kind: "jeep" | "truck";
  team: 0 | 1;
}

export interface GameMap {
  name: string;
  /** Side length in metres. The map is centred on the origin. */
  size: number;
  /** Height samples per side. */
  samples: number;
  heights: Float32Array;
  /** What is solid right now. Scenery replaces this array when something breaks. */
  boxes: Box[];
  zones: EnemyZone[];
  spawns: [Spawn, Spawn];
  vehicles: VehicleSpawn[];
}

export interface WorldHit {
  t: number;
  kind: "ground" | BoxKind;
  /** The solid that was hit, unless it was the ground. */
  box?: Box;
}

export const STEP_HEIGHT = 0.4;

/** Terrain height. Interpolates on the same triangles the client draws. */
export function terrainHeight(map: GameMap, x: number, z: number): number {
  const n = map.samples;
  const cell = map.size / (n - 1);
  const gx = clamp((x + map.size / 2) / cell, 0, n - 1.001);
  const gz = clamp((z + map.size / 2) / cell, 0, n - 1.001);
  const ix = Math.floor(gx);
  const iz = Math.floor(gz);
  const fx = gx - ix;
  const fz = gz - iz;
  const h = map.heights;
  const h10 = h[iz * n + ix + 1];
  const h01 = h[(iz + 1) * n + ix];
  if (fx + fz < 1) {
    const h00 = h[iz * n + ix];
    return h00 + (h10 - h00) * fx + (h01 - h00) * fz;
  }
  const h11 = h[(iz + 1) * n + ix + 1];
  return h11 + (h01 - h11) * (1 - fx) + (h10 - h11) * (1 - fz);
}

/** Highest surface at or below `feetY` plus one step, so soldiers can stand on low props. */
export function standingHeight(map: GameMap, x: number, z: number, feetY: number): number {
  let top = terrainHeight(map, x, z);
  for (const b of map.boxes) {
    const boxTop = b.y + b.hy;
    if (
      boxTop > top &&
      boxTop <= feetY + STEP_HEIGHT &&
      Math.abs(x - b.x) <= b.hx &&
      Math.abs(z - b.z) <= b.hz
    ) {
      top = boxTop;
    }
  }
  return top;
}

function rayBox(o: Vec3, d: Vec3, b: Box, max: number): number {
  let near = 0;
  let far = max;
  for (const axis of ["x", "y", "z"] as const) {
    const half = axis === "x" ? b.hx : axis === "y" ? b.hy : b.hz;
    const offset = b[axis] - o[axis];
    if (Math.abs(d[axis]) < 1e-9) {
      if (Math.abs(offset) > half) return Infinity;
      continue;
    }
    const a = (offset - half) / d[axis];
    const c = (offset + half) / d[axis];
    near = Math.max(near, Math.min(a, c));
    far = Math.min(far, Math.max(a, c));
    if (near > far) return Infinity;
  }
  return near;
}

function rayTerrain(map: GameMap, o: Vec3, d: Vec3, max: number): number {
  const step = 1;
  const above = (t: number) => o.y + d.y * t - terrainHeight(map, o.x + d.x * t, o.z + d.z * t);
  if (above(0) < 0) return 0;
  let prev = 0;
  for (let t = Math.min(step, max); ; t = Math.min(t + step, max)) {
    if (above(t) < 0) {
      let lo = prev;
      let hi = t;
      for (let i = 0; i < 8; i++) {
        const mid = (lo + hi) / 2;
        if (above(mid) < 0) hi = mid;
        else lo = mid;
      }
      return hi;
    }
    if (t >= max) return Infinity;
    prev = t;
  }
}

/** First terrain or prop surface along a ray, or null when the ray is clear up to `max`. */
export function raycastWorld(map: GameMap, o: Vec3, d: Vec3, max: number): WorldHit | null {
  let best: WorldHit | null = null;
  let limit = max;
  for (const b of map.boxes) {
    const t = rayBox(o, d, b, limit);
    if (t < limit) {
      limit = t;
      best = { t, kind: b.kind, box: b };
    }
  }
  const ground = rayTerrain(map, o, d, limit);
  return ground < limit ? { t: ground, kind: "ground" } : best;
}

export function hasLineOfSight(map: GameMap, from: Vec3, to: Vec3): boolean {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dz = to.z - from.z;
  const len = Math.hypot(dx, dy, dz);
  if (len < 0.01) return true;
  return raycastWorld(map, from, { x: dx / len, y: dy / len, z: dz / len }, len) === null;
}

// ---------------------------------------------------------------------------
// Desert map
// ---------------------------------------------------------------------------

type Side = "n" | "s" | "e" | "w";

interface Pad {
  x: number;
  z: number;
  r: number;
}

function valueNoise(seed: number): (x: number, z: number) => number {
  const random = seededRandom(seed);
  const table = Array.from({ length: 256 }, random);
  const at = (ix: number, iz: number) => table[(ix * 73 + iz * 151) & 255];
  const smooth = (t: number) => t * t * (3 - 2 * t);
  return (x, z) => {
    const ix = Math.floor(x);
    const iz = Math.floor(z);
    const fx = smooth(x - ix);
    const fz = smooth(z - iz);
    return lerp(
      lerp(at(ix, iz), at(ix + 1, iz), fx),
      lerp(at(ix, iz + 1), at(ix + 1, iz + 1), fx),
      fz,
    );
  };
}

export function createDesertMap(): GameMap {
  const size = 180;
  const samples = 91;
  const map: GameMap = {
    name: "Desert outpost",
    size,
    samples,
    heights: new Float32Array(samples * samples),
    boxes: [],
    zones: [
      { x: 0, z: -18, radius: 15, count: 5 },
      { x: -48, z: 6, radius: 10, count: 3 },
      { x: 46, z: -34, radius: 11, count: 3 },
      { x: 4, z: -62, radius: 10, count: 2 },
    ],
    spawns: [
      { x: 0, z: 66, yaw: 0 },
      { x: 0, z: -70, yaw: Math.PI },
    ],
    vehicles: [
      { kind: "jeep", x: 9.5, z: 65, yaw: 0, team: 0 },
      { kind: "truck", x: -8, z: 66, yaw: 0, team: 0 },
      { kind: "jeep", x: -9.5, z: -70, yaw: Math.PI, team: 1 },
      { kind: "truck", x: 10.5, z: -71, yaw: Math.PI, team: 1 },
    ],
  };

  const pads: Pad[] = [
    { x: 0, z: -18, r: 20 },
    { x: -48, z: 6, r: 11 },
    { x: 46, z: -34, r: 12 },
    { x: 0, z: 66, r: 7 },
    { x: 0, z: -70, r: 7 },
  ];
  const noise = valueNoise(1991);
  const raw = (x: number, z: number) => {
    const edge = Math.max(Math.abs(x), Math.abs(z)) / (size / 2);
    const rim = clamp((edge - 0.82) / 0.18, 0, 1);
    return (
      noise(x / 34 + 20, z / 34 + 20) * 7 +
      noise(x / 13 + 50, z / 13 + 50) * 1.6 +
      rim * rim * (14 + noise(x / 9 + 80, z / 9 + 80) * 9)
    );
  };
  const cell = size / (samples - 1);
  for (let iz = 0; iz < samples; iz++) {
    for (let ix = 0; ix < samples; ix++) {
      const x = ix * cell - size / 2;
      const z = iz * cell - size / 2;
      let h = raw(x, z);
      for (const p of pads) {
        const t = clamp((Math.hypot(x - p.x, z - p.z) - p.r) / 12, 0, 1);
        h = lerp(raw(p.x, p.z), h, t * t * (3 - 2 * t));
      }
      map.heights[iz * samples + ix] = h;
    }
  }

  const ground = (x: number, z: number) => terrainHeight(map, x, z);
  const add = (
    kind: BoxKind,
    x: number,
    z: number,
    w: number,
    h: number,
    d: number,
    base = ground(x, z) - 0.15,
  ) => map.boxes.push({ x, y: base + h / 2, z, hx: w / 2, hy: h / 2, hz: d / 2, kind });

  /** Four walls with one doorway and a window on each other side, plus a flat roof. */
  const building = (cx: number, cz: number, w: number, d: number, door: Side, kind: BoxKind) => {
    const base = ground(cx, cz) - 0.15;
    const h = 3;
    const thick = 0.3;
    for (const side of ["n", "s", "e", "w"] as const) {
      const alongX = side === "n" || side === "s";
      const length = alongX ? w : d - thick * 2;
      const fixed = (side === "n" || side === "w" ? -1 : 1) * ((alongX ? d : w) / 2 - thick / 2);
      const gap = side === door ? 2 : 1.4;
      const piece = (offset: number, len: number, y0: number, y1: number) =>
        add(
          kind,
          cx + (alongX ? offset : fixed),
          cz + (alongX ? fixed : offset),
          alongX ? len : thick,
          y1 - y0,
          alongX ? thick : len,
          base + y0,
        );
      const flank = (length - gap) / 2;
      piece(-(gap + flank) / 2, flank, 0, h);
      piece((gap + flank) / 2, flank, 0, h);
      piece(0, gap, side === door ? 2.35 : 2.1, h);
      if (side !== door) piece(0, gap, 0, 1.15);
    }
    add("roof", cx, cz, w + 0.5, 0.2, d + 0.5, base + h);
  };

  // Central compound: perimeter wall with two gates, three buildings.
  const perimeter = (x: number, z: number, w: number, d: number) => add("wall", x, z, w, 2.2, d);
  perimeter(-11, -2, 14, 0.4);
  perimeter(11, -2, 14, 0.4);
  perimeter(-11, -36, 14, 0.4);
  perimeter(11, -36, 14, 0.4);
  perimeter(-18, -19, 0.4, 34);
  perimeter(18, -28, 0.4, 16);
  perimeter(18, -9, 0.4, 14);
  building(-10, -26, 9, 7, "e", "wall");
  building(9, -11, 8, 7, "w", "wall");
  building(9, -28, 7, 6, "s", "metal");

  building(-50, 3, 8, 6, "e", "metal");
  building(50, -36, 8, 7, "w", "wall");
  building(40, -28, 5, 5, "s", "metal");

  for (const [x, z, w, h, d] of [
    [-3, -13, 1.3, 1.2, 1.3],
    [-1.6, -13.2, 1.2, 1.1, 1.2],
    [2, -22, 1.3, 1.2, 1.3],
    [-13, -8, 1.4, 1.3, 1.4],
    [-44, 9, 1.3, 1.2, 1.3],
    [-43.6, 0, 1.3, 1.2, 1.3],
    [44, -40, 1.3, 1.2, 1.3],
    [3, -60, 1.3, 1.2, 1.3],
  ]) {
    add("crate", x, z, w, h, d);
  }
  for (const [x, z, w, d] of [
    [-4.5, 3, 4, 0.9],
    [5, 3, 4, 0.9],
    [-40, 12, 0.9, 4],
    [-41, -4, 4, 0.9],
    [36, -36, 0.9, 4],
    [-4, 58, 4, 0.9],
    [5, 58, 4, 0.9],
    [-5, -63, 4, 0.9],
    [6, -64, 4, 0.9],
    [-14, 26, 4, 0.9],
    [15, 20, 4, 0.9],
  ]) {
    add("sandbag", x, z, w, 1.2, d);
  }

  // Scatter rocks and palms, keeping clear of pads so bases stay readable.
  const random = seededRandom(77);
  let placed = 0;
  while (placed < 70) {
    const x = (random() - 0.5) * (size - 24);
    const z = (random() - 0.5) * (size - 24);
    const shape = random();
    const scale = random();
    if (pads.some((p) => Math.hypot(x - p.x, z - p.z) < p.r + 2)) continue;
    if (map.vehicles.some((v) => Math.hypot(x - v.x, z - v.z) < 7)) continue;
    if (placed < 42) {
      // Sink rocks so sloping ground never exposes their undersides.
      const sunk = 0.8;
      const height = 0.9 + scale * 1.9 + sunk;
      add("rock", x, z, 1.4 + shape * 3, height, 1.3 + (1 - shape) * 2.6, ground(x, z) - sunk);
    } else {
      add("trunk", x, z, 0.4, 4.6 + scale * 2, 0.4);
    }
    placed++;
  }

  // Light walls and fuel drums. Added last, so the scatter above stays where it was.
  for (const [x, z, w, d] of [
    [10, 50, 5, 0.24],
    [-9, 12, 6, 0.24],
    [13, 9, 0.24, 5],
    [-45, -7, 5, 0.24],
    [43, -23, 0.24, 5],
    [-5, -9, 4, 0.24],
    [4.5, -18, 0.24, 4],
  ]) {
    add("brick", x, z, w, 1.25, d);
  }
  for (const [x, z, w, d] of [
    [-10, 50, 6, 0.1],
    [-20, 8, 0.1, 6],
    [24, -4, 0.1, 6],
    [-37, 2, 0.1, 5],
    [53, -28, 5, 0.1],
    [-13, -14, 5, 0.1],
  ]) {
    add("fence", x, z, w, 1.65, d);
  }
  for (const [x, z] of [
    [13.5, 48.6],
    [-6.2, 49],
    [-13.6, -4],
    [14.6, -4],
    [3.4, -24.6],
    [4.1, -25.2],
    [13.6, -29.5],
    [-12.5, -20.6],
    [-45, 7.4],
    [44.6, -31.6],
    [45.3, -31.1],
    [4.6, -61],
  ]) {
    add("barrel", x, z, 0.62, 1.05, 0.62);
  }
  return map;
}
