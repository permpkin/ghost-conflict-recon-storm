import { clamp, lerp } from "./math";

/** Moves that take over the whole body: a slide into prone or a roll into a crouch at a run, and a vault over something low. */
export const Dive = { None: 0, Slide: 1, Roll: 2, Vault: 3 } as const;
export type DiveKind = 0 | 1 | 2 | 3;

/** Slower than this and they just kneel or lie down. Only sprinting is faster. */
export const DIVE_SPEED = 4.8;
/** Seconds from leaving the feet to being in control again. */
export const DIVE_TIME = [0, 1, 0.75, 0.65] as const;
/** Share of a vault spent getting up to the height of the obstacle. */
export const VAULT_CLIMB = 0.36;
/** Share of a slide spent in the air. */
const FLIGHT = 0.3;

/** How quickly the ground takes speed off, per second. */
export function diveDrag(kind: DiveKind, progress: number): number {
  if (kind === Dive.Vault) return 0;
  if (kind === Dive.Roll) return 0.9;
  return progress < FLIGHT ? 0 : 3.2;
}

export interface DivePose {
  /** Forward rotation of the body: 0 upright, a quarter turn face down, a full turn after a roll. */
  pitch: number;
  /** Hips above the ground, and ahead of where the soldier stands. */
  hipY: number;
  hipForward: number;
  /** 0 stretched out, 1 tucked into a ball. */
  curl: number;
}

const ease = (v: number) => {
  const t = clamp(v, 0, 1);
  return t * t * (3 - 2 * t);
};

/** Shape of the body partway through a dive. Hit tests and the drawn soldier both follow it. */
export function divePose(kind: DiveKind, progress: number): DivePose {
  if (kind === Dive.Slide) {
    const down = ease(progress / FLIGHT);
    return {
      pitch: lerp(0.35, 1.45, down),
      hipY: lerp(0.88, 0.17, down) + 0.3 * Math.sin(Math.PI * clamp(progress / FLIGHT, 0, 1)),
      hipForward: -0.3 * down,
      curl: 0,
    };
  }
  if (kind === Dive.Vault) {
    // Bent over the top with the legs drawn up, then reaching down for the ground.
    const over = ease(progress / VAULT_CLIMB) * ease((1 - progress) / 0.35);
    return { pitch: 0.2 + 0.3 * over, hipY: lerp(0.88, 0.45, over), hipForward: 0, curl: 0.85 * over };
  }
  const turn = clamp((progress - 0.03) / 0.87, 0, 1);
  const pitch = lerp(0.35, Math.PI * 2 + 0.22, lerp(turn, ease(turn), 0.5));
  const curl = ease(progress / 0.25) * ease((1 - progress) / 0.3);
  // The hips circle the middle of the ball.
  return {
    pitch,
    hipY: lerp(lerp(0.85, 0.44, ease(progress * 2)), 0.42 - 0.2 * Math.cos(pitch), curl),
    hipForward: -0.2 * Math.sin(pitch) * curl,
    curl,
  };
}

/** Points along the body: distance ahead and height above the ground. */
export function divePoints(kind: DiveKind, progress: number) {
  const { pitch, hipY, hipForward, curl } = divePose(kind, progress);
  const from = (f: number, y: number, angle: number, length: number) => ({
    f: f + Math.sin(angle) * length,
    y: Math.max(0.13, y + Math.cos(angle) * length),
  });
  const hips = { f: hipForward, y: hipY };
  const chest = from(hips.f, hips.y, pitch + 0.55 * curl, 0.42);
  return {
    hips,
    chest,
    head: from(chest.f, chest.y, pitch + 1.3 * curl, 0.33),
    feet: from(hips.f, hips.y, pitch + Math.PI - 1.1 * curl, 0.85 * (1 - 0.45 * curl)),
  };
}
