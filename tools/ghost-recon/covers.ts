import { type CoverRow, type Level, Part } from "../../shared/level.ts";
import { cut } from "../../shared/triangles.ts";

/** Width of the upright strips that walls are looked at in. */
const STRIP = 0.25;
/** Lower than this nothing hides anyone, and higher than this it makes no difference. */
const [LOWEST, HIGHEST] = [0.7, 3];

/** Upright walls that somebody can stand at, for soldiers to take cover behind. */
export function findCovers(level: Level): CoverRow[] {
  const { mesh: { points, corners }, parts } = level;
  const upright: { t: number; nx: number; nz: number }[] = [];
  for (let t = 0; t < parts.length; t++) {
    if (!(parts[t] & Part.Wall) || !(parts[t] & Part.Shot)) continue;
    const n = level.normal(t);
    const flat = Math.hypot(n.x, n.z);
    if (flat < 0.97) continue;
    // Both sides of a wall count, so which way it faces doesn't matter.
    const side = n.x > 1e-3 || (n.x > -1e-3 && n.z > 0) ? 1 : -1;
    upright.push({ t, nx: (n.x / flat) * side, nz: (n.z / flat) * side });
  }

  // Join triangles that share a corner and lie in the same plane.
  const joined = upright.map((_, i) => i);
  const root = (i: number): number => {
    while (joined[i] !== i) i = joined[i] = joined[joined[i]];
    return i;
  };
  const byCorner = new Map<string, number[]>();
  upright.forEach(({ t, nx, nz }, i) => {
    for (let k = 0; k < 3; k++) {
      const at = corners[t * 3 + k] * 3;
      const key = [0, 1, 2].map((a) => Math.round(points[at + a] * 20)).join();
      const list = byCorner.get(key) ?? [];
      for (const o of list) if (upright[o].nx * nx + upright[o].nz * nz > 0.995) joined[root(i)] = root(o);
      list.push(i);
      byCorner.set(key, list);
    }
  });

  const rows: CoverRow[] = [];
  for (const wall of Map.groupBy(upright.keys(), root).values()) rows.push(...coversOf(level, wall.map((i) => upright[i])));
  return rows;
}

function coversOf(level: Level, wall: { t: number; nx: number; nz: number }[]): CoverRow[] {
  let [nx, nz] = [0, 0];
  for (const w of wall) [nx, nz] = [nx + w.nx, nz + w.nz];
  const length = Math.hypot(nx, nz);
  [nx, nz] = [nx / length, nz / length];
  // Along the wall, and out of it.
  const [ux, uz] = [-nz, nx];
  const { points, corners } = level.mesh;
  let out = 0;
  let [from, to] = [Infinity, -Infinity];
  const flat = wall.map(({ t }) =>
    [0, 1, 2].flatMap((k) => {
      const at = corners[t * 3 + k] * 3;
      const [x, y, z] = [points[at], points[at + 1], points[at + 2]];
      const u = x * ux + z * uz;
      [from, to] = [Math.min(from, u), Math.max(to, u)];
      out += (x * nx + z * nz) / (wall.length * 3);
      return [u, y, 0];
    }),
  );
  if (to - from < 0.4 || to - from > 400) return [];

  const count = Math.max(1, Math.round((to - from) / STRIP));
  const width = (to - from) / count;
  const strips: [low: number, high: number][][] = Array.from({ length: count }, () => []);
  for (const p of flat) {
    const [a, b] = [Math.min(p[0], p[3], p[6]), Math.max(p[0], p[3], p[6])];
    for (let i = Math.max(0, Math.floor((a - from) / width)); i < count && from + i * width < b; i++) {
      // Only what reaches all the way across the middle of the strip.
      const middle = from + (i + 0.5) * width;
      const slice = cut(cut(p, 0, middle - 0.01, 1), 0, middle + 0.01, -1);
      if (slice.length === 0) continue;
      const heights = slice.filter((_, k) => k % 3 === 1);
      strips[i].push([Math.min(...heights), Math.max(...heights)]);
    }
  }

  const rows: CoverRow[] = [];
  let open: { start: number; low: number; high: number } | null = null;
  const close = (end: number) => {
    if (open && (end - open.start) * width >= 0.4) {
      const [a, b] = [from + open.start * width, from + end * width];
      const u = (a + b) / 2;
      const round = (v: number, by = 100) => Math.round(v * by) / by;
      rows.push([round(u * ux + out * nx), round(u * uz + out * nz), round(Math.atan2(-uz, ux), 1000), round((b - a) / 2), round(open.low), round(open.high)]);
    }
    open = null;
  };
  strips.forEach((list, i) => {
    const u = from + (i + 0.5) * width;
    const found = coverIn(level, merged(list), u * ux + out * nx, u * uz + out * nz, nx, nz);
    if (open && found && Math.abs(open.low - found[0]) < 0.6 && Math.abs(open.high - found[1]) < 0.12) return;
    close(i);
    if (found) open = { start: i, low: found[0], high: found[1] };
  });
  close(count);
  return rows;
}

function merged(list: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (const [low, high] of list.sort((a, b) => a[0] - b[0])) {
    const last = out.at(-1);
    if (last && low <= last[1] + 0.05) last[1] = Math.max(last[1], high);
    else out.push([low, high]);
  }
  return out;
}

/** The part of a wall that covers somebody standing on either side of it. */
function coverIn(level: Level, spans: [number, number][], x: number, z: number, nx: number, nz: number): [number, number] | null {
  for (const [low, high] of spans) {
    for (const side of [1, -1]) {
      const y = level.placeAt(x + nx * side * 0.5, z + nz * side * 0.5, low, 0.5) ?? level.placeAt(x + nx * side * 0.5, z + nz * side * 0.5, high - 1, 0.5);
      if (y !== null && low <= y + 0.45 && high >= y + LOWEST) return [low, Math.min(high, y + HIGHEST)];
    }
  }
  return null;
}
