import type { HitZone } from "./soldier";

/**
 * What bullets do to people follows from the round and the distance, never from chance. All numbers to tune are here:
 * the rounds, and the energy it takes to do each thing.
 */

export interface Calibre {
  label: string;
  /** Weight of the bullet in grams, and its speed at the muzzle in metres per second. */
  grams: number;
  speed: number;
  /** Metres after which it has 37% of that speed left. A third of the real distance, because fights here are closer. */
  fade: number;
}

export const CALIBRES = {
  "9mm": { label: "9 mm", grams: 8, speed: 360, fade: 155 },
  "44": { label: ".44 Magnum", grams: 15.6, speed: 440, fade: 140 },
  "5.45": { label: "5.45 mm", grams: 3.4, speed: 900, fade: 250 },
  "5.56": { label: "5.56 mm", grams: 4, speed: 920, fade: 250 },
  "7.62x39": { label: "7.62 × 39 mm", grams: 7.9, speed: 715, fade: 250 },
  "7.62x51": { label: "7.62 × 51 mm", grams: 9.5, speed: 840, fade: 390 },
  "50": { label: ".50 cal", grams: 42, speed: 890, fade: 800 },
  "30mm": { label: "30 mm", grams: 390, speed: 880, fade: 1500 },
  "120mm": { label: "120 mm", grams: 8000, speed: 1400, fade: 3000 },
} as const satisfies Record<string, Calibre>;
export type CalibreId = keyof typeof CALIBRES;

export type Limb = "arm" | "leg";
/** What a bullet can tear off. */
export type Torn = Limb | "head";

/** Energy that kills wherever it hits, unless the target can be revived. Only a .50 cal and up has it. */
export const DEADLY = 5000;
/** Energy in joules that takes a part off. All of these are deadly. */
const TEARS: Record<Torn, number> = { arm: 13_000, leg: 14_500, head: 10_000 };
/** Share of that energy which is enough on someone whom the damage kills anyway. */
const WHEN_DYING = 0.2;

/** Energy of a round with a force of 1, that of a 5.56 mm at the muzzle. */
const UNIT = 1693;
const MOST_FORCE = 5;

/** Speed left after a distance in metres, as a share of that at the muzzle. */
const speedLeft = (id: CalibreId, distance: number): number => Math.exp(-distance / CALIBRES[id].fade);

/** In joules. */
export function energyAt(id: CalibreId, distance: number): number {
  const { grams, speed } = CALIBRES[id];
  return (grams / 2000) * (speed * speedLeft(id, distance)) ** 2;
}

/** How hard a round shoves, twists and unbalances whoever it hits. */
export const forceAt = (id: CalibreId, distance: number): number => Math.min(MOST_FORCE, Math.sqrt(energyAt(id, distance) / UNIT));

/** Share of a weapon's damage that is left. It fades half as fast as the speed. */
export const damageLeft = (id: CalibreId, distance: number): number => Math.sqrt(speedLeft(id, distance));

/** Sideways distance from the spine, as the shooter sees it, past which a hit takes the shoulder or arm. In metres. */
const SHOULDER = 0.14;
export const partHit = (zone: HitZone, aside: number): Torn | null =>
  zone === "head" ? "head" : zone === "legs" ? "leg" : aside > SHOULDER ? "arm" : null;

/** Whether a round takes this part off, on someone its damage kills anyway or on anyone. */
export const tearsOff = (part: Torn, joules: number, dying: boolean): boolean => joules >= TEARS[part] * (dying ? WHEN_DYING : 1);
