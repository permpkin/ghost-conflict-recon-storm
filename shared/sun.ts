import { climateOf, type Weather } from "./conditions";
import { clamp, lerp, type Vec3 } from "./math";

const smooth = (t: number) => t * t * (3 - 2 * t);
const smoothstep = (lo: number, hi: number, v: number) => smooth(clamp((v - lo) / (hi - lo), 0, 1));

/** Height of the sun, from -1 at midnight to 1 at noon. */
export const sunHeight = (hour: number) => Math.sin(((hour - 6) / 12) * Math.PI);
/** 0 at night, 1 in full daylight. */
export const daylight = (hour: number) => smoothstep(-0.2, 0.25, sunHeight(hour));

/** Dark enough for lamps to be on. */
export const isDark = (map: { hour: number; weather?: Weather }): boolean => daylight(map.hour) * lerp(0.6, 1, climateOf(map).sun) < 0.7;

/** Unit vector toward the sun, or the moon at night. */
export function sunDirection(hour: number): Vec3 {
  const turn = ((hour - 6) / 12) * Math.PI;
  const [x, y, z] = daylight(hour) > 0.02 ? [Math.cos(turn), Math.max(0.22, sunHeight(hour) * 1.1), -0.6] : [0.55, 0.85, -0.45];
  const len = Math.hypot(x, y, z);
  return { x: x / len, y: y / len, z: z / len };
}
