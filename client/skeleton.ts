import type RAPIER from "@dimforge/rapier3d-compat";
import * as THREE from "three";
import { clamp } from "../shared/math";
import { GROUND, CHUNK, group, LIMB, LOG, type Physics, STEP } from "./physics";
import { boneOffset, type BoneName, type Joint } from "./rig";

type V3 = THREE.Vector3;
type Range = readonly [number, number];

/** Bones that get a rigid body of their own. Hands are the ends of the forearms. */
export type PartName = Exclude<BoneName, "handR" | "handL">;

interface PartSpec {
  parent: PartName | null;
  mass: number;
  /** Capsule from `a` to `b`, or a box when `box` is set. Same space as the bone. */
  a: readonly [number, number, number];
  b: readonly [number, number, number];
  r: number;
  box?: readonly [number, number, number];
  /** Most torque the muscles around the joint can make, in newton metres. */
  power: number;
  /** How far the joint turns: about X (bending), about Y (twisting) and about Z (sideways). */
  bend: Range;
  twist: number;
  side: Range;
  /** Knees and elbows only bend. */
  hinge?: true;
}

const arm = (s: 1 | -1): PartSpec => ({
  parent: "chest", mass: 2.4, a: [0, -0.05, 0], b: [0, -0.24, 0], r: 0.05, power: 75,
  bend: [-0.9, 2.7], twist: 1.7, side: s > 0 ? [-0.8, 2.2] : [-2.2, 0.8],
});
const fore = (parent: PartName): PartSpec => ({
  parent, mass: 1.8, a: [0, -0.05, 0], b: [0, -0.27, 0], r: 0.045, power: 50,
  bend: [-2.4, -0.04], twist: 0, side: [0, 0], hinge: true,
});
const leg = (s: 1 | -1): PartSpec => ({
  parent: "hips", mass: 8.5, a: [0, -0.07, 0], b: [0, -0.37, 0], r: 0.075, power: 220,
  bend: [-0.45, 2.1], twist: 0.6, side: s > 0 ? [-0.3, 0.9] : [-0.9, 0.3],
});
const shin = (parent: PartName): PartSpec => ({
  parent, mass: 3.8, a: [0, -0.05, 0], b: [0, -0.37, 0], r: 0.055, power: 180,
  bend: [-2.4, -0.03], twist: 0, side: [0, 0], hinge: true,
});
const foot = (parent: PartName): PartSpec => ({
  parent, mass: 1.2, a: [0, -0.045, -0.05], b: [0, -0.045, -0.05], r: 0, box: [0.045, 0.035, 0.12], power: 90,
  bend: [-0.9, 0.45], twist: 0.3, side: [-0.3, 0.3],
});

/** Parents come before their children. */
const PARTS: Record<PartName, PartSpec> = {
  hips: { parent: null, mass: 12, a: [-0.07, 0, 0], b: [0.07, 0, 0], r: 0.11, power: 0, bend: [0, 0], twist: 0, side: [0, 0] },
  belly: { parent: "hips", mass: 10, a: [-0.06, 0.09, 0], b: [0.06, 0.09, 0], r: 0.1, power: 180, bend: [-0.7, 0.35], twist: 0.45, side: [-0.4, 0.4] },
  chest: { parent: "belly", mass: 20, a: [-0.08, 0.17, 0], b: [0.08, 0.17, 0], r: 0.125, power: 160, bend: [-0.6, 0.35], twist: 0.45, side: [-0.35, 0.35] },
  head: { parent: "chest", mass: 5, a: [0, 0.12, -0.01], b: [0, 0.13, -0.01], r: 0.115, power: 32, bend: [-0.75, 1.2], twist: 1.2, side: [-0.6, 0.6] },
  armR: arm(1),
  foreR: fore("armR"),
  armL: arm(-1),
  foreL: fore("armL"),
  legR: leg(1),
  shinR: shin("legR"),
  footR: foot("shinR"),
  legL: leg(-1),
  shinL: shin("legL"),
  footL: foot("shinL"),
};
export const PART_NAMES = Object.keys(PARTS) as PartName[];
/** The hips are the root, and count as their own parent. */
export const parentOf = (n: PartName): PartName => PARTS[n].parent ?? n;
export const BODY_MASS = PART_NAMES.reduce((sum, n) => sum + PARTS[n].mass, 0);
/** Middle of the hand, from the elbow. */
export const HAND = new THREE.Vector3(0, -0.29, 0);

/** Arms hang with the elbow's outside to the back, so their frame is turned half way round. */
const ARM_REST = new THREE.Quaternion(0, 1, 0, 0);

/** A body as it was at the start of a step, plus everything pushing on it during that step. */
export class Part {
  readonly p = new THREE.Vector3();
  readonly q = new THREE.Quaternion();
  readonly v = new THREE.Vector3();
  readonly w = new THREE.Vector3();
  /** Centre of mass. */
  readonly com = new THREE.Vector3();
  readonly push = new THREE.Vector3();
  readonly turn = new THREE.Vector3();
  /** Average resistance to turning. */
  inertia = 0.1;

  constructor(
    readonly body: RAPIER.RigidBody,
    readonly mass: number,
  ) {
    this.read();
  }

  read(): void {
    this.p.copy(this.body.translation());
    this.q.copy(this.body.rotation() as THREE.Quaternion);
    this.v.copy(this.body.linvel());
    this.w.copy(this.body.angvel());
    this.com.copy(this.body.worldCom());
  }

  /** World position of a point given in the bone's own space. */
  at(local: V3, out = new THREE.Vector3()): V3 {
    return out.copy(local).applyQuaternion(this.q).add(this.p);
  }

  velocityAt(point: V3): V3 {
    return point.clone().sub(this.com).multiplyScalar(-1).cross(this.w).add(this.v);
  }

  /** Impulse in newton seconds at a world position. */
  shove(impulse: V3, point: V3 = this.com): void {
    this.push.add(impulse);
    this.turn.add(point.clone().sub(this.com).cross(impulse));
  }

  flush(): void {
    if (this.push.lengthSq() > 0) this.body.applyImpulse(this.push, true);
    if (this.turn.lengthSq() > 0) this.body.applyTorqueImpulse(this.turn, true);
    this.push.set(0, 0, 0);
    this.turn.set(0, 0, 0);
  }
}

export type WorldPose = Record<PartName, Joint>;

/** A turn as axis times angle, the short way round. */
export function turnVector(q: THREE.Quaternion, out = new THREE.Vector3()): V3 {
  const sign = q.w < 0 ? -1 : 1;
  const s = Math.hypot(q.x, q.y, q.z);
  if (s < 1e-7) return out.set(0, 0, 0);
  const angle = 2 * Math.atan2(s, q.w * sign);
  return out.set(q.x, q.y, q.z).multiplyScalar((sign * angle) / s);
}

export function vectorTurn(v: V3, out = new THREE.Quaternion()): THREE.Quaternion {
  const a = v.length();
  return a < 1e-7 ? out.identity() : out.setFromAxisAngle(v.clone().divideScalar(a), a);
}

const NO_TURN = new THREE.Quaternion();
const ZERO = { x: 0, y: 0, z: 0 };

/** One joint and what its muscles are doing this step. */
interface Muscle {
  name: PartName;
  joint: RAPIER.ImpulseJoint;
  /** How hard it is to swing everything that hangs from the joint. */
  resistance: number;
  goal: THREE.Quaternion;
  strength: number;
  quickness: number;
}

/**
 * Jointed rigid bodies in the shape of a soldier. Muscles are motors in the joints. Whatever turns a part
 * turns its parent the other way, so they can move the limbs but never hold the body up in the air.
 */
export class Skeleton {
  readonly parts = {} as Record<PartName, Part>;
  gun: Part | null = null;
  private gunJoint: RAPIER.SphericalImpulseJoint | null = null;
  private readonly joints: Muscle[] = [];
  private readonly torn = new Set<PartName>();

  constructor(
    private readonly physics: Physics,
    pose: WorldPose,
    velocity: (n: PartName) => { v: V3; w: V3 },
    pack: boolean,
  ) {
    const { engine, world } = physics;
    const { RigidBodyDesc, ColliderDesc, JointData } = engine!;
    const groups = group(LIMB, GROUND | CHUNK | LOG | LIMB);
    for (const n of PART_NAMES) {
      const spec = PARTS[n];
      const { p, q } = pose[n];
      const { v, w } = velocity(n);
      const body = world!.createRigidBody(
        RigidBodyDesc.dynamic()
          .setTranslation(p.x, p.y, p.z)
          .setRotation(q)
          .setAngvel(w)
          .setLinearDamping(0.05)
          .setAngularDamping(0.4)
          .setAdditionalSolverIterations(4)
          .setSoftCcdPrediction(0.2),
      );
      const [a, b] = [new THREE.Vector3(...spec.a), new THREE.Vector3(...spec.b)];
      const middle = a.clone().add(b).multiplyScalar(0.5);
      const shape = spec.box
        ? ColliderDesc.cuboid(...spec.box)
        : ColliderDesc.capsule(a.distanceTo(b) / 2, spec.r).setRotation(
            new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize()),
          );
      world!.createCollider(
        shape
          .setTranslation(middle.x, middle.y, middle.z)
          .setMass(spec.mass)
          .setFriction(spec.box ? 1.1 : 0.75)
          .setRestitution(0)
          .setCollisionGroups(groups),
        body,
      );
      if (n === "chest" && pack) {
        const box = ColliderDesc.cuboid(0.13, 0.15, 0.05).setTranslation(0, 0.14, 0.2).setMass(0.5).setFriction(0.8);
        world!.createCollider(box.setCollisionGroups(groups), body);
      }
      body.recomputeMassPropertiesFromColliders();
      // The given speed is that of the joint, and the engine wants that of the centre of mass.
      const com = new THREE.Vector3().copy(body.worldCom()).sub(p);
      body.setLinvel(w.clone().cross(com).add(v), true);
      const part = new Part(body, body.mass());
      const i = body.principalInertia();
      part.inertia = (i.x + i.y + i.z) / 3;
      this.parts[n] = part;
      if (!spec.parent) continue;
      const anchor = boneOffset(n);
      const desc = spec.hinge ? JointData.revolute(anchor, ZERO, { x: 1, y: 0, z: 0 }) : JointData.spherical(anchor, ZERO);
      const made = world!.createImpulseJoint(desc, this.parts[spec.parent].body, body, true);
      const joint = spec.hinge ? made : this.ballJoint(made);
      joint.setContactsEnabled(false);
      if (spec.hinge) {
        const hinge = joint as RAPIER.RevoluteImpulseJoint;
        hinge.setLimits(...(spec.bend as [number, number]));
        hinge.configureMotorModel(engine!.MotorModel.ForceBased);
      }
      this.joints.push({ name: n, joint, resistance: 0, goal: new THREE.Quaternion(), strength: 0, quickness: 0 });
    }
    for (const j of this.joints) j.resistance = this.resistance(j.name);
  }

  /** This version of the engine hands ball joints back as a class without motors, though they have them. */
  private ballJoint({ handle }: RAPIER.ImpulseJoint): RAPIER.SphericalImpulseJoint {
    const { engine, world } = this.physics;
    const joint = new engine!.SphericalImpulseJoint(world!.impulseJoints.raw, world!.bodies, handle);
    for (const axis of this.axes) joint.configureMotorModel(axis, engine!.MotorModel.ForceBased);
    return joint;
  }

  private get axes(): RAPIER.JointAxis[] {
    const { AngX, AngY, AngZ } = this.physics.engine!.JointAxis;
    return [AngX, AngY, AngZ];
  }

  /** Seen from the joint, whichever side is lighter decides. */
  private resistance(n: PartName): number {
    const hangs = (m: PartName | null): boolean => m !== null && (m === n || (!this.torn.has(m) && hangs(PARTS[m].parent)));
    const rootOf = (m: PartName): PartName => (this.torn.has(m) || PARTS[m].parent === null ? m : rootOf(PARTS[m].parent));
    const root = this.parts[n].p;
    let [near, far] = [0, 0];
    for (const m of PART_NAMES) {
      if (rootOf(m) !== rootOf(n)) continue;
      const { com, mass, inertia } = this.parts[m];
      const i = inertia + mass * com.distanceToSquared(root);
      if (hangs(m)) near += i;
      else far += i;
    }
    return 1 / (1 / near + 1 / far);
  }

  /** Put the weapon in a hand. Its origin is the grip, and `muzzle` is where the barrel ends along Z. */
  hold(at: Joint, hand: "R" | "L", muzzle: number): void {
    const { engine, world } = this.physics;
    const { RigidBodyDesc, ColliderDesc, JointData } = engine!;
    const body = world!.createRigidBody(
      RigidBodyDesc.dynamic().setTranslation(at.p.x, at.p.y, at.p.z).setRotation(at.q).setAngularDamping(1).setSoftCcdPrediction(0.2),
    );
    const fore = this.parts[`fore${hand}`];
    body.setLinvel(fore.velocityAt(at.p), true);
    const stock = muzzle < -0.3 ? 0.3 : 0.04;
    const mass = muzzle < -0.3 ? 3.5 : 0.9;
    world!.createCollider(
      ColliderDesc.cuboid(0.025, 0.045, (stock - muzzle) / 2)
        .setTranslation(0, 0.05, (stock + muzzle) / 2)
        .setMass(mass)
        .setFriction(0.7)
        .setCollisionGroups(group(LIMB, GROUND | CHUNK | LOG)),
      body,
    );
    body.recomputeMassPropertiesFromColliders();
    this.gun = new Part(body, mass);
    this.gun.inertia = mass * 0.05;
    const inHand = at.p.clone().sub(fore.p).applyQuaternion(fore.q.clone().invert());
    // The hand may still be on its way to the grip, as when swapping guns.
    if (inHand.distanceTo(HAND) > 0.12) inHand.copy(HAND);
    this.gunJoint = this.ballJoint(world!.createImpulseJoint(JointData.spherical(inHand, ZERO), fore.body, body, true));
    this.gunJoint.setContactsEnabled(false);
    // A loose wrist: the barrel tends to carry on the line of the forearm.
    this.gunJoint.setFrameX1(new THREE.Quaternion(-Math.SQRT1_2, 0, 0, Math.SQRT1_2).multiply(new THREE.Quaternion(0, 0, 1, 0)));
    for (const axis of this.axes) {
      this.gunJoint.setMotorMaxForce(axis, 14);
      this.gunJoint.configureMotorPosition(axis, 0, mass * 5, mass * 0.6);
    }
  }

  get holding(): boolean {
    return this.gunJoint !== null;
  }

  letGo(): void {
    if (this.gunJoint) this.physics.world!.removeImpulseJoint(this.gunJoint, true);
    this.gunJoint = null;
  }

  /** Take a joint apart. What hung from it falls by itself from then on. */
  sever(n: PartName): void {
    const at = this.joints.findIndex((j) => j.name === n);
    if (at < 0) return;
    this.physics.world!.removeImpulseJoint(this.joints[at].joint, true);
    this.joints.splice(at, 1);
    this.torn.add(n);
    for (const j of this.joints) j.resistance = this.resistance(j.name);
  }

  dispose(): void {
    const { world } = this.physics;
    if (!world) return;
    for (const n of PART_NAMES) world.removeRigidBody(this.parts[n].body);
    if (this.gun) world.removeRigidBody(this.gun.body);
  }

  get all(): Part[] {
    const list = PART_NAMES.map((n) => this.parts[n]);
    return this.gun ? [...list, this.gun] : list;
  }

  read(): void {
    for (const part of this.all) part.read();
  }

  /** Hand this step's muscles and pushes to the engine. `drag` is how much limp joints resist moving. */
  flush(drag: number): void {
    for (const j of this.joints) this.drive(j, drag);
    for (const part of this.all) part.flush();
  }

  hand(s: "R" | "L"): V3 {
    return this.parts[`fore${s}`].at(HAND);
  }

  /** Speed of the whole body. */
  drift(out = new THREE.Vector3()): V3 {
    out.set(0, 0, 0);
    for (const n of PART_NAMES) out.addScaledVector(this.parts[n].v, this.parts[n].mass / BODY_MASS);
    return out;
  }

  /** Change everyone's speed alike, which moves the body without bending it. */
  carry(dv: V3): void {
    for (const part of this.all) part.push.addScaledVector(dv, part.mass);
  }

  /** Turn from the parent to where the muscle wants the part to be, relative to the parent. */
  relative(n: PartName, target: THREE.Quaternion): THREE.Quaternion {
    return this.parts[PARTS[n].parent!].q.clone().invert().multiply(target);
  }

  /**
   * Turn a part toward `rel`, given relative to its parent. `strength` from 0 to 1 scales both how fast it
   * reacts and how much torque it may use. The last call before `flush` counts. Torn joints have no muscles.
   */
  muscle(n: PartName, rel: THREE.Quaternion, strength: number, quickness = 15): void {
    const j = this.joints.find((x) => x.name === n);
    if (!j) return;
    j.goal.copy(rel);
    j.strength = strength;
    j.quickness = quickness;
  }

  relax(): void {
    for (const j of this.joints) j.strength = 0;
  }

  private drive(j: Muscle, drag: number): void {
    const spec = PARTS[j.name];
    const now = this.relative(j.name, this.parts[j.name].q);
    const past = spec.hinge ? null : this.withinReach(j.name, now);
    if (past) {
      // Past the end of its range, the joint itself pushes back, however weak the muscles are.
      this.motor(j, past, 14, drag, 260);
    } else {
      const goal = spec.hinge ? j.goal : (this.withinReach(j.name, j.goal) ?? j.goal);
      this.motor(j, goal, j.quickness * Math.sqrt(j.strength), drag, spec.power * j.strength + 6);
    }
  }

  private motor({ name, joint, resistance }: Muscle, goal: THREE.Quaternion, speed: number, drag: number, most: number): void {
    const stiffness = resistance * speed * speed;
    const damping = resistance * (1.8 * speed + drag);
    if (PARTS[name].hinge) {
      const hinge = joint as RAPIER.RevoluteImpulseJoint;
      hinge.setMotorMaxForce(most);
      hinge.configureMotorPosition(clamp(turnVector(goal).x, ...PARTS[name].bend), stiffness, damping);
      return;
    }
    // Aim the parent's side of the joint at the goal. The motors then only have to line the two sides up.
    joint.setFrameX1(goal);
    for (const axis of this.axes) {
      (joint as RAPIER.SphericalImpulseJoint).setMotorMaxForce(axis, most);
      (joint as RAPIER.SphericalImpulseJoint).configureMotorPosition(axis, 0, stiffness, damping);
    }
  }

  /** The nearest turn the joint can really make, or null when `rel` is fine already. */
  private withinReach(n: PartName, rel: THREE.Quaternion): THREE.Quaternion | null {
    const spec = PARTS[n];
    const rest = n === "armR" || n === "armL" ? ARM_REST : NO_TURN;
    const q = rel.clone().multiply(rest.clone().invert());
    const spin = new THREE.Quaternion(0, q.y, 0, q.w);
    if (spin.lengthSq() < 1e-6) return null;
    spin.normalize();
    const swing = turnVector(q.multiply(spin.clone().invert()));
    let twist = 2 * Math.atan2(spin.y, spin.w);
    if (twist > Math.PI) twist -= Math.PI * 2;
    if (twist < -Math.PI) twist += Math.PI * 2;
    const x = clamp(swing.x, ...spec.bend);
    const z = clamp(swing.z, ...spec.side);
    const y = clamp(twist, -spec.twist, spec.twist);
    if (Math.abs(x - swing.x) + Math.abs(z - swing.z) + Math.abs(y - twist) < 0.02) return null;
    return vectorTurn(new THREE.Vector3(x, 0, z)).multiply(spin.setFromAxisAngle(new THREE.Vector3(0, 1, 0), y)).multiply(rest);
  }

  /** How fast the place that `pin` pulls toward is itself moving. */
  readonly pace = new THREE.Vector3();

  /** Pull a part toward a place and heading in the world, with at most `most` metres per second squared. */
  pin(n: PartName | "gun", to: Joint, speed: number, most: number, turn = 1): void {
    const part = n === "gun" ? this.gun! : this.parts[n];
    const k = speed * speed;
    const d = 2 * speed;
    const soft = STEP / (1 + d * STEP + k * STEP * STEP);
    const origin = part.velocityAt(part.p).sub(this.pace);
    const dv = to.p.clone().sub(part.p).multiplyScalar(k).addScaledVector(origin, -(d + k * STEP)).multiplyScalar(soft);
    dv.clampLength(0, most * STEP);
    part.push.addScaledVector(dv, part.mass);
    if (turn <= 0) return;
    const off = turnVector(to.q.clone().multiply(part.q.clone().invert()));
    const dw = off.multiplyScalar(k).addScaledVector(part.w, -(d + k * STEP)).multiplyScalar(soft * turn);
    dw.clampLength(0, most * 6 * STEP);
    part.turn.addScaledVector(dw, part.inertia);
  }
}
