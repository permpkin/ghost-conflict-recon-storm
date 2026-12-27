import { type CalibreId, forceAt } from "./ballistics";
import type { Outfit } from "./loadout";

/** Everything that decides what a silencer does. It also hides the flash, so shooting doesn't give a hiding soldier away. */
export const SILENCER = {
  /** Share of the damage that is left. Silenced rounds only kill outright in the head, and never tear anything off, whatever the calibre. */
  damage: 0.5,
  /** Metres that a shot can be heard, plus so many more for the force of the round: 15 m for 9 mm, 18 m for 5.56 mm, 30 m for .50 cal. */
  least: 11.8,
  perForce: 5.8,
  /** Whoever is this close to where a bullet lands goes to see what that was. */
  thud: 4,
  /** Someone who is hit and lives knows only roughly where it came from: this much error for each metre. */
  error: 0.3,
  /** Seconds it takes to screw on or off, without shooting. */
  fit: 0.8,
} as const;

/** Recordings from before there were silencers don't say. */
export const isSilenced = (outfit: Outfit): boolean => outfit.silencer === "on";

/** How far a silenced shot carries, in metres. */
export const silencedReach = (calibre: CalibreId): number => Math.round(SILENCER.least + SILENCER.perForce * forceAt(calibre, 0));
