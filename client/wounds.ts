import { clamp } from "../shared/math";
import type { PartName } from "./skeleton";

/** Joints that can come apart. The belly divides the body in two. */
export const TEARABLE = ["head", "armR", "armL", "foreR", "foreL", "legR", "legL", "shinR", "shinL", "belly"] as const;
export type Tear = (typeof TEARABLE)[number];

/** What a deadly hit does to a body. */
export interface Toll {
  /** Torn off, and lying around. */
  off: Tear[];
  /** Nothing left of it. */
  gone: Tear[];
}

const LIMBS = TEARABLE.filter((n) => n !== "head" && n !== "belly");
/** Force of a blast at its very centre. */
const FULL_BLAST = 6;
/** Closer to the centre than this, in shares of that force, nothing holds together. */
const BURST = 0.78;
const MAIM = 0.35;

export const isBurst = (toll: Toll): boolean => toll.off.includes("belly");

/** What a shot that killed someone tears off. `random` has to come from the hit, so that everyone sees the same. */
export function tollOfShot(part: PartName, force: number, random: () => number): Toll {
  if (part === "head") return { off: [], gone: random() < (force - 0.5) / 1.2 ? ["head"] : [] };
  const at = part === "footR" ? "shinR" : part === "footL" ? "shinL" : part;
  const limb = LIMBS.find((n) => n === at);
  return { off: limb && random() < (force - 0.45) * 0.7 ? [limb] : [], gone: [] };
}

/** What an explosion tears off, by how hard it hit. */
export function tollOfBlast(force: number, random: () => number): Toll {
  const share = force / FULL_BLAST;
  if (share < MAIM) return { off: [], gone: [] };
  if (share >= BURST) {
    const gone = TEARABLE.filter((n) => n !== "belly" && random() < 0.3);
    return { off: TEARABLE.filter((n) => !gone.includes(n)), gone };
  }
  const left = [...LIMBS];
  const count = 1 + Math.floor(clamp((share - MAIM) / (BURST - MAIM), 0, 0.99) * 3);
  return { off: Array.from({ length: count }, () => left.splice(Math.floor(random() * left.length), 1)[0]), gone: [] };
}
