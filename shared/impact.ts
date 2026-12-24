import { Dive } from "./dive";
import { clamp, type Vec3 } from "./math";
import { type Body, DT, type HitZone, Stance } from "./soldier";

/** Seconds on the ground, then seconds spent getting up. No control during either. */
export const LIE_TIME = 1.7;
export const RISE_TIME = 1.2;

const SPRING = 80;
const DAMPING = 8;
const MAX_TWIST = 1.2;
const MAX_TILT = 0.5;
/** How fast poise returns, per second. */
const RECOVERY = 0.6;
const BALANCE_COST: Record<HitZone, number> = { head: 0.45, body: 0.4, legs: 0.6 };

export const isKnockedDown = (b: { knock: number }) => b.knock > 0;

export interface Push {
  /** Where the hit landed. */
  at: Vec3;
  /** Which way it was going. */
  dir: Vec3;
  /** An assault rifle round is 1. */
  force: number;
}

/**
 * Shove a soldier. `maxSpread` is the widest their own weapon's aim can get.
 * An off-centre hit turns the torso, a head-on hit rocks it, and enough of either knocks them down.
 */
export function applyImpact(b: Body, zone: HitZone, { at: point, dir, force }: Push, maxSpread: number): void {
  const flat = Math.hypot(dir.x, dir.z) || 1;
  const fx = dir.x / flat;
  const fz = dir.z / flat;

  // Torque about the spine: lever arm crossed with the push.
  const lever = (point.z - b.z) * fx - (point.x - b.x) * fz;
  const low = zone === "legs" ? 0.35 : 1;
  b.twistSpeed += clamp(lever, -0.3, 0.3) * 38 * force * low;
  // A hit from the front rocks the torso back and lifts the gun. One from behind dips it.
  const facing = fx * -Math.sin(b.yaw) + fz * -Math.cos(b.yaw);
  b.tiltSpeed += -facing * 2.1 * force * (zone === "head" ? 1.4 : low);
  b.spread = Math.min(maxSpread, Math.max(b.spread, 0.03 * force));

  b.vx += fx * 0.9 * force;
  b.vz += fz * 0.9 * force;
  b.stagger = Math.max(b.stagger, Math.min(0.9, 0.3 + force * 0.2));

  if (isKnockedDown(b)) {
    b.knock = Math.max(b.knock, RISE_TIME + 0.4);
    return;
  }
  if (b.stance === Stance.Prone && b.dive === Dive.None) return;
  b.poise -= force * BALANCE_COST[zone] * (b.stance === Stance.Crouch ? 0.7 : 1);
  if (b.poise > 0) return;
  b.knock = LIE_TIME + RISE_TIME;
  b.fall = Math.atan2(-fx, -fz);
  b.poise = 1;
  b.reloading = 0;
  b.dive = Dive.None;
  b.diveTime = 0;
}

/** Advance the springs and timers. Part of the predicted step, so it must stay deterministic. */
export function stepImpact(b: Body): void {
  b.twistSpeed += (-SPRING * b.twist - DAMPING * b.twistSpeed) * DT;
  b.tiltSpeed += (-SPRING * b.tilt - DAMPING * b.tiltSpeed) * DT;
  b.twist = clamp(b.twist + b.twistSpeed * DT, -MAX_TWIST, MAX_TWIST);
  b.tilt = clamp(b.tilt + b.tiltSpeed * DT, -MAX_TILT, MAX_TILT);
  if (Math.abs(b.twist) + Math.abs(b.twistSpeed) < 1e-3) b.twist = b.twistSpeed = 0;
  if (Math.abs(b.tilt) + Math.abs(b.tiltSpeed) < 1e-3) b.tilt = b.tiltSpeed = 0;
  b.stagger = Math.max(0, b.stagger - DT);
  b.knock = Math.max(0, b.knock - DT);
  b.poise = Math.min(1, b.poise + RECOVERY * DT);
}
