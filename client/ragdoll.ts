import * as THREE from "three";
import { type Box, type GameMap, terrainHeight } from "../shared/map";
import { clamp } from "../shared/math";
import type { HitZone } from "../shared/soldier";
import { boneOffset, type BoneName, BONE_NAMES, type Pose } from "./rig";
import { pointBone } from "./limb";

/** Point masses that make up the body, plus the two ends of the weapon. */
const POINTS = {
  head: { r: 0.12, mass: 1.2 },
  neck: { r: 0.11, mass: 2.4 },
  pelvis: { r: 0.12, mass: 3 },
  shoulderR: { r: 0.09, mass: 2 },
  shoulderL: { r: 0.09, mass: 2 },
  elbowR: { r: 0.06, mass: 0.8 },
  elbowL: { r: 0.06, mass: 0.8 },
  handR: { r: 0.05, mass: 0.6 },
  handL: { r: 0.05, mass: 0.6 },
  hipR: { r: 0.1, mass: 2.4 },
  hipL: { r: 0.1, mass: 2.4 },
  kneeR: { r: 0.07, mass: 1.3 },
  kneeL: { r: 0.07, mass: 1.3 },
  ankleR: { r: 0.07, mass: 0.9 },
  ankleL: { r: 0.07, mass: 0.9 },
  grip: { r: 0.04, mass: 0.5 },
  muzzle: { r: 0.03, mass: 0.35 },
} as const;
type PointName = keyof typeof POINTS;
const NAMES = Object.keys(POINTS) as PointName[];
const SIDES = ["R", "L"] as const;

/** [a, b, stiffness]. Rest lengths come from the pose the body starts in. */
const LINKS: readonly [PointName, PointName, number][] = [
  ["head", "neck", 1],
  ["shoulderR", "shoulderL", 1],
  ["neck", "shoulderR", 1],
  ["neck", "shoulderL", 1],
  ["neck", "pelvis", 0.9],
  ["hipR", "hipL", 1],
  ["pelvis", "hipR", 1],
  ["pelvis", "hipL", 1],
  ["shoulderR", "hipR", 0.45],
  ["shoulderL", "hipL", 0.45],
  ["shoulderR", "hipL", 0.45],
  ["shoulderL", "hipR", 0.45],
  ["head", "shoulderR", 0.4],
  ["head", "shoulderL", 0.4],
  ["shoulderR", "elbowR", 1],
  ["shoulderL", "elbowL", 1],
  ["elbowR", "handR", 1],
  ["elbowL", "handL", 1],
  ["hipR", "kneeR", 1],
  ["hipL", "kneeL", 1],
  ["kneeR", "ankleR", 1],
  ["kneeL", "ankleL", 1],
  ["grip", "muzzle", 1],
];

/** Closest these points may get, so joints don't fold flat and limbs don't merge. */
const GAPS: readonly [PointName, PointName, number][] = [
  ["hipR", "ankleR", 0.36],
  ["hipL", "ankleL", 0.36],
  ["shoulderR", "handR", 0.2],
  ["shoulderL", "handL", 0.2],
  ["kneeR", "kneeL", 0.15],
  ["ankleR", "ankleL", 0.14],
  ["head", "pelvis", 0.5],
  ["neck", "kneeR", 0.6],
  ["neck", "kneeL", 0.6],
  ["head", "kneeR", 0.6],
  ["head", "kneeL", 0.6],
  ["neck", "ankleR", 0.62],
  ["neck", "ankleL", 0.62],
  ["handR", "pelvis", 0.17],
  ["handL", "pelvis", 0.17],
];

const STEP = 1 / 60;
const GRAVITY = 9.8;
/** How long a falling soldier fights to stay up. */
const BALANCE_TIME = 0.55;

export type Mood = "steady" | "falling" | "rising" | "wounded" | "dead";

export interface Wound {
  zone: HitZone;
  at: THREE.Vector3;
  dir: THREE.Vector3;
  force: number;
}

interface Mass {
  p: THREE.Vector3;
  last: THREE.Vector3;
  target: THREE.Vector3;
}

const closestLimb: Record<HitZone, PointName[]> = {
  head: ["head"],
  body: ["shoulderR", "shoulderL", "neck", "pelvis"],
  legs: ["kneeR", "kneeL", "hipR", "hipL"],
};

/**
 * A physical body whose muscles chase the animated pose. How hard they pull depends on what the
 * soldier is trying to do: absorb a hit, keep their balance, break a fall, hold a wound or get up.
 * This is for looks only. The server decides who is down and for how long.
 */
export class Ragdoll {
  private readonly m: Record<PointName, Mass>;
  private readonly links: { a: Mass; b: Mass; length: number; stiffness: number; wa: number; wb: number }[] = [];
  private boxes: Box[] = [];
  private known: Box[] | null = null;
  private active = false;
  private owed = 0;
  /** 1 is fully in control of the pose, 0 is limp. */
  private control = 1;
  private fallTime = 0;
  private stillFor = 0;
  private mood: Mood = "steady";
  private wound: Wound | null = null;
  private clutch: { point: PointName; hand: "R" | "L"; until: number } | null = null;
  private time = Math.random() * 10;
  private readonly push = new THREE.Vector3();
  private readonly torso = { q: new THREE.Quaternion() };

  constructor(private readonly map: GameMap) {
    this.m = Object.fromEntries(
      NAMES.map((n) => [n, { p: new THREE.Vector3(), last: new THREE.Vector3(), target: new THREE.Vector3() }]),
    ) as Record<PointName, Mass>;
  }

  /** How much of the final pose comes from physics. */
  get weight(): number {
    return this.active ? clamp((1 - this.control) * 6, 0, 1) : 0;
  }

  hit(wound: Wound): void {
    this.wound = wound;
    this.stillFor = 0;
    this.control = Math.min(this.control, clamp(1 - 0.42 * wound.force, 0.18, 0.7));
  }

  /**
   * Move the physical body and blend it into `pose`, which is in the soldier's own space.
   * `rise` runs from 0 to 1 while getting up.
   */
  update(dt: number, mood: Mood, rise: number, pose: Pose, weapon: THREE.Group, muzzleZ: number, group: THREE.Group): void {
    this.time += dt;
    if (mood !== this.mood) {
      const wasDown = this.mood !== "steady";
      if (mood !== "steady" && !wasDown) this.fallTime = 0;
      this.mood = mood;
      this.stillFor = 0;
    }
    if (mood === "steady") this.control = Math.min(1, this.control + dt * 1.5);
    else if (mood === "rising") this.control = Math.max(0.03, rise * rise * (3 - 2 * rise) * 0.97);
    else this.control = 0;
    if (mood !== "steady") this.fallTime += dt;

    this.readTargets(pose, weapon, muzzleZ, group);
    if (this.control >= 0.999) {
      this.active = false;
      this.wound = null;
      this.clutch = null;
      this.follow(dt);
      return;
    }
    if (!this.active) this.start();
    if (this.known !== this.map.boxes) {
      this.findBoxes();
      this.stillFor = 0;
    }
    if (this.wound) this.strike(this.wound);

    if (this.stillFor < 1.2) {
      this.owed = Math.min(this.owed + dt, STEP * 5);
      while (this.owed >= STEP) {
        this.owed -= STEP;
        this.step();
      }
    }
    this.writePose(pose, weapon, group);
  }

  // -- Set-up --------------------------------------------------------------------

  private readTargets(pose: Pose, weapon: THREE.Group, muzzleZ: number, group: THREE.Group): void {
    const set = (n: PointName, v: THREE.Vector3) => group.localToWorld(this.m[n].target.copy(v));
    set("head", new THREE.Vector3(0, 0.14, 0).applyQuaternion(pose.head.q).add(pose.head.p));
    set("neck", pose.head.p);
    set("pelvis", pose.hips.p);
    for (const s of SIDES) {
      set(`shoulder${s}`, pose[`arm${s}`].p);
      set(`elbow${s}`, pose[`fore${s}`].p);
      set(`hand${s}`, pose[`hand${s}`].p);
      set(`hip${s}`, pose[`leg${s}`].p);
      set(`knee${s}`, pose[`shin${s}`].p);
      set(`ankle${s}`, pose[`foot${s}`].p);
    }
    set("grip", weapon.position);
    set("muzzle", new THREE.Vector3(0, 0.065, muzzleZ).applyQuaternion(weapon.quaternion).add(weapon.position));
  }

  /** Shadow the animation while in full control, so a hit starts with the right momentum. */
  private follow(dt: number): void {
    const back = dt > 0 ? STEP / dt : 0;
    for (const n of NAMES) {
      const { p, last, target } = this.m[n];
      last.copy(target).addScaledVector(last.subVectors(target, p), -back);
      if (last.distanceToSquared(target) > 0.04) last.copy(target);
      p.copy(target);
    }
  }

  private start(): void {
    this.active = true;
    this.owed = STEP;
    // First use after spawning: the masses haven't followed the body yet.
    if (this.m.pelvis.p.distanceToSquared(this.m.pelvis.target) > 1) {
      for (const n of NAMES) {
        this.m[n].p.copy(this.m[n].target);
        this.m[n].last.copy(this.m[n].target);
      }
    }
    if (this.links.length === 0) {
      for (const [a, b, stiffness] of LINKS) {
        const [ma, mb] = [POINTS[a].mass, POINTS[b].mass];
        const length = this.m[a].target.distanceTo(this.m[b].target);
        this.links.push({ a: this.m[a], b: this.m[b], length, stiffness, wa: mb / (ma + mb), wb: ma / (ma + mb) });
      }
    }
    this.findBoxes();
  }

  /** Solids within reach. Looked up again whenever the map's list changes, as when a wall breaks. */
  private findBoxes(): void {
    this.known = this.map.boxes;
    const { x, z } = this.m.pelvis.p;
    this.boxes = this.map.boxes.filter((b) => Math.abs(b.x - x) < b.hx + 4 && Math.abs(b.z - z) < b.hz + 4);
  }

  /** Put the bullet's push into the part it hit, with a share for the whole body. */
  private strike({ zone, at, dir, force }: Wound): void {
    let struck: PointName = "neck";
    let best = Infinity;
    for (const n of closestLimb[zone]) {
      const d = this.m[n].p.distanceToSquared(at);
      if (d < best) {
        best = d;
        struck = n;
      }
    }
    const flat = this.push.set(dir.x, 0, dir.z).normalize();
    const local = this.mood === "steady" ? 2.1 : 3;
    this.kick(struck, dir, force * local);
    for (const n of NAMES) this.kick(n, flat, force * (this.mood === "steady" ? 0.25 : 0.65));
    // Free hand goes to the wound.
    const right = this.m.handR.p.distanceToSquared(at) < this.m.handL.p.distanceToSquared(at);
    this.clutch = { point: struck, hand: right ? "R" : "L", until: this.time + 1.1 + force * 0.5 };
    this.wound = null;
  }

  private kick(n: PointName, dir: THREE.Vector3, speed: number): void {
    this.m[n].last.addScaledVector(dir, -speed * STEP);
  }

  // -- Simulation ------------------------------------------------------------------

  private step(): void {
    const falling = this.mood === "falling" || this.mood === "wounded" || this.mood === "dead";
    const c = this.control;
    // Legs hold weight while there is control, and briefly while fighting for balance.
    const fight = falling ? Math.max(0, 1 - this.fallTime / BALANCE_TIME) : 0;
    const support = this.mood === "steady" ? 0.55 + 0.45 * c : Math.max(c, fight * 0.85);
    let motion = 0;
    for (const n of NAMES) {
      const { p, last } = this.m[n];
      const drag = 0.988;
      const vx = clamp((p.x - last.x) * drag, -0.16, 0.16);
      const vy = clamp((p.y - last.y) * drag, -0.2, 0.2);
      const vz = clamp((p.z - last.z) * drag, -0.16, 0.16);
      motion = Math.max(motion, Math.abs(vx) + Math.abs(vy) + Math.abs(vz));
      last.copy(p);
      p.x += vx;
      p.y += vy - GRAVITY * (1 - support) * STEP * STEP;
      p.z += vz;
    }

    if (this.mood === "steady") this.absorb(c);
    else if (this.mood === "rising") this.getUp(c);
    else this.fall(fight);
    this.torsoFrame();
    this.holdWeapon();
    for (let i = 0; i < 7; i++) {
      this.solveLinks();
      this.solveHinges();
      this.solveContacts();
    }
    // Let settled bodies sleep. The wounded keep moving.
    this.stillFor = this.mood === "dead" && motion < 0.0035 ? this.stillFor + STEP : 0;
  }

  private chase(n: PointName, rate: number): void {
    const { p, target } = this.m[n];
    p.lerp(target, rate);
  }

  /** Stay on both feet: legs step normally while the upper body rides out the hit. */
  private absorb(c: number): void {
    const upper = 0.035 + 0.4 * c * c * c;
    for (const n of NAMES) {
      const leg = n.startsWith("ankle") ? 0.75 : n.startsWith("knee") || n.startsWith("hip") ? 0.3 : n === "pelvis" ? 0.22 : upper;
      this.chase(n, Math.max(leg, upper));
    }
    const off = this.m.neck.p.clone().sub(this.m.neck.target).setY(0);
    // Throw the free arm out against the direction of the lean.
    const hand = this.clutch?.hand ?? "L";
    if (off.length() > 0.07) {
      const out = this.m[`shoulder${hand}`].p.clone().addScaledVector(off.normalize(), -0.42);
      out.y += 0.05;
      this.m[`hand${hand}`].p.lerp(out, 0.1 * (1 - c));
    }
    this.holdWound(0.1 * (1 - c));
  }

  /** Step under the falling weight, windmill, then give in and break the fall. */
  private fall(fight: number): void {
    const { pelvis, neck } = this.m;
    const speed = new THREE.Vector3().subVectors(pelvis.p, pelvis.last).divideScalar(STEP).setY(0);
    const floor = this.floorAt(pelvis.p);
    const height = pelvis.p.y - floor;

    if (fight > 0) {
      // Move one foot at a time toward where the body will be.
      const leading = Math.floor(this.fallTime / 0.2) % 2 === 0 ? "R" : "L";
      const catchPoint = pelvis.p.clone().addScaledVector(speed, 0.28);
      const ankle = this.m[`ankle${leading}`];
      catchPoint.y = floor + 0.08 + Math.sin(((this.fallTime / 0.2) % 1) * Math.PI) * 0.12;
      ankle.p.lerp(catchPoint, 0.16 * fight);
      for (const s of SIDES) {
        const turn = this.fallTime * 13 + (s === "R" ? 0 : Math.PI);
        const side = this.m[`shoulder${s}`].p.clone().sub(neck.p).setY(0).normalize();
        const reach = this.m[`shoulder${s}`].p
          .clone()
          .addScaledVector(side, 0.34)
          .add(new THREE.Vector3(0, Math.sin(turn) * 0.3, 0));
        this.m[`hand${s}`].p.lerp(reach, 0.12 * fight);
      }
      return;
    }

    this.uncurl(this.mood === "wounded" ? 0.02 : 0.05);
    if (height > 0.3) {
      // Reach for the ground and tuck the chin.
      for (const s of SIDES) {
        const hand = this.m[`hand${s}`];
        const ground = this.m[`shoulder${s}`].p.clone().addScaledVector(speed, 0.16);
        ground.y = this.floorAt(ground) + 0.05;
        if (this.m[`shoulder${s}`].p.y - ground.y < 1) hand.p.lerp(ground, 0.09);
      }
      const front = new THREE.Vector3(0, 0, -1).applyQuaternion(this.torso.q);
      this.m.head.p.addScaledVector(front, 0.004);
      for (const s of SIDES) this.bendKnee(s, 0.05);
      return;
    }

    if (this.mood === "dead" && this.fallTime > 1.6) return;
    this.holdWound(0.06);
    if (this.mood !== "wounded") return;
    // Slow, uneven movement while waiting for help.
    const pain = Math.max(0, Math.sin(this.time * 0.9)) * 0.03;
    this.bendKnee("R", pain);
    this.bendKnee("L", Math.max(0, Math.sin(this.time * 0.7 + 2)) * 0.022);
    this.m.neck.p.y += Math.max(0, Math.sin(this.time * 1.3)) * 0.0011;
    this.m.head.p.y += Math.max(0, Math.sin(this.time * 1.3)) * 0.0016;
  }

  /** Push off the ground with both hands, then let the animated kneel and stand take over. */
  private getUp(c: number): void {
    const early = clamp(1 - c * 2.4, 0, 1);
    const rate = 0.03 + 0.42 * c * c;
    for (const n of NAMES) {
      const hand = n === "handR" || n === "handL";
      this.chase(n, hand ? rate * (1 - early) : n === "pelvis" || n === "neck" ? rate + 0.03 : rate);
    }
    if (early <= 0) return;
    for (const s of SIDES) {
      const plant = this.m[`shoulder${s}`].p.clone();
      const out = plant.clone().sub(this.m.neck.p).setY(0).normalize();
      plant.addScaledVector(out, 0.14);
      plant.y = this.floorAt(plant) + 0.05;
      this.m[`hand${s}`].p.lerp(plant, 0.14 * early);
    }
  }

  /** Let the legs trail away from the head, so bodies come to rest lying out and not in a ball. */
  private uncurl(rate: number): void {
    const axis = this.m.pelvis.p.clone().sub(this.m.neck.p).setY(0);
    if (axis.lengthSq() < 1e-4) return;
    axis.normalize();
    for (const s of SIDES) {
      const hip = this.m[`hip${s}`].p;
      for (const [joint, along] of [["knee", 0.42], ["ankle", 0.8]] as const) {
        const p = this.m[`${joint}${s}`].p;
        const rest = hip.clone().addScaledVector(axis, along);
        rest.y = this.floorAt(rest) + 0.08;
        p.lerp(rest, rate);
      }
    }
  }

  private bendKnee(s: "R" | "L", amount: number): void {
    const hip = this.m[`hip${s}`].p;
    const tucked = hip.clone().lerp(this.m[`ankle${s}`].p, 0.7);
    this.m[`ankle${s}`].p.lerp(tucked, amount);
    this.m[`knee${s}`].p.y += amount * 0.12;
  }

  private holdWound(rate: number): void {
    const c = this.clutch;
    if (!c || (this.mood !== "wounded" && this.time > c.until)) return;
    const front = new THREE.Vector3(0, 0, -0.13).applyQuaternion(this.torso.q);
    this.m[`hand${c.hand}`].p.lerp(this.m[c.point].p.clone().add(front), rate);
  }

  private torsoFrame(): void {
    const { shoulderR, shoulderL, neck, pelvis } = this.m;
    basis(shoulderR.p.clone().sub(shoulderL.p), neck.p.clone().sub(pelvis.p), this.torso.q);
  }

  /** The weapon stays in the trigger hand until the soldier is out of the fight. */
  private holdWeapon(): void {
    if (this.mood === "wounded" || this.mood === "dead") return;
    const { grip, muzzle } = this.m;
    const right = grip.target.distanceToSquared(this.m.handR.target) < grip.target.distanceToSquared(this.m.handL.target);
    const s = right ? "R" : "L";
    const hand = this.m[`hand${s}`].p;
    grip.p.lerp(hand, 0.85);
    // Point roughly along the forearm.
    const along = hand.clone().sub(this.m[`elbow${s}`].p).normalize().multiplyScalar(0.7).add(grip.p);
    muzzle.p.lerp(along, 0.05 * (1 - this.control));
  }

  private solveLinks(): void {
    for (const { a, b, length, stiffness, wa, wb } of this.links) {
      const dx = b.p.x - a.p.x;
      const dy = b.p.y - a.p.y;
      const dz = b.p.z - a.p.z;
      const d = Math.hypot(dx, dy, dz) || 1e-6;
      const k = ((d - length) / d) * stiffness;
      a.p.x += dx * k * wa;
      a.p.y += dy * k * wa;
      a.p.z += dz * k * wa;
      b.p.x -= dx * k * wb;
      b.p.y -= dy * k * wb;
      b.p.z -= dz * k * wb;
    }
    for (const [na, nb, gap] of GAPS) {
      const a = this.m[na].p;
      const b = this.m[nb].p;
      const d = a.distanceTo(b);
      if (d >= gap || d < 1e-6) continue;
      const push = b.clone().sub(a).multiplyScalar(((gap - d) / d) * 0.5);
      a.sub(push);
      b.add(push);
    }
  }

  /** Knees only bend forward and elbows only bend back. */
  private solveHinges(): void {
    const { hipR, hipL } = this.m;
    const up = this.m.neck.p.clone().sub(this.m.pelvis.p);
    const front = up.cross(hipR.p.clone().sub(hipL.p)).normalize();
    for (const s of SIDES) {
      this.hinge(this.m[`hip${s}`].p, this.m[`knee${s}`].p, this.m[`ankle${s}`].p, front, 0.02);
      this.hinge(this.m[`shoulder${s}`].p, this.m[`elbow${s}`].p, this.m[`hand${s}`].p, front, -0.05, -1);
    }
  }

  private hinge(a: THREE.Vector3, mid: THREE.Vector3, b: THREE.Vector3, front: THREE.Vector3, least: number, sign = 1): void {
    const line = b.clone().sub(a);
    const t = clamp(mid.clone().sub(a).dot(line) / (line.lengthSq() || 1), 0, 1);
    const bend = mid.clone().sub(a).addScaledVector(line, -t).dot(front) * sign;
    if (bend < least) mid.addScaledVector(front, (least - bend) * 0.5 * sign);
  }

  private floorAt(p: THREE.Vector3): number {
    let y = terrainHeight(this.map, p.x, p.z);
    for (const b of this.boxes) {
      const top = b.y + b.hy;
      if (top > y && top < p.y + 0.15 && Math.abs(p.x - b.x) < b.hx && Math.abs(p.z - b.z) < b.hz) y = top;
    }
    return y;
  }

  private solveContacts(): void {
    for (const n of NAMES) {
      const { p, last } = this.m[n];
      const r = POINTS[n].r;
      const floor = terrainHeight(this.map, p.x, p.z) + r;
      let touching = false;
      if (p.y < floor) {
        p.y = floor;
        touching = true;
      }
      for (const b of this.boxes) {
        const dx = p.x - b.x;
        const dy = p.y - b.y;
        const dz = p.z - b.z;
        const ox = b.hx + r - Math.abs(dx);
        const oy = b.hy + r - Math.abs(dy);
        const oz = b.hz + r - Math.abs(dz);
        if (ox <= 0 || oy <= 0 || oz <= 0) continue;
        if (oy < ox && oy < oz) {
          p.y += Math.sign(dy) * oy;
          touching = dy > 0;
        } else if (ox < oz) p.x += Math.sign(dx) * ox;
        else p.z += Math.sign(dz) * oz;
      }
      if (touching) {
        // Friction, and no bounce.
        last.x += (p.x - last.x) * 0.12;
        last.z += (p.z - last.z) * 0.12;
        last.y = Math.max(last.y, p.y);
      }
    }
  }

  // -- Output ------------------------------------------------------------------------

  private writePose(pose: Pose, weapon: THREE.Group, group: THREE.Group): void {
    const w = this.weight;
    const at = (n: PointName) => group.worldToLocal(this.m[n].p.clone());
    const p = Object.fromEntries(NAMES.map((n) => [n, at(n)])) as Record<PointName, THREE.Vector3>;
    const out = {} as Record<BoneName, { p: THREE.Vector3; q: THREE.Quaternion }>;
    const chestUp = p.neck.clone().sub(p.pelvis);
    const hips = basis(p.hipR.clone().sub(p.hipL), chestUp, new THREE.Quaternion());
    const chest = basis(p.shoulderR.clone().sub(p.shoulderL), chestUp, new THREE.Quaternion());
    out.hips = { p: p.pelvis, q: hips };
    out.belly = {
      p: boneOffset("belly").applyQuaternion(hips).add(p.pelvis),
      q: hips.clone().slerp(chest, 0.5),
    };
    out.chest = { p: boneOffset("head").negate().applyQuaternion(chest).add(p.neck), q: chest };
    out.head = {
      p: p.neck,
      q: basis(new THREE.Vector3(1, 0, 0).applyQuaternion(chest), p.head.clone().sub(p.neck), new THREE.Quaternion()),
    };
    const front = new THREE.Vector3(0, 0, -1);
    for (const s of SIDES) {
      const limb = (a: BoneName, b: BoneName, c: BoneName, pa: THREE.Vector3, pb: THREE.Vector3, pc: THREE.Vector3, rest: THREE.Vector3) => {
        const line = pc.clone().sub(pa);
        const t = pb.clone().sub(pa).dot(line) / (line.lengthSq() || 1);
        const bend = pb.clone().sub(pa).addScaledVector(line, -t);
        // A straight limb has no bend direction of its own, so ease toward the torso's.
        bend.addScaledVector(rest, 0.04).normalize();
        const upper = new THREE.Quaternion();
        const lower = new THREE.Quaternion();
        pointBone(pa, pb, bend, upper);
        pointBone(pb, pc, bend, lower);
        const end = pose[b].q.clone().invert().multiply(pose[c].q);
        out[a] = { p: pa, q: upper };
        out[b] = { p: pb, q: lower };
        out[c] = { p: pc, q: lower.clone().multiply(end) };
      };
      const back = front.clone().negate().applyQuaternion(chest);
      const ahead = front.clone().applyQuaternion(hips);
      limb(`arm${s}`, `fore${s}`, `hand${s}`, p[`shoulder${s}`], p[`elbow${s}`], p[`hand${s}`], back);
      limb(`leg${s}`, `shin${s}`, `foot${s}`, p[`hip${s}`], p[`knee${s}`], p[`ankle${s}`], ahead);
    }
    for (const n of BONE_NAMES) {
      pose[n].p.lerp(out[n].p, w);
      pose[n].q.slerp(out[n].q, w);
    }
    const aim = new THREE.Quaternion().setFromUnitVectors(front, p.muzzle.clone().sub(p.grip).normalize());
    weapon.position.lerp(p.grip, w);
    weapon.quaternion.slerp(aim, w);
  }
}

/** Rotation whose X follows `right` and whose Y follows `up`. */
function basis(right: THREE.Vector3, up: THREE.Vector3, out: THREE.Quaternion): THREE.Quaternion {
  const y = up.normalize();
  const x = right.addScaledVector(y, -right.dot(y)).normalize();
  return out.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, new THREE.Vector3().crossVectors(x, y)));
}
