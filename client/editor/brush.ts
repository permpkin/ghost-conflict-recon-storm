import { WHITE } from "../../shared/map-file";
import { clamp } from "../../shared/math";
import { coat, type Surface } from "../../shared/surface";

export const BRUSHES = ["raise", "lower", "smooth", "level", "paint", "roughen"] as const;
export type Brush = (typeof BRUSHES)[number];

export interface Stroke {
  brush: Brush;
  /** Centre and radius in samples. */
  x: number;
  z: number;
  radius: number;
  /** Share of full effect for this dab, 0 to 1. */
  amount: number;
  /** Grey level to reach, for "level" and "paint". */
  target: number;
}

/** Dab a soft round brush on a square greyscale map. */
export function dab(levels: Uint16Array, n: number, { brush, x, z, radius, amount, target }: Stroke, random = Math.random): void {
  const [x0, x1] = [Math.max(0, Math.ceil(x - radius)), Math.min(n - 1, Math.floor(x + radius))];
  const [z0, z1] = [Math.max(0, Math.ceil(z - radius)), Math.min(n - 1, Math.floor(z + radius))];
  // Smoothing reads neighbours, so it needs the values from before this dab.
  const before = brush === "smooth" ? levels.slice() : levels;
  for (let iz = z0; iz <= z1; iz++) {
    for (let ix = x0; ix <= x1; ix++) {
      const d = Math.hypot(ix - x, iz - z) / radius;
      if (d >= 1) continue;
      const share = amount * (1 - d * d) ** 2;
      const i = iz * n + ix;
      const old = before[i];
      let next = old;
      if (brush === "raise") next = old + share * WHITE;
      else if (brush === "lower") next = old - share * WHITE;
      else if (brush === "roughen") next = old + (random() - 0.5) * share * WHITE;
      else next = old + ((brush === "smooth" ? around(before, n, ix, iz) : target) - old) * Math.min(1, share * 12);
      levels[i] = clamp(Math.round(next), 0, WHITE);
    }
  }
}

/** Brush a surface on. It covers fully in the middle and fades out over the outer part, however long this goes on. */
export function brushOn(
  ground: Uint16Array, n: number,
  { surface, x, z, radius, cover }: Pick<Stroke, "x" | "z" | "radius"> & { surface: Surface | null; cover: number },
): void {
  for (let iz = Math.max(0, Math.ceil(z - radius)); iz <= Math.min(n - 1, z + radius); iz++) {
    for (let ix = Math.max(0, Math.ceil(x - radius)); ix <= Math.min(n - 1, x + radius); ix++) {
      const share = cover * Math.min(1, (1 - Math.hypot(ix - x, iz - z) / radius) * 2);
      if (share > 0) ground[iz * n + ix] = coat(ground[iz * n + ix], surface, share);
    }
  }
}

function around(levels: Uint16Array, n: number, x: number, z: number): number {
  let sum = 0;
  let count = 0;
  for (let iz = Math.max(0, z - 1); iz <= Math.min(n - 1, z + 1); iz++) {
    for (let ix = Math.max(0, x - 1); ix <= Math.min(n - 1, x + 1); ix++) {
      sum += levels[iz * n + ix];
      count++;
    }
  }
  return sum / count;
}

/** Cut a square map down to its middle, or put bare ground around it, to reach another number of samples per side. */
export function reframe(samples: Uint16Array, from: number, to: number): Uint16Array {
  const shift = (from - to) / 2;
  const inside = (i: number) => i >= 0 && i < from;
  return Uint16Array.from({ length: to * to }, (_, i) => {
    const [x, z] = [(i % to) + shift, Math.floor(i / to) + shift];
    return inside(x) && inside(z) ? samples[z * from + x] : 0;
  });
}

/** Like `reframe`, for heights. Added land starts as high as the old edge and evens out to its average within `blend` samples. */
export function reframeLevels(levels: Uint16Array, from: number, to: number, blend: number): Uint16Array {
  const shift = (from - to) / 2;
  const at = (i: number) => clamp(i + shift, 0, from - 1);
  let sum = 0;
  for (let i = 0; i < from; i++) sum += levels[i] + levels[(from - 1) * from + i] + levels[i * from] + levels[i * from + from - 1];
  const mean = sum / (from * 4);
  const middle = (to - 1) / 2;
  return Uint16Array.from({ length: to * to }, (_, i) => {
    const v = levels[at(Math.floor(i / to)) * from + at(i % to)];
    const beyond = Math.max(Math.abs((i % to) - middle), Math.abs(Math.floor(i / to) - middle)) - (from - 1) / 2;
    const t = clamp(beyond / blend, 0, 1);
    return Math.round(v + (mean - v) * t * t * (3 - 2 * t));
  });
}
