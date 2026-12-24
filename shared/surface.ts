import type { GameMap } from "./map";
import { clamp } from "./math";

/** What the ground can be painted with. Saved maps refer to these by position, so only add to the end. */
export const SURFACES = ["grass", "dirt", "mud", "rubble", "sand", "rock", "snow", "tarmac"] as const;
export type Surface = (typeof SURFACES)[number];

/**
 * Painted ground has one 16-bit number per terrain sample: two surfaces, `under` and `over`, and how far `over`
 * covers `under`, from 0 to 255. Surface 0 is the landscape's own ground and 1 is the first in SURFACES, so
 * untouched ground is all zeros.
 */
export const mixOf = (under: number, over: number, cover: number) => (under << 12) | (over << 8) | cover;
export const splitMix = (v: number) => ({ under: v >> 12, over: (v >> 8) & 15, cover: v & 255 });

/** Whether this only names surfaces that exist. Saved maps are untrusted. */
export const isMix = (v: number): boolean => {
  const { under, over } = splitMix(v);
  return under <= SURFACES.length && over <= SURFACES.length;
};

/** Number used for a surface in a mix. Null is the landscape's own ground. */
export const surfaceId = (s: Surface | null) => (s === null ? 0 : SURFACES.indexOf(s) + 1);

/** Paint one sample so that a surface covers at least `share` of it. Going over it again changes nothing. */
export function coat(v: number, surface: Surface | null, share: number): number {
  const id = surfaceId(surface);
  const want = Math.round(clamp(share, 0, 1) * 255);
  let { under, over, cover } = splitMix(v);
  if (id === under && id === over) return v;
  if (id === under) cover = Math.min(cover, 255 - want);
  else if (id === over) cover = Math.max(cover, want);
  else {
    // Only two fit, so the one there is least of makes way once the new one outweighs it.
    if (want <= Math.min(cover, 255 - cover)) return v;
    if (cover > 127) under = over;
    [over, cover] = [id, want];
  }
  if (cover === 0) return mixOf(under, under, 0);
  return cover === 255 ? mixOf(over, over, 0) : mixOf(under, over, cover);
}

/** What someone stands on, or null for the landscape's own ground. Roads lie on top of any paint. */
export function surfaceAt(map: GameMap, x: number, z: number, near?: number): Surface | null {
  if (map.level) return map.level.surfaceAt(x, z, near);
  if (!map.ground) return null;
  const n = map.samples;
  const at = (v: number) => clamp(Math.round(((v + map.size / 2) / map.size) * (n - 1)), 0, n - 1);
  const { under, over, cover } = splitMix(map.ground[at(z) * n + at(x)]);
  const id = cover > 127 ? over : under;
  if (id === 0 || map.roads.some((r) => Math.abs(x - r.x) < r.w / 2 && Math.abs(z - r.z) < r.d / 2)) return null;
  return SURFACES[id - 1];
}

/** How much louder footsteps are on each surface. */
export const FOOTFALL: Partial<Record<Surface, number>> = { rubble: 1.3, grass: 0.85, mud: 1.1 };
/** Share of speed that a vehicle loses per second on each surface. */
export const WHEEL_DRAG: Partial<Record<Surface, number>> = { mud: 0.3, snow: 0.12, sand: 0.08 };
