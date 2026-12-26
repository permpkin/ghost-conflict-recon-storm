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
const BALANCE_COST: Record<Exclude<HitZone, "legs">, number> = { head: 0.45, body: 0.55 };
/** Nobody is thrown faster than this, however many bullets hit them. In metres per second. */
const TOP_SPEED = 8;

/** Speed that a hit gives the whole body. A rifle round to the chest gives 2.5 m/s, one from a sniper rifle 5.3. */
export const shoveSpeed = (zone: HitZone, force: number): number =>
  zone === "body" ? 9 * (1 - Math.exp(-0.32 * force)) : 0.9 * force;

/** Sideways distance from the spine, as the shooter sees it, past which a hit takes the shoulder or arm. In metres. */
const SHOULDER = 0.14;
export type Limb = "arm" | "leg";
export const limbOf = (zone: HitZone, aside: number): Limb | null =>
  zone === "legs" ? "leg" : zone === "body" && aside > SHOULDER ? "arm" : null;

/** Chance that a hit on a limb takes it off: 1 in 2 for a sniper rifle, less for anything weaker. */
export const tearChance = (force: number): number => clamp((force - 0.45) * 0.7, 0, 0.5);
/** From this force on, a torn limb kills. Weaker rounds only tear one off when they kill anyway. */
export const TEARS_ALONE = 1.5;

export const isKnockedDown = (b: { knock: number }) => b.knock > 0;

/**
 * When a fall begins to drop, and seconds it then takes. Measured as the average of the simulated bodies people see,
 * which each differ a little.
 */
const FALL_DELAY = 0.15;
const FALL_TIME = 0.75;

/** How far down a knocked-down soldier is, from 0 on their feet to 1 lying flat. */
export function lyingShare(knock: number): number {
  if (knock < RISE_TIME) return clamp(knock / (RISE_TIME * 0.9), 0, 1);
  const t = clamp((LIE_TIME + RISE_TIME - knock - FALL_DELAY) / FALL_TIME, 0, 1);
  return t * t * (3 - 2 * t);
}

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

  const running = Math.hypot(b.vx, b.vz) > 2 ? { x: b.vx, z: b.vz } : null;
  // Lying down there is little to push against.
  const shove = shoveSpeed(zone, force) * (b.stance === Stance.Prone && b.dive === Dive.None ? 0.3 : 1);
  b.vx += fx * shove;
  b.vz += fz * shove;
  const over = Math.max(1, Math.hypot(b.vx, b.vz) / TOP_SPEED);
  b.vx /= over;
  b.vz /= over;
  b.stagger = Math.max(b.stagger, Math.min(0.9, 0.3 + force * 0.2));

  if (isKnockedDown(b)) {
    b.knock = Math.max(b.knock, RISE_TIME + 0.4);
    return;
  }
  if (b.stance === Stance.Prone && b.dive === Dive.None) return;
  if (zone === "legs") {
    // The legs go from under them: runners pitch on ahead, others fall toward where the shot came from.
    knockDown(b, running?.x ?? -fx, running?.z ?? -fz);
    return;
  }
  b.poise -= force * BALANCE_COST[zone] * (b.stance === Stance.Crouch ? 0.7 : 1);
  if (b.poise > 0) return;
  knockDown(b, fx, fz);
}

/** Off their feet, with the head toward the given direction. */
export function knockDown(b: Body, x: number, z: number): void {
  b.knock = LIE_TIME + RISE_TIME;
  b.fall = Math.atan2(-x, -z);
  b.poise = 1;
  b.reloading = 0;
  b.dive = Dive.None;
  b.diveTime = 0;
}

/** Speed of a drop of about two metres. Soldiers fall faster than real ones. */
const HARD_LANDING = 8.5;

/** Touch the ground at `speed` metres per second. Too fast and the legs give way. */
export function land(b: Body, speed: number): void {
  if (speed < HARD_LANDING || isKnockedDown(b)) return;
  const moving = Math.hypot(b.vx, b.vz) > 0.5;
  knockDown(b, moving ? b.vx : -Math.sin(b.yaw), moving ? b.vz : -Math.cos(b.yaw));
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
