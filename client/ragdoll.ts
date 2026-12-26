import * as THREE from "three";
import { type GameMap, terrainHeight } from "../shared/map";
import type { Limb } from "../shared/ballistics";
import { shoveSpeed } from "../shared/impact";
import { aimDirection, angleDelta, clamp } from "../shared/math";
import type { HitZone } from "../shared/soldier";
import { pointBone, solveLimb } from "./limb";
import { type Actor, type Physics, STEP } from "./physics";
import { ARM, BONE_NAMES, boneOffset, type Joint, LEG, type Pose } from "./rig";
import { BODY_MASS, HAND, parentOf, PART_NAMES, type PartName, Skeleton, turnVector, type WorldPose } from "./skeleton";

type V3 = THREE.Vector3;
type Side = "R" | "L";
const SIDES = ["R", "L"] as const;
const UP = new THREE.Vector3(0, 1, 0);
const X = new THREE.Vector3(1, 0, 0);

/** Bodies simulated at once. Past this the oldest dead one is frozen as it lies. */
const MOST_AWAKE = 14;
/** Soldiers further away than this just play the animation. */
const FAR = 90;

export type Mood = "steady" | "falling" | "rising" | "wounded" | "dead";

export interface Wound {
  zone: HitZone;
  at: V3;
  dir: V3;
  force: number;
}

/** What the server says about the soldier this frame. */
export interface Condition {
  mood: Mood;
  /** From 0 to 1 while getting up. */
  rise: number;
  /** From 0 to 1. The badly hurt have weaker muscles. */
  health: number;
  /** Yaw toward the head when lying after a fall. */
  fall: number;
  /** Which hand has the trigger. */
  hand: Side;
}

type Place = HitZone | Limb;
const PLACES: Record<Place, readonly PartName[]> = {
  arm: ["armR", "armL", "foreR", "foreL"],
  leg: ["legR", "legL", "shinR", "shinL"],
  head: ["head"],
  body: ["chest", "belly", "hips", "armR", "armL", "foreR", "foreL"],
  legs: ["legR", "legL", "shinR", "shinL"],
};
const LIMB_LENGTH: Partial<Record<PartName, number>> = { armR: ARM.upper, armL: ARM.upper, foreR: ARM.lower, foreL: ARM.lower, legR: LEG.upper, legL: LEG.upper, shinR: LEG.lower, shinL: LEG.lower };

const joint = (): Joint => ({ p: new THREE.Vector3(), q: new THREE.Quaternion() });
const jointSet = (): WorldPose => Object.fromEntries(PART_NAMES.map((n) => [n, joint()])) as WorldPose;
const flat = (v: V3) => v.setY(0);

/**
 * Turns the animated soldier into a physical body when something hits them, and back when they have recovered.
 *
 * The body is only bones, weight and muscles. What it does with those depends on what is happening to it: ride out
 * a hit, step under its own falling weight, put the hands out before landing, hold the wound, get up. Nothing here
 * is a recorded fall, so no two are alike. It is for looks only: the server decides who goes down, for how long and
 * where they are, and the body is drawn gently toward that place.
 */
export class Ragdoll implements Actor {
  private skeleton: Skeleton | null = null;
  /** The animated pose in the world: where the muscles would like everything to be. */
  private readonly anim = jointSet();
  private readonly speeds = Object.fromEntries(PART_NAMES.map((n) => [n, { v: new THREE.Vector3(), w: new THREE.Vector3() }])) as Record<PartName, { v: V3; w: V3 }>;
  private readonly grip = joint();
  private tracked = false;
  private seated = false;
  /** A body that has come to rest, kept without simulating it. */
  private still: { parts: WorldPose; gun: Joint } | null = null;
  private condition: Condition = { mood: "steady", rise: 0, health: 1, fall: 0, hand: "R" };
  /** 1 is fully in control of the pose, 0 is entirely up to the physics. */
  private control = 1;
  private readonly root = new THREE.Vector3();
  /** Seconds that a dead body is still being dragged along. */
  private hauled = 0;
  /** Speed of the server's soldier over the ground. */
  private readonly pace = new THREE.Vector3();
  /** Seconds since the mood last changed, and since losing their feet. */
  private since = 0;
  private down = 0;
  /** Seconds since the last hit. */
  private ago = 0;
  private quiet = 0;
  private readonly pending: Wound[] = [];
  /** The place that hurts, and the hand that goes to it. */
  private sore: { part: PartName; at: V3; hand: Side; left: number } | null = null;
  /** How long the fight for balance lasts, and how fast strength leaves a dying body. */
  private fight = 0.5;
  private fading = 1;
  private left = 1;
  /** The foot being moved to catch the weight. */
  private stepping: { foot: Side; t: number; from: V3; to: V3 } | null = null;
  private lastFoot: Side = "L";
  /** Where each foot stands while stumbling. */
  private stood: Record<Side, V3> | null = null;
  /** Hands that have met the ground or a wall, and for how long. */
  private readonly braced: Record<Side, number> = { R: 0, L: 0 };
  private landed = false;
  private faceUp = true;
  /** Heading while getting up, before turning to where the player looks. */
  private heading = 0;
  private time = Math.random() * 10;
  private age = 0;
  private muzzle = -0.7;
  /** Joints that came apart. They stay that way until the soldier is replaced or comes back to life. */
  private readonly torn = new Set<PartName>();

  constructor(
    private readonly map: GameMap,
    private readonly physics: Physics,
    private readonly pack: boolean,
  ) {}

  /** How much of the drawn pose comes from the physics. */
  get weight(): number {
    if (this.still) return 1;
    return this.skeleton ? clamp((1 - this.control) * 7, 0, 1) : 0;
  }

  /** Whether there is a body to tear at, or to look at. */
  get isPhysical(): boolean {
    return this.skeleton !== null || this.still !== null;
  }

  /** Where a dead body has come to rest, or null while it still moves. */
  get rest(): V3 | null {
    return this.still && this.condition.mood === "dead" ? this.still.parts.belly.p.clone() : null;
  }

  /** The part of the body that a hit at `at` lands on. */
  partAt(zone: Place, at: V3): PartName {
    return nearest(this.anim, zone, at).part;
  }

  /** Tear joints apart. Whoever loses a limb stops fighting for balance. */
  sever(parts: readonly PartName[]): void {
    for (const n of parts) this.torn.add(n);
    this.fight = 0;
    if (this.still) this.thaw();
    const s = this.skeleton;
    if (!s) return;
    s.letGo();
    for (const n of parts) s.sever(n);
    this.quiet = 0;
  }

  mend(): void {
    this.torn.clear();
  }

  private lost(n: PartName): boolean {
    return this.torn.has(n) || (parentOf(n) !== n && this.lost(parentOf(n)));
  }

  hit(wound: Wound): void {
    this.pending.push(wound);
  }

  /** In a vehicle seat: only remember the speed, for when they are thrown out. */
  sit(dt: number, pose: Pose, weapon: THREE.Object3D, group: THREE.Object3D): void {
    this.stop();
    this.seated = true;
    this.condition.mood = "steady";
    this.control = 1;
    this.follow(dt, pose, weapon, group);
    // Being shot out of the seat arrives together with the shot.
    if (this.pending.length > 1) this.pending.splice(0, this.pending.length - 1);
  }

  /** Follow the animated pose, and decide whether the body needs to be physical. Runs before the physics. */
  update(dt: number, condition: Condition, pose: Pose, weapon: THREE.Object3D, muzzle: number, group: THREE.Object3D): void {
    this.time += dt;
    const { mood } = condition;
    const was = this.condition.mood;
    this.condition = { ...condition };
    if (this.tracked && dt > 0) {
      const now = flat(group.position.clone().sub(this.root)).divideScalar(dt).clampLength(0, 12);
      this.pace.lerp(now, 1 - Math.exp(-20 * dt));
    } else this.pace.set(0, 0, 0);
    this.haul(dt, was === "dead" && mood === "dead", group.position);
    this.root.copy(group.position);
    this.muzzle = muzzle;
    // Someone first seen lying down is not falling now.
    const fresh = !this.tracked;
    if (mood !== was) this.change(was, mood);
    if (fresh) this.fight = this.left = 0;
    const begin = !this.skeleton && !this.still && (this.pending.length > 0 || (mood !== was && mood !== "steady" && mood !== "rising"));
    // Start from the last pose that was drawn, because the hit may just have cut a dive or a run short.
    // Only a vehicle seat is no place to start from.
    const early = begin && !fresh && !this.seated;
    if (early) this.start();
    this.follow(dt, pose, weapon, group);
    if (begin && !early) this.start();
    this.seated = false;

    if (mood === "steady") {
      // Harder hits take longer to shake off.
      for (const w of this.pending) this.control = Math.min(this.control, clamp(0.35 - 0.28 * w.force, -0.3, 0.3));
      this.control = Math.min(1, this.control + dt * 0.95);
    } else if (mood === "rising") {
      this.control = clamp((condition.rise - 0.72) / 0.28, 0, 1) * 0.94;
    } else {
      this.control = 0;
    }

    if (this.still && mood !== "dead") this.thaw();
    if (this.skeleton && this.control >= 0.999) this.stop();
    if (!this.skeleton) this.pending.length = 0;
  }

  /** The dead only move on the server when somebody drags them, and the body goes along. */
  private haul(dt: number, isDead: boolean, to: V3): void {
    const way = to.clone().sub(this.root);
    this.hauled = !isDead || !this.tracked || dt <= 0 ? 0 : way.lengthSq() > 1e-7 ? 0.5 : this.hauled - dt;
    if (this.hauled <= 0 || !this.still) return;
    this.thaw();
    this.slide(way);
  }

  /** Without room for its physics, a body moves as it lies. */
  private slide(way: V3): void {
    const { still } = this;
    if (still) for (const { p } of [...Object.values(still.parts), still.gun]) p.add(way);
  }

  private change(was: Mood, mood: Mood): void {
    this.since = 0;
    this.quiet = 0;
    if (mood === "rising") {
      const s = this.skeleton;
      if (!s) return;
      s.read();
      const front = new THREE.Vector3(0, 0, -1).applyQuaternion(s.parts.chest.q);
      this.faceUp = front.y > -0.15;
      const spine = flat(s.parts.head.p.clone().sub(s.parts.hips.p));
      // Sitting up faces the feet. Pushing up from the front faces the head.
      if (this.faceUp) spine.negate();
      this.heading = Math.atan2(-spine.x, -spine.z);
      return;
    }
    if (mood === "steady") return;
    if (was !== "steady" && was !== "rising") return;
    this.down = 0;
    this.left = 1;
    this.fight = 0.5;
    this.fading = 1;
    this.landed = false;
    this.stepping = null;
    this.braced.R = this.braced.L = 0;
  }

  // -- Becoming physical and back ------------------------------------------------

  /** Shadow the animation, so a hit starts with the right pose and momentum. */
  private follow(dt: number, pose: Pose, weapon: THREE.Object3D, group: THREE.Object3D): void {
    const p = new THREE.Vector3();
    const q = new THREE.Quaternion();
    const ease = 1 - Math.exp(-25 * dt);
    const jumped = !this.tracked || group.localToWorld(p.copy(pose.hips.p)).distanceTo(this.anim.hips.p) > Math.max(1, dt * 25);
    for (const n of PART_NAMES) {
      const was = this.anim[n];
      group.localToWorld(p.copy(pose[n].p));
      q.copy(group.quaternion).multiply(pose[n].q);
      // After a jump, as when thrown out of a vehicle, the old speed still holds.
      if (!jumped && dt > 0) {
        const { v, w } = this.speeds[n];
        v.lerp(was.p.sub(p).divideScalar(-dt).clampLength(0, 25), ease);
        w.lerp(turnVector(was.q.invert().premultiply(q)).divideScalar(dt).clampLength(0, 15), ease);
      }
      was.p.copy(p);
      was.q.copy(q);
    }
    this.tracked = true;
    group.localToWorld(this.grip.p.copy(weapon.position));
    this.grip.q.copy(group.quaternion).multiply(weapon.quaternion);
  }

  /** The soldier went out of sight or into a new round. */
  reset(): void {
    this.stop();
    this.still = null;
    this.tracked = false;
    this.pending.length = 0;
    this.condition.mood = "steady";
    this.control = 1;
    for (const { v, w } of Object.values(this.speeds)) {
      v.set(0, 0, 0);
      w.set(0, 0, 0);
    }
    this.physics.actors.delete(this);
  }

  private start(): void {
    const { physics } = this;
    if (!physics.world || physics.eye.distanceTo(this.root) > FAR) return;
    if (!this.makeRoom()) return;
    this.build(this.anim, (n) => this.speeds[n]);
    this.skeleton!.hold(this.grip, this.condition.hand, this.muzzle);
    this.age = 0;
    this.quiet = 0;
    this.sore = null;
  }

  private build(pose: WorldPose, speed: (n: PartName) => { v: V3; w: V3 }): void {
    this.skeleton = new Skeleton(this.physics, pose, speed, this.pack);
    for (const n of this.torn) this.skeleton.sever(n);
    this.physics.actors.add(this);
  }

  /** Freeze the longest dead when too many bodies are moving. */
  private makeRoom(): boolean {
    const awake = [...this.physics.actors].filter((a): a is Ragdoll => a instanceof Ragdoll && a.skeleton !== null);
    if (awake.length < MOST_AWAKE) return true;
    const oldest = awake.filter((a) => a.condition.mood === "dead").sort((a, b) => b.age - a.age)[0];
    oldest?.freeze();
    return oldest !== undefined;
  }

  private stop(): void {
    this.skeleton?.dispose();
    this.skeleton = null;
    this.sore = null;
    this.stepping = null;
    this.stood = null;
    this.physics.actors.delete(this);
  }

  private freeze(): void {
    const s = this.skeleton!;
    s.read();
    const parts = jointSet();
    for (const n of PART_NAMES) {
      parts[n].p.copy(s.parts[n].p);
      parts[n].q.copy(s.parts[n].q);
    }
    const gun = s.gun ?? this.grip;
    this.still = { parts, gun: { p: gun.p.clone(), q: gun.q.clone() } };
    s.dispose();
    this.skeleton = null;
    // Stays among the actors, so an explosion or a passing vehicle can move it again.
  }

  private thaw(): void {
    const { still } = this;
    this.still = null;
    if (!still || !this.physics.world) return;
    if (!this.makeRoom()) {
      this.still = still;
      return;
    }
    const rest = { v: new THREE.Vector3(), w: new THREE.Vector3() };
    this.build(still.parts, () => rest);
    this.skeleton!.hold(still.gun, this.condition.hand, this.muzzle);
    this.skeleton!.letGo();
    this.quiet = 0;
  }

  disturb({ x, z }: { x: number; z: number }, reach: number): void {
    const at = this.still?.parts.hips.p;
    if (at && Math.hypot(at.x - x, at.z - z) < reach) this.thaw();
  }

  /** Throw the dead about. The living get their push from the server's hit. */
  blast(at: V3, radius: number): void {
    if (this.condition.mood !== "dead") return;
    const where = this.still?.parts.hips.p ?? this.skeleton?.parts.hips.p;
    if (!where || where.distanceTo(at) > radius * 1.2) return;
    if (this.still) this.thaw();
    this.quiet = 0;
    for (const part of this.skeleton?.all ?? []) {
      part.read();
      const away = part.com.clone().sub(at);
      const near = Math.max(0, 1 - away.length() / (radius * 1.2));
      const dv = away.normalize().multiplyScalar(7 * near);
      dv.y += 3.5 * near;
      part.body.applyImpulse(dv.multiplyScalar(part.mass), true);
    }
  }

  // -- One physics step --------------------------------------------------------------

  step(): void {
    const s = this.skeleton;
    if (!s) return;
    this.since += STEP;
    this.down += STEP;
    this.ago += STEP;
    this.age += STEP;
    s.read();
    s.relax();
    s.pace.copy(this.pace);
    for (const w of this.pending.splice(0)) this.strike(s, w);
    const { mood } = this.condition;
    if (mood === "steady") this.absorb(s);
    else if (mood === "rising") this.getUp(s);
    else this.fall(s);
    if (this.hauled > 0) {
      // By the collar, with the rest trailing behind.
      s.pin("chest", { p: this.root.clone().setY(this.root.y + 0.42), q: s.parts.chest.q }, 9, 75, 0);
      this.since = Math.min(this.since, 2);
      this.quiet = 0;
    }
    this.keepAboveGround(s);
    // A living body is never quite loose. A dead one flops, but joints still have some drag.
    s.flush(mood === "dead" ? 2.2 : 3.5);
    this.settle(s);
  }

  /** Put the bullet's push into the part it hit. */
  private strike(s: Skeleton, { zone, at, dir, force }: Wound): void {
    this.ago = 0;
    // A heavy blow or a headshot leaves little to fight with.
    const head = zone === "head";
    this.fight = Math.min(this.fight, head ? 0 : clamp(0.72 - 0.17 * force, 0.1, 0.6));
    this.fading = Math.min(this.fading, head ? 0.05 : clamp(1.15 - 0.27 * force, 0.25, 1));
    const { part, point } = nearest(s.parts, zone, at);
    // Lands on the skin, so off-centre hits spin the body.
    const off = at.clone().sub(point);
    off.addScaledVector(dir, -off.dot(dir)).clampLength(0, 0.14);
    point.add(off);
    // The total matches the server's push. Up to half goes in where it hit, which is what bends the body.
    const total = dir.clone().multiplyScalar(shoveSpeed(zone, force) * BODY_MASS);
    const local = total.clone().multiplyScalar(0.6).clampLength(0, 20 + s.parts[part].mass * 3);
    s.parts[part].shove(local, point);
    s.carry(total.sub(local).divideScalar(BODY_MASS));

    const arm = part.endsWith("R") && /arm|fore/.test(part) ? "L" : part.endsWith("L") && /arm|fore/.test(part) ? "R" : null;
    const other: Side = this.condition.hand === "R" ? "L" : "R";
    // The trigger hand only lets go of the grip to hold the other arm once the fight is lost.
    const hand = arm ?? other;
    const inside = point.clone().sub(s.parts[part].p).applyQuaternion(s.parts[part].q.clone().invert());
    this.sore = { part, at: inside, hand, left: 0.7 + force * 0.5 };
    this.quiet = 0;
  }

  /** The animated pose of every joint, as a turn from its parent. */
  private animated(n: PartName): THREE.Quaternion {
    return relativeTo(this.anim, n);
  }

  /** Still on their feet: the legs carry on, and the upper body rides out the hit and works its way back. */
  private absorb(s: Skeleton): void {
    const c = clamp(this.control, 0, 1);
    const firm = 0.12 + 0.88 * c * c;
    for (const n of PART_NAMES) {
      if (n === "hips") continue;
      const leg = /leg|shin|foot/.test(n);
      s.muscle(n, this.animated(n), leg ? 1 : firm, leg ? 22 : 16);
    }
    // The hips give way a little and the feet hurry after them.
    const sway = flat(s.parts.hips.p.clone().sub(this.anim.hips.p));
    // Shots land where the server has them, so the further off they are the harder they are held.
    const astray = Math.max(0, sway.length() - 0.15);
    s.pin("hips", this.anim.hips, 5 + 15 * c + 12 * astray, 22 + 78 * c + 120 * astray);
    // The legs give, but not all the way.
    const sag = this.anim.hips.p.y - s.parts.hips.p.y - 0.06;
    if (sag > 0) s.carry(new THREE.Vector3(0, clamp(sag * 160 - s.parts.hips.v.y * 8, 0, 18) * STEP, 0));
    s.pin("chest", this.anim.chest, 2 + 18 * c * c, 8 + 94 * c * c, 0.25 + 0.75 * c);
    s.pin("head", this.anim.head, 4 + 14 * c * c, 14 + 80 * c * c, 0.4);
    const stumble = this.stumble(s, c);
    for (const k of SIDES) {
      const foot = this.anim[`foot${k}`];
      const place = stumble[k];
      if (place && c < 0.6) this.reachFoot(s, k, place, 1);
      s.pin(`foot${k}`, place ? { p: place.lerp(foot.p, THREE.MathUtils.smoothstep(c, 0.45, 0.9)), q: foot.q } : foot, 24, 160, 1);
      s.pin(`fore${k}`, this.anim[`fore${k}`], 16 * c * c, 100 * c * c, c * c);
    }
    if (s.gun) this.carryGun(s, c);
    // Throw the free arm out against the lean, or grab the place that hurts.
    const free: Side = this.condition.hand === "R" ? "L" : "R";
    if (c < 0.55) {
      const over = flat(s.parts.head.p.clone().sub(this.anim.head.p));
      if (this.sore?.hand === free && c < 0.5) this.clutch(s, 0.85);
      else if (over.length() > 0.08) this.flail(s, free, over.normalize(), 0.5);
    }
  }

  /**
   * Where the feet go while catching a hit on the spot: both stay where they stand until the weight has moved off
   * them, then one at a time steps past it. Someone who is on the move just keeps going.
   */
  private stumble(s: Skeleton, c: number): Partial<Record<Side, V3>> {
    // Pushed along by the hit at first, so walking only shows once that has worn off.
    const walking = this.pace.length() > (this.ago > 0.35 ? 0.5 : 2.2);
    const standing = this.anim.hips.p.y - this.anim.footR.p.y > 0.6;
    if (c > 0.9 || walking || !standing) {
      this.stood = this.stepping = null;
      return {};
    }
    const { hips } = s.parts;
    this.stood ??= { R: s.parts.footR.p.clone(), L: s.parts.footL.p.clone() };
    const { stood } = this;
    const going = flat(hips.v.clone());
    const middle = flat(stood.R.clone().add(stood.L).multiplyScalar(0.5));
    const ahead = flat(hips.p.clone()).addScaledVector(going, 0.3);
    const off = ahead.clone().sub(middle);
    if (!this.stepping && c < 0.45 && off.length() > 0.12) {
      // The foot left furthest behind goes first.
      const behind = (k: Side) => flat(stood[k].clone()).sub(middle).dot(off);
      const foot: Side = this.lastFoot === "R" || (this.ago < 0.25 && behind("L") < behind("R")) ? "L" : "R";
      const out = new THREE.Vector3(foot === "R" ? 0.12 : -0.12, 0, 0).applyQuaternion(hips.q);
      const to = flat(ahead.clone().add(out)).addScaledVector(off.normalize(), 0.16).sub(flat(stood[foot].clone())).clampLength(0, 0.6);
      this.stepping = { foot, t: 0, from: stood[foot].clone(), to: to.add(flat(stood[foot].clone())) };
    }
    if (!this.stepping) return { R: stood.R.clone(), L: stood.L.clone() };
    const step = this.stepping;
    step.t = Math.min(1, step.t + STEP / 0.22);
    const at = step.from.clone().lerp(step.to, step.t);
    at.y = this.floorAt(at.clone().setY(hips.p.y)) + LEG.ankle + Math.sin(step.t * Math.PI) * 0.14;
    stood[step.foot].copy(at);
    if (step.t >= 1) {
      this.lastFoot = step.foot;
      this.stepping = null;
    }
    return { R: stood.R.clone(), L: stood.L.clone() };
  }

  /** The weapon moves with the shoulders, and its weight drags the barrel down while the grip on it is weak. */
  private carryGun(s: Skeleton, c: number): void {
    const { chest } = s.parts;
    const rest = this.anim.chest.q.clone().invert();
    const moved = chest.q.clone().multiply(rest);
    // Only part of the torso's turn, because the arms are loose and the eyes stay on the target.
    const share = new THREE.Quaternion().slerp(moved, 0.2);
    const p = this.grip.p.clone().sub(this.anim.chest.p).applyQuaternion(share).add(chest.p);
    const side = X.clone().applyQuaternion(this.grip.q);
    const droop = new THREE.Quaternion().setFromAxisAngle(side, -0.5 * (1 - c * c));
    p.y -= 0.12 * (1 - c);
    s.pin("gun", { p, q: droop.multiply(share).multiply(this.grip.q) }, 14 + 6 * c, 45 + 55 * c * c, 4);
  }

  // -- Falling ---------------------------------------------------------------------

  private fall(s: Skeleton): void {
    const { mood, health } = this.condition;
    const { hips, chest } = s.parts;
    const drift = s.drift();
    const floor = this.floorAt(hips.p);
    const height = chest.p.y - floor;
    const lean = new THREE.Vector3(0, 1, 0).applyQuaternion(chest.q).y;
    if (!this.landed && height < 0.55 && Math.abs(drift.y) < 1.2) this.landed = true;

    // Strength left. Wounds sap it, and the dying lose the rest within a second or so.
    let strength = 0.55 + 0.45 * health;
    if (mood === "wounded") strength = Math.max(0.35, 0.9 - this.since * 0.35);
    if (mood === "dead") strength = Math.exp(-Math.max(0, this.since - this.fading * 0.4) / (this.fading * 0.55)) * 0.9;
    // Strength never comes back while they are down.
    this.left = strength = Math.min(strength, this.left);
    const fight = this.fight > 0 ? clamp(1 - this.down / this.fight, 0, 1) * strength : 0;
    const balancing = fight > 0 && lean > 0.6 && height > 0.8;

    if (mood === "dead" && this.since > this.fading * 0.6 + 0.15) s.letGo();
    if (mood === "wounded" && this.landed) s.letGo();
    if (mood !== "dead") this.steer(s, drift);
    if (strength < 0.02) return;

    this.hang(s, strength * (this.landed ? 0.35 : 0.6));
    if (balancing) {
      this.stagger(s, fight, drift);
      const against = flat(drift.clone());
      const speed = against.length();
      if (speed > 0.2) against.divideScalar(speed);
      for (const k of SIDES) this.flail(s, k, against, strength * 0.8);
      if (this.sore && !this.isBusy(s, this.sore.hand)) this.clutch(s, strength * 0.7);
      return;
    }
    this.stepping = null;
    if (this.landed) this.lie(s, strength);
    else this.breakFall(s, strength, drift);
  }

  /** The trigger hand is taken for as long as the weapon is in it. */
  private isBusy(s: Skeleton, hand: Side): boolean {
    return s.holding && hand === this.condition.hand;
  }

  /** Loose, slightly bent posture that everything else is added to. */
  private hang(s: Skeleton, strength: number): void {
    s.muscle("belly", bend(-0.12), strength);
    s.muscle("chest", bend(-0.12), strength);
    s.muscle("head", bend(0), strength);
    for (const k of SIDES) {
      const out = k === "R" ? 1 : -1;
      s.muscle(`arm${k}`, bend(0.4, 0, out * 0.35).multiply(HALF_TURN), strength * 0.7);
      s.muscle(`fore${k}`, bend(-0.7), strength * 0.7);
      s.muscle(`leg${k}`, bend(0.35, 0, out * 0.12), strength);
      s.muscle(`shin${k}`, bend(-0.5), strength);
      s.muscle(`foot${k}`, bend(-0.15), strength);
    }
  }

  /**
   * Fight for balance: push up through whichever feet are on the ground, hold the torso up, and put a foot
   * down where the falling weight will be. The push goes along the leg, so it only holds while the feet are underneath.
   */
  private stagger(s: Skeleton, fight: number, drift: V3): void {
    const { hips, chest } = s.parts;
    const legs = SIDES.map((k) => ({ k, foot: s.parts[`foot${k}`], floor: this.floorAt(s.parts[`foot${k}`].p) }));
    const ahead = flat(hips.p.clone()).addScaledVector(flat(drift.clone()), 0.32);

    if (!this.stepping) {
      const middle = legs[0].foot.p.clone().add(legs[1].foot.p).multiplyScalar(0.5);
      if (flat(middle).distanceTo(ahead) > 0.13) {
        // The other foot from last time, unless the weight has left one far behind.
        const next = this.lastFoot === "R" ? "L" : "R";
        const out = new THREE.Vector3(next === "R" ? 0.11 : -0.11, 0, 0).applyQuaternion(hips.q).setY(0);
        const to = ahead.clone().add(out);
        const from = s.parts[`foot${next}`].p.clone();
        to.sub(flat(from.clone())).clampLength(0, 0.75).add(flat(from.clone()));
        this.stepping = { foot: next, t: 0, from, to };
      }
    }
    if (this.stepping) {
      const step = this.stepping;
      step.t += STEP / 0.2;
      const at = step.from.clone().lerp(step.to, Math.min(1, step.t));
      at.y = this.floorAt(at.clone().setY(hips.p.y)) + LEG.ankle + Math.sin(Math.min(1, step.t) * Math.PI) * 0.13;
      this.reachFoot(s, step.foot, at, 0.4 + 0.6 * fight);
      if (step.t >= 1) {
        this.lastFoot = step.foot;
        this.stepping = null;
      }
    }

    const planted = legs.filter((l) => l.k !== this.stepping?.foot && l.foot.p.y - l.floor < LEG.ankle + 0.07);
    for (const { k, foot, floor } of planted) {
      const along = hips.p.clone().sub(foot.p);
      const length = along.length();
      if (length > LEG.upper + LEG.lower + 0.05) continue;
      along.divideScalar(length);
      const want = BODY_MASS * (9.81 + 60 * (0.86 - (hips.p.y - floor)) - 9 * hips.v.y);
      const push = along.multiplyScalar((clamp(want, 0, BODY_MASS * 17) * STEP * Math.min(1, fight * 1.5)) / planted.length);
      hips.shove(push, hips.p);
      foot.shove(push.clone().negate());
      s.muscle(`leg${k}`, s.relative(`leg${k}`, this.legTo(s, k, foot.p).upper), 0.35 * fight);
    }
    if (planted.length === 0) return;
    // Feet on the ground let the hips hold the torso up.
    for (const [part, share] of [[hips, 0.45], [chest, 0.55]] as const) {
      const tilt = new THREE.Vector3(0, 1, 0).applyQuaternion(part.q).cross(UP);
      const turn = tilt.multiplyScalar(260).addScaledVector(part.w, -26).clampLength(0, 170).multiplyScalar(share * fight * STEP);
      part.turn.add(turn);
    }
  }

  /** Going down: hands toward the ground or wall that is coming, knees soft, chin away from the impact. */
  private breakFall(s: Skeleton, strength: number, drift: V3): void {
    const { chest, hips } = s.parts;
    const speed = Math.max(0.5, -chest.v.y);
    for (const k of SIDES) {
      const shoulder = s.parts[`arm${k}`].p;
      const along = flat(chest.v.clone());
      const pace = along.length();
      const out = new THREE.Vector3(k === "R" ? 1 : -1, 0, 0).applyQuaternion(chest.q).setY(0).multiplyScalar(0.16);
      let target: V3 | null = null;
      // A wall in the way comes first.
      const wall = pace > 0.6 ? this.physics.reach(shoulder, along.clone().divideScalar(pace), 0.85) : null;
      if (wall !== null) target = shoulder.clone().addScaledVector(along, (wall - 0.03) / pace);
      else {
        const drop = shoulder.y - this.floorAt(shoulder);
        const until = drop / speed;
        if (until < 0.7 || drop < 0.75) {
          target = shoulder.clone().add(out).addScaledVector(along, Math.min(0.22, until * 0.5));
          target.y = this.floorAt(target.clone().setY(shoulder.y)) + 0.03;
        }
      }
      if (!target) {
        const against = pace > 0.2 ? along.divideScalar(pace) : along;
        this.flail(s, k, against, strength * 0.6);
        continue;
      }
      this.brace(s, k, target, strength);
    }
    const front = new THREE.Vector3(0, 0, -1).applyQuaternion(chest.q);
    const backward = front.dot(drift) < 0 || front.y > 0.2;
    // Chin to the chest on the way back, head up on the way forward.
    s.muscle("head", bend(backward ? -0.6 : 0.55), strength);
    // The knees soften the drop and then give way.
    const giving = clamp(1 - (this.down - this.fight) / 0.45, 0.1, 1);
    s.muscle("belly", bend(backward ? -0.45 : 0.1), strength * 0.8 * giving);
    s.muscle("chest", bend(backward ? -0.35 : 0.1), strength * 0.8 * giving);
    if (this.condition.mood !== "dead" && giving < 0.7) {
      // Nobody stays on their knees once their strength is gone: the head and chest go on down.
      const down = aimDirection(this.condition.fall, 0);
      chest.push.addScaledVector(new THREE.Vector3(down.x, 0, down.z), chest.mass * 11 * STEP);
    }
    const sit = clamp((hips.p.y - this.floorAt(hips.p) - 0.2) / 0.5, 0, 1) * giving;
    for (const k of SIDES) {
      s.muscle(`leg${k}`, bend(backward ? 0.9 : 0.3, 0, k === "R" ? 0.15 : -0.15), strength * 0.55 * sit);
      s.muscle(`shin${k}`, bend(-0.8), strength * 0.45 * giving);
    }
  }

  /** Straight-ish arm toward a surface. Once the hand is on it, the arm takes weight and slowly gives. */
  private brace(s: Skeleton, k: Side, target: V3, strength: number): void {
    const hand = s.hand(k);
    if (hand.distanceTo(target) < 0.14 || this.braced[k] > 0) this.braced[k] += STEP;
    const give = this.braced[k] > 0 ? clamp(1 - this.braced[k] / 0.45, 0, 1) : 1;
    // The hand with the rifle is slower to get there.
    const free = this.isBusy(s, k) ? 0.65 : 1;
    this.reachHand(s, k, target, strength * free * (0.1 + 0.9 * give), 24);
  }

  /** On the ground: hold the wound, breathe, and if alive, squirm. */
  private lie(s: Skeleton, strength: number): void {
    const { mood } = this.condition;
    const alive = mood !== "dead";
    if (this.sore) {
      this.sore.left -= STEP;
      if (this.sore.left <= 0 && mood !== "wounded") this.sore = null;
      else {
        if (this.sore && this.isBusy(s, this.sore.hand) && mood === "wounded") s.letGo();
        if (!this.isBusy(s, this.sore.hand)) this.clutch(s, strength * 0.8);
      }
    }
    if (!alive) return;
    const slow = mood === "wounded" ? 1 : 0.6;
    for (const k of SIDES) {
      const wave = Math.max(0, Math.sin(this.time * (k === "R" ? 1.5 : 1.15) + (k === "R" ? 0 : 2)));
      const pull = wave * wave * slow;
      s.muscle(`leg${k}`, bend(0.2 + 0.75 * pull, 0, k === "R" ? 0.12 : -0.12), strength * 0.35);
      s.muscle(`shin${k}`, bend(-0.25 - 1.25 * pull), strength * 0.35);
    }
    const ache = Math.sin(this.time * 1.9) * 0.5 + 0.5;
    s.muscle("head", bend(-0.1 - 0.4 * ache, Math.sin(this.time * 0.8) * 0.4), strength * 0.6);
    s.muscle("belly", bend(-0.1 - 0.2 * ache), strength * 0.4);
  }

  /** Keep the hips where the server has the soldier, evenly over the whole body so that it doesn't look pulled. */
  private steer(s: Skeleton, drift: V3): void {
    const go = aimDirection(this.condition.fall, 0);
    const off = flat(this.root.clone().sub(s.parts.hips.p));
    const wounded = this.condition.mood === "wounded";
    if (wounded) {
      // They can't be shot, only revived, so anywhere within arm's reach of a rescuer will do. Thrown further than
      // that they come to a stop, and drag themselves back once they have landed.
      const far = off.length() - 0.45;
      if (far <= 0) return;
      const back = off.setLength(Math.min(this.landed ? 1.8 : 4, far * 3)).sub(flat(drift.clone())).multiplyScalar(6);
      s.carry(back.clampLength(0, 12 + far * 12).multiplyScalar(STEP));
      return;
    }
    // The spine curls as it lands, so the hips sit back a little for the chest to be where it should.
    off.addScaledVector(new THREE.Vector3(go.x, 0, go.z), -0.12);
    // Anyone else can still be shot, so a body thrown by a blast slows down with the server's and doesn't sail past it.
    const urgent = Math.max(0, off.length() - 0.2) * 45;
    const rate = 4.5;
    const pull = off.multiplyScalar(rate * rate);
    pull.addScaledVector(flat(this.pace.clone().sub(drift)), rate * 1.4);
    s.carry(pull.clampLength(0, (this.landed ? 9 : 12) + urgent).multiplyScalar(STEP));
    if (this.landed) return;
    // Lie along the line the server uses for hits. Turning about the vertical is all it takes.
    const spine = flat(s.parts.head.p.clone().sub(s.parts.hips.p));
    if (spine.length() < 0.25) return;
    const turn = angleDelta(Math.atan2(-spine.x, -spine.z), this.condition.fall);
    for (const n of ["hips", "chest"] as const) s.parts[n].turn.y += clamp(turn * 90 - s.parts[n].w.y * 10, -70, 70) * STEP;
  }

  // -- Getting up --------------------------------------------------------------------

  /** Plant the hands, get the knees or feet underneath, then grow into the animated pose. */
  private getUp(s: Skeleton): void {
    const { rise } = this.condition;
    const early = 1 - THREE.MathUtils.smoothstep(rise, 0.3, 0.6);
    const effort = THREE.MathUtils.smoothstep(rise, 0, 0.25);
    const goal = early > 0 ? this.halfway(s) : null;
    const late = rise * rise;
    for (const n of PART_NAMES) {
      const to = goal ? { p: this.anim[n].p.clone().lerp(goal[n].p, early), q: this.anim[n].q.clone().slerp(goal[n].q, early) } : this.anim[n];
      if (n !== "hips") {
        const [a, b] = [this.animated(n), goal && relativeTo(goal, n)];
        s.muscle(n, b ? a.slerp(b, early) : a, 0.3 + 0.7 * effort, 14 + 10 * late);
      }
      // Muscles alone can't stand a body up, so it is also helped along, gently at first.
      s.pin(n, to, 4 + 5 * effort + 15 * late, 14 * effort + 110 * late, 0.25 + 0.75 * late);
    }
    s.carry(new THREE.Vector3(0, 9.81 * 0.75 * effort * STEP, 0));
    if (!s.gun) return;
    if (s.holding) s.pin("gun", this.grip, 4 + 18 * late, 5 + 100 * late);
    else s.pin("gun", this.grip, 3 + 20 * late, 20 + 160 * late);
  }

  /** Halfway up: sitting with the hands behind when lying face up, or on hands and knees. */
  private halfway(s: Skeleton): WorldPose {
    const floor = this.floorAt(s.parts.hips.p);
    const here = flat(s.parts.hips.p.clone()).lerp(flat(this.root.clone()), 0.5);
    const yaw = new THREE.Quaternion().setFromAxisAngle(UP, this.heading);
    const place = (x: number, y: number, z: number) => {
      const p = new THREE.Vector3(x, 0, z).applyQuaternion(yaw).add(here);
      p.y = this.floorAt(p.clone().setY(floor + 0.6)) + y;
      return p;
    };
    const lean = this.faceUp ? 0.35 : -1.15;
    const hips = place(0, this.faceUp ? 0.16 : 0.48, 0);
    return poseAt(hips, yaw, lean, {
      hand: (k) => (this.faceUp ? place(k * 0.3, 0.05, 0.3) : place(k * 0.24, 0.05, -0.55)),
      foot: (k) => (this.faceUp ? place(k * 0.15, LEG.ankle, -0.5) : place(k * 0.13, 0.1, 0.42)),
      elbow: this.faceUp ? new THREE.Vector3(0, -0.2, 1) : new THREE.Vector3(0, 0, 1),
      knee: this.faceUp ? UP : new THREE.Vector3(0, -1, -0.6),
    });
  }

  // -- Limbs -------------------------------------------------------------------------

  /** Reach for the wound, and press on it once there. */
  private clutch(s: Skeleton, strength: number): void {
    const { sore } = this;
    if (!sore || this.lost(sore.part) || this.lost(`fore${sore.hand}`)) return;
    const part = s.parts[sore.part];
    const { chest } = s.parts;
    const at = part.at(sore.at);
    // Come at it from the front, or from outside for a limb.
    const from = s.parts[`arm${sore.hand}`].p.clone().lerp(new THREE.Vector3(0, 0.1, -0.5).applyQuaternion(chest.q).add(chest.p), 0.5);
    const target = at.clone().add(from.sub(at).normalize().multiplyScalar(0.09));
    this.reachHand(s, sore.hand, target, strength, 18);
    const hand = s.hand(sore.hand);
    const gap = target.sub(hand);
    if (gap.length() > 0.16) return;
    const fore = s.parts[`fore${sore.hand}`];
    const hold = gap.multiplyScalar(500).sub(fore.velocityAt(hand).sub(part.velocityAt(at)).multiplyScalar(18));
    hold.clampLength(0, 70 * strength).multiplyScalar(STEP);
    fore.shove(hold, hand);
    part.shove(hold.negate(), at);
  }

  /** Throw an arm up and out, away from the way the body is going, in uneven circles. */
  private flail(s: Skeleton, k: Side, going: V3, strength: number): void {
    const { chest } = s.parts;
    const out = new THREE.Vector3(k === "R" ? 1 : -1, 0, 0).applyQuaternion(chest.q).setY(0).normalize();
    const turn = this.time * 11 + (k === "R" ? 0 : 2.4);
    const target = s.parts[`arm${k}`].p.clone()
      .addScaledVector(out, 0.36)
      .addScaledVector(going, -0.2 + 0.16 * Math.cos(turn))
      .addScaledVector(UP, 0.08 + 0.2 * Math.sin(turn));
    this.reachHand(s, k, target, strength * (this.isBusy(s, k) ? 0.6 : 1), 14);
  }

  private reachHand(s: Skeleton, k: Side, target: V3, strength: number, quickness: number): void {
    const { chest } = s.parts;
    const root = s.parts[`arm${k}`].p;
    const pole = new THREE.Vector3(k === "R" ? 0.7 : -0.7, -0.6, 0.5).applyQuaternion(chest.q);
    const { upper, lower } = limb(root, target, ARM.upper, -HAND.y, pole);
    s.muscle(`arm${k}`, s.relative(`arm${k}`, upper), strength, quickness);
    s.muscle(`fore${k}`, upper.invert().multiply(lower), strength, quickness);
  }

  private legTo(s: Skeleton, k: Side, target: V3) {
    const pole = new THREE.Vector3(k === "R" ? 0.15 : -0.15, 0, -1).applyQuaternion(s.parts.hips.q);
    return limb(s.parts[`leg${k}`].p, target, LEG.upper, LEG.lower, pole);
  }

  private reachFoot(s: Skeleton, k: Side, target: V3, strength: number): void {
    const { upper, lower } = this.legTo(s, k, target);
    s.muscle(`leg${k}`, s.relative(`leg${k}`, upper), strength, 24);
    s.muscle(`foot${k}`, lower.clone().invert().multiply(new THREE.Quaternion().setFromAxisAngle(UP, yawOf(s.parts.hips.q))), strength, 16);
    s.muscle(`shin${k}`, upper.invert().multiply(lower), strength, 24);
  }

  // -- Housekeeping --------------------------------------------------------------------

  private floorAt(p: V3): number {
    const drop = this.physics.reach(p.clone().setY(p.y + 0.05), new THREE.Vector3(0, -1, 0), 3);
    return drop === null ? terrainHeight(this.map, p.x, p.z, p.y) : p.y + 0.05 - drop;
  }

  /** Terrain is a thin sheet, so lift out anything that was forced through it. */
  private keepAboveGround(s: Skeleton): void {
    for (const part of s.all) {
      const floor = terrainHeight(this.map, part.com.x, part.com.z, part.com.y);
      if (part.com.y > floor - 0.05) continue;
      part.push.y += (Math.min(4, (floor - part.com.y) * 12) - Math.min(0, part.v.y)) * part.mass;
    }
  }

  /** Stop simulating the dead once they lie still. */
  private settle(s: Skeleton): void {
    if (this.condition.mood !== "dead" || this.since < 1) return;
    const moving = s.all.reduce((most, p) => Math.max(most, p.v.length() + p.w.length() * 0.1), 0);
    this.quiet = moving < 0.12 ? this.quiet + STEP : 0;
    if (this.quiet > 0.5 || this.since > 12) this.asleep = true;
  }

  private asleep = false;

  // -- Output ----------------------------------------------------------------------------

  /** Blend the physical body into `pose`, which is in the soldier's own space. Runs after the physics. */
  apply(pose: Pose, weapon: THREE.Object3D, group: THREE.Object3D): void {
    if (this.asleep) {
      this.asleep = false;
      if (this.skeleton && this.condition.mood === "dead") this.freeze();
    }
    const { weight } = this;
    if (weight === 0) return;
    const away = group.quaternion.clone().invert();
    const mix = (from: Joint, to: { p: V3; q: THREE.Quaternion }) => {
      from.p.lerp(group.worldToLocal(to.p), weight);
      from.q.slerp(to.q.premultiply(away), weight);
    };
    const now = this.now();
    const hands = Object.fromEntries(SIDES.map((k) => [k, {
      p: new THREE.Vector3(0, -ARM.lower, 0).applyQuaternion(now.parts[`fore${k}`].q).add(now.parts[`fore${k}`].p),
      q: now.parts[`fore${k}`].q.clone(),
    }])) as Record<Side, Joint>;
    for (const n of BONE_NAMES) mix(pose[n], n === "handR" ? hands.R : n === "handL" ? hands.L : now.parts[n]);
    mix({ p: weapon.position, q: weapon.quaternion }, now.gun);
  }

  /** Where everything is between the last two physics steps. */
  private now(): { parts: WorldPose; gun: Joint } {
    if (this.still) {
      const parts = jointSet();
      for (const n of PART_NAMES) {
        parts[n].p.copy(this.still.parts[n].p);
        parts[n].q.copy(this.still.parts[n].q);
      }
      return { parts, gun: { p: this.still.gun.p.clone(), q: this.still.gun.q.clone() } };
    }
    const s = this.skeleton!;
    const t = this.physics.between;
    // The parts hold where they were when the last step began.
    const between = ({ body, p, q }: { body: Skeleton["parts"]["hips"]["body"]; p: V3; q: THREE.Quaternion }): Joint => ({
      p: new THREE.Vector3().copy(body.translation()).lerp(p, 1 - t),
      q: new THREE.Quaternion().copy(body.rotation() as THREE.Quaternion).slerp(q, 1 - t),
    });
    return {
      parts: Object.fromEntries(PART_NAMES.map((n) => [n, between(s.parts[n])])) as WorldPose,
      gun: s.gun ? between(s.gun) : { p: this.grip.p.clone(), q: this.grip.q.clone() },
    };
  }
}

/** The bone closest to a hit, and the closest point on it. */
function nearest(parts: WorldPose, zone: Place, at: V3): { part: PartName; point: V3 } {
  let part: PartName = PLACES[zone][0];
  let point = parts[part].p.clone();
  let best = Infinity;
  for (const n of PLACES[zone]) {
    const { p, q } = parts[n];
    const end = new THREE.Vector3(0, LIMB_LENGTH[n] ? -LIMB_LENGTH[n] : 0.26, 0).applyQuaternion(q).add(p);
    const near = new THREE.Line3(p, end).closestPointToPoint(at, true, new THREE.Vector3());
    const d = near.distanceTo(at) - (LIMB_LENGTH[n] ? 0.05 : 0.14);
    if (d < best) [best, part, point] = [d, n, near];
  }
  return { part, point };
}

const HALF_TURN = new THREE.Quaternion(0, 1, 0, 0);

const bend = (x: number, y = 0, z = 0) => new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z));

const relativeTo = (pose: WorldPose, n: PartName) => pose[parentOf(n)].q.clone().invert().multiply(pose[n].q);

function yawOf(q: THREE.Quaternion): number {
  const f = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
  return Math.atan2(-f.x, -f.z);
}

function limb(root: V3, target: V3, upperLength: number, lowerLength: number, pole: V3) {
  const { mid, end, bend: front } = solveLimb(root, target, upperLength, lowerLength, pole);
  const upper = new THREE.Quaternion();
  const lower = new THREE.Quaternion();
  pointBone(root, mid, front, upper);
  pointBone(mid, end, front, lower);
  return { mid, end, upper, lower };
}

/** Whole-body pose from where the hips, hands and feet should be. Positive `lean` is backward. */
function poseAt(
  hips: V3,
  yaw: THREE.Quaternion,
  lean: number,
  { hand, foot, elbow, knee }: { hand(side: 1 | -1): V3; foot(side: 1 | -1): V3; elbow: V3; knee: V3 },
): WorldPose {
  const pose = jointSet();
  const tilt = (share: number) => yaw.clone().multiply(new THREE.Quaternion().setFromAxisAngle(X, lean * share));
  const chain = (n: PartName, q: THREE.Quaternion) => {
    pose[n].p.copy(boneOffset(n)).applyQuaternion(pose[parentOf(n)].q).add(pose[parentOf(n)].p);
    pose[n].q.copy(q);
  };
  pose.hips.p.copy(hips);
  pose.hips.q.copy(tilt(0.8));
  chain("belly", tilt(0.9));
  chain("chest", tilt(1));
  chain("head", tilt(0.3));
  for (const k of SIDES) {
    const side = k === "R" ? 1 : -1;
    chain(`arm${k}`, pose.chest.q);
    const arm = limb(pose[`arm${k}`].p, hand(side), ARM.upper, ARM.lower, elbow.clone().applyQuaternion(yaw));
    pose[`arm${k}`].q.copy(arm.upper);
    pose[`fore${k}`] = { p: arm.mid, q: arm.lower };
    chain(`leg${k}`, pose.hips.q);
    const leg = limb(pose[`leg${k}`].p, foot(side), LEG.upper, LEG.lower, knee.clone().applyQuaternion(yaw));
    pose[`leg${k}`].q.copy(leg.upper);
    pose[`shin${k}`] = { p: leg.mid, q: leg.lower };
    pose[`foot${k}`] = { p: leg.end, q: yaw.clone() };
  }
  return pose;
}
