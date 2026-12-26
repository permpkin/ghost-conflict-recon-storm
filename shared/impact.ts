import type { Limb } from "./ballistics";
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
/** Balance lost for each unit of force. All of it goes with one pistol round in the legs from up to 30 m. */
const BALANCE_COST: Record<HitZone, number> = { head: 0.45, body: 0.55, legs: 2.2 };
/** Nobody is thrown faster than this, however many bullets hit them. In metres per second. */
const TOP_SPEED = 8;

/** Speed that a hit gives the whole body. A rifle round to the chest gives 2.5 m/s, a .50 cal 5.7. */
export const shoveSpeed = (zone: HitZone, force: number): number =>
  zone === "body" ? 9 * (1 - Math.exp(-0.32 * force)) : 0.9 * force;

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
  /** A 5.56 mm round at the muzzle is 1. See `forceAt`. */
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
  b.poise -= force * BALANCE_COST[zone] * (b.stance === Stance.Crouch ? 0.7 : 1);
  if (b.poise > 0) return;
  // With the legs taken from under them, runners pitch on ahead and others fall toward where the shot came from.
  if (zone === "legs") knockDown(b, running?.x ?? -fx, running?.z ?? -fz);
  else knockDown(b, fx, fz);
}

/** Shooting with one arm. Spread is a share of the widest the weapon gets, the others multiply. */
export const ONE_ARM = { spread: 0.35, kick: 1.6, reload: 1.5 };
/** Walking on a bad leg, without sprinting. */
export const LIMP = { pace: 0.5, spread: 0.15 };

/** Seconds that a limb is out of use for each unit of force, and at most. A pistol round gives 8, a rifle's 15, a .50 cal 30. */
const INJURY = { seconds: 15, most: 30 };

/** Lose the use of an arm or leg for a while. */
export function injure(b: Body, limb: Limb, { at, force }: Push): void {
  const seconds = Math.min(INJURY.most, INJURY.seconds * force);
  if (limb === "arm") {
    b.badArm = Math.max(b.badArm, seconds);
    return;
  }
  b.badLeg = Math.max(b.badLeg, seconds);
  b.badSide = (at.x - b.x) * Math.cos(b.yaw) - (at.z - b.z) * Math.sin(b.yaw) < 0 ? -1 : 1;
}

/** What others need to know of it: 1 for an arm, plus 2 for the right leg or 4 for the left. */
export const injuries = (b: Pick<Body, "badArm" | "badLeg" | "badSide">): number =>
  (b.badArm > 0 ? 1 : 0) + (b.badLeg > 0 ? (b.badSide > 0 ? 2 : 4) : 0);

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
  if (!isKnockedDown(b)) {
    b.badArm = Math.max(0, b.badArm - DT);
    b.badLeg = Math.max(0, b.badLeg - DT);
  }
  b.knock = Math.max(0, b.knock - DT);
  b.poise = Math.min(1, b.poise + RECOVERY * DT);
}
