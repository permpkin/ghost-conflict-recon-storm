import * as THREE from "three";
import { Dive, DIVE_TIME, type DiveKind, type DivePose, divePose, VAULT_CLIMB } from "../shared/dive";
import { HOLD } from "../shared/hold";
import { type GameMap, standingHeight } from "../shared/map";
import type { Limb } from "../shared/ballistics";
import { RISE_TIME } from "../shared/impact";
import { aimDirection, angleDelta, damp } from "../shared/math";
import type { KitKind } from "../shared/kits";
import type { RosterEntry } from "../shared/protocol";
import { gunIn, type ModelId, type Outfit, type Slot } from "../shared/loadout";
import { isSilenced } from "../shared/silencer";
import { Button, has, Life, type LifeId, sideOf, slotOf, Stance, type StanceId } from "../shared/soldier";
import { Dangle } from "./dangle";
import type { Gesture } from "./errands";
import { pointBone, solveLimb } from "./limb";
import { carriedGrenades } from "./grenades";
import type { Physics } from "./physics";
import type { PartName } from "./skeleton";
import { type Mood, Ragdoll, type Wound } from "./ragdoll";
import { Frame, motions } from "./motion";
import type { GaitName } from "./motion-list";
import { ARM, type Back, boneOffset, type BoneName, createPose, createRig, createWeapon, fitSilencer, type GunModel, HAND_IN_HAND, HAND_ON_GUN, type Joint, kitOf, LEG, parentBone, type Pose, type Rig, type Skin } from "./rig";
import { StepEase } from "./step-ease";
import type { Tear, Toll } from "./wounds";
import { STEERING_WHEEL } from "./vehicle-models";

export interface SoldierState {
  /** An enemy the server says we can't see. The rest is blank then. */
  hidden: boolean;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  stance: StanceId;
  life: LifeId;
  buttons: number;
  reloading: boolean;
  lean: number;
  twist: number;
  tilt: number;
  /** Head height in cover, compared with a normal crouch. */
  rise: number;
  stagger: number;
  knock: number;
  /** Yaw toward the head after a fall, or the way a dive is going. */
  fall: number;
  /** Health left, from 0 to 1. */
  hp: number;
  dive: DiveKind;
  diveTime: number;
  coverX: number;
  coverZ: number;
  /** One more than the id of who they hold, or the same below zero for who holds them. */
  grip: number;
  /** Limbs that are of no use for now, as `injuries()` gives them. */
  injured: number;
  /** Grenades hanging from the belt. */
  grenades: number;
  /** What an enemy does with the hand that isn't on the trigger, and the place it is about. */
  gesture?: { kind: Gesture; x: number; z: number };
  /** An enemy at ease, whose gun hangs low. */
  relaxed?: boolean;
  /** Set in a vehicle seat. Position is then the floor under the seat. */
  /** World positions of the right and left hand on a gun this soldier is manning. */
  hands?: [THREE.Vector3, THREE.Vector3];
  ride?: { q: THREE.Quaternion; yaw: number; driving: boolean; shut: boolean };
}

/** Body shape targets. Every value is eased, so any stance blends into any other. */
interface Shape {
  hipY: number;
  hipZ: number;
  /** Whole-body tilt: 0 upright, positive face down, negative on the back. */
  lie: number;
  lean: number;
  footY: number;
  footZR: number;
  footZL: number;
  spread: number;
}

const SHAPES: Record<"stand" | "run" | "sprint" | "crouch" | "sneak" | "prone" | "fallen" | "sit" | "held", Shape> = {
  stand: { hipY: 0.965, hipZ: 0.02, lie: 0, lean: 0.1, footY: 0, footZR: 0.1, footZL: -0.12, spread: 0.13 },
  run: { hipY: 0.92, hipZ: 0.02, lie: 0, lean: 0.2, footY: 0, footZR: 0, footZL: 0, spread: 0.1 },
  sprint: { hipY: 0.88, hipZ: 0.05, lie: 0, lean: 0.42, footY: 0, footZR: 0, footZL: 0, spread: 0.08 },
  crouch: { hipY: 0.48, hipZ: 0.06, lie: 0, lean: 0.22, footY: 0, footZR: 0.3, footZL: -0.27, spread: 0.15 },
  sneak: { hipY: 0.62, hipZ: 0.08, lie: 0, lean: 0.42, footY: 0, footZR: 0.05, footZL: -0.05, spread: 0.13 },
  prone: { hipY: 0.17, hipZ: 0.26, lie: 1.42, lean: -0.28, footY: 0.02, footZR: 1.08, footZL: 1.12, spread: 0.2 },
  sit: { hipY: 0.45, hipZ: 0.02, lie: 0, lean: 0.02, footY: 0, footZR: -0.44, footZL: -0.4, spread: 0.13 },
  held: { hipY: 0.9, hipZ: 0.02, lie: 0, lean: -0.22, footY: 0, footZR: -0.12, footZL: 0.06, spread: 0.15 },
  fallen: { hipY: 0.15, hipZ: 0.04, lie: -1.5, lean: 0, footY: 0.02, footZR: -0.78, footZL: -0.68, spread: 0.18 },
};

/** How far each model's pack sticks out behind the chest. */
const PACK: Record<ModelId, number> = { rifleman: 0.29, support: 0.38, scout: 0.27, medic: 0.36, recon: 0.25, breacher: 0.26 };

/** How far a leg stretches before the hips sink or the heel lifts. A little short of straight, where knees would snap. */
const REACH = (LEG.upper + LEG.lower) * 0.985;
/** From the ankle to the ball of the foot, which stays down when the heel lifts. */
const BALL = new THREE.Vector3(0, -LEG.ankle, -0.13);

/** Closest the support hand comes to the trigger, along the barrel. */
const NEAREST_GRIP = -0.14;

/** Draws nothing, but still casts a shadow. */
const UNSEEN = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });

const X = new THREE.Vector3(1, 0, 0);
/** Joints to aim at when a shot passed just beside the drawn body. */
const WOUNDABLE = ["head", "chest", "belly", "hips", "armR", "armL", "foreR", "foreL", "shinR", "shinL", "footR", "footL"] as const;
const Y = new THREE.Vector3(0, 1, 0);
/** Barrel up and a little to the left, with the side of the gun against the back. */
const SLUNG = new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.PI / 2, 0, 0.38, "ZXY")).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -Math.PI / 2));

interface Foot {
  /** World position the foot is holding while the soldier stands still. */
  planted: THREE.Vector3;
  from: THREE.Vector3;
  swing: number;
  now: THREE.Vector3;
}

export class SoldierView {
  readonly group = new THREE.Group();
  private readonly rig: Rig;
  private readonly hostile: boolean;
  private readonly pose: Pose = createPose();
  /** Main weapon and pistol. */
  private readonly guns: readonly [GunModel, GunModel];
  /** The gun shown in the hands, the one it should be, and how far the swap has got, up to 1. */
  private held: Slot = 0;
  private wanted: Slot = 0;
  private swap = 1;
  /** How the back lies that the main weapon and kits hang on, clear of any pack. */
  private readonly back: Back;
  private readonly shape: Shape = { ...SHAPES.stand };
  private readonly velocity = new THREE.Vector3();
  private readonly last = new THREE.Vector3();
  private readonly feet: Record<"R" | "L", Foot>;
  private readonly steps = new StepEase();
  private started = false;
  private dead = false;
  private ride: SoldierState["ride"];
  private hands: SoldierState["hands"];
  private belt: { count: number; model: THREE.Mesh } | null = null;
  /** What everything drawn of this soldier was made of, while only their shadow shows. */
  private readonly made = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
  private pack: { kit: KitKind; model: THREE.Object3D } | null = null;
  /** Turn away from the seat while shooting. */
  private seatTurn = 0;
  private phase = 0;
  /** How far the arm that supports the gun hangs down useless, and how much each leg is spared, from 0 to 1. */
  private slack = 0;
  private injured = 0;
  private readonly limp = { R: 0, L: 0 };
  private readonly dangling = {
    armR: new Dangle(ARM.upper, ARM.lower, -1),
    armL: new Dangle(ARM.upper, ARM.lower, -1),
    legR: new Dangle(LEG.upper, LEG.lower, 1),
    legL: new Dangle(LEG.upper, LEG.lower, 1),
  };
  private side = 1;
  private raised = 0;
  private raisedFor = 0;
  private sprinting = 0;
  /** Turn of the body away from the aim, to put a shoulder against cover. */
  private tucked = 0;
  private reload = 0;
  /** Arm drawn back for a throw, and time since letting go. */
  private windup = 0;
  private tossedFor = Infinity;
  /** Share of the pose that an arm round a neck, or being the one held, decides. */
  private holding = 0;
  private captive = 0;
  /** What the free hand is doing, and how far it has got there. */
  private gesture: NonNullable<SoldierState["gesture"]> = { kind: "point", x: 0, z: 0 };
  private gestured = 0;
  private relaxed = 0;
  private recoil = 0;
  /** The dive being drawn, and how much of the pose it decides. */
  private dive: DivePose & { kind: DiveKind; share: number; progress: number } = { ...divePose(Dive.Roll, 0), kind: Dive.None, share: 0, progress: 0 };
  private readonly ragdoll: Ragdoll;
  /** What was torn off so far, what is about to be, and what has just been. */
  private lost: Toll = { off: [], gone: [] };
  private toll: (Toll & { left: number }) | null = null;
  private torn: Toll | null = null;
  private breath = Math.random() * 10;
  /** How much recorded motion decides, and how much each way of moving counts within it. */
  private acted = 0;
  private readonly gaits: Record<GaitName, number> = { stand: 0, enemy: 0, crouch: 0, prone: 0 };
  /** The recorded moment: standing still, on the move, and the two combined. */
  private readonly idle = new Frame();
  private readonly walk = new Frame();
  private readonly act = new Frame();
  private moving = 0;
  /** How much of the recorded torso the legs have lately left room for. */
  private stoop = 1;
  /** How far the hips are down for the ground under the feet, and for the length of the legs. */
  private low = 0;
  private sunk = 0;
  private reloadedFor = 0;
  private fitted: Outfit["silencer"];

  constructor(
    readonly info: RosterEntry,
    private readonly map: GameMap,
    physics: Physics,
    versus: boolean,
  ) {
    const { primary, secondary, model } = info.outfit;
    this.fitted = info.outfit.silencer;
    const hostile = (this.hostile = info.team === 1 && !versus);
    this.rig = createRig(kitOf(info, map.biome, versus));
    const silenced = isSilenced(info.outfit);
    this.guns = [createWeapon(primary, hostile, silenced), createWeapon(secondary, hostile, silenced)];
    this.back = this.rig.back ?? { z: hostile ? (info.radio ? 0.36 : 0.19) : PACK[model], tilt: 0 };
    this.ragdoll = new Ragdoll(map, physics, hostile ? (info.radio ?? false) : PACK[model] > 0.25);
    this.group.add(this.rig.mesh, ...this.guns.map((g) => g.model));
    const foot = (): Foot => ({
      planted: new THREE.Vector3(),
      from: new THREE.Vector3(),
      swing: 1,
      now: new THREE.Vector3(),
    });
    this.feet = { R: foot(), L: foot() };
  }

  /** Screw silencers on or off, if that is all that changed. Returns whether it was. */
  refit(next: RosterEntry): boolean {
    const same = (Object.keys(next.outfit) as (keyof Outfit)[]).every((k) => k === "silencer" || next.outfit[k] === this.info.outfit[k]);
    if (!same || next.outfit.silencer === this.fitted) return false;
    this.fitted = next.outfit.silencer;
    for (const gun of this.guns) fitSilencer(gun, isSilenced(next.outfit));
    return true;
  }

  private get gun(): GunModel {
    return this.guns[this.held];
  }

  private get weapon(): THREE.Group {
    return this.gun.model;
  }

  /** Free what isn't shared with other soldiers. */
  dispose(): void {
    this.ragdoll.reset();
    this.rig.mend();
    this.rig.mesh.traverse((o) => o instanceof THREE.SkinnedMesh && o.skeleton.dispose());
    for (const { model } of this.guns) model.traverse((o) => o instanceof THREE.Mesh && (o.geometry as THREE.BufferGeometry).dispose());
  }

  fired(): void {
    this.recoil = Math.min(1.4, this.recoil + 0.7);
    // The shot shakes an arm that hangs loose.
    const jolt = new THREE.Vector3((Math.random() - 0.5) * 0.8, 0.2, 0.9).transformDirection(this.group.matrixWorld).multiplyScalar(0.9);
    for (const k of ["armR", "armL"] as const) this.dangling[k].jolt(jolt);
    this.raisedFor = 1.3;
  }

  /** Show a kit from a supply crate on the back, or nothing. */
  carry(kit: KitKind | null, model: (kit: KitKind) => THREE.Object3D): void {
    if (kit === (this.pack?.kit ?? null)) return;
    if (this.pack) this.group.remove(this.pack.model);
    this.pack = kit && { kit, model: model(kit) };
    if (this.pack) this.group.add(this.pack.model);
  }

  /** Leave only the shadow, for a player who looks out of this soldier's eyes, or draw everything again. */
  showShadowOnly(on: boolean): void {
    if (!on) {
      for (const [mesh, material] of this.made) mesh.material = material;
      this.made.clear();
      return;
    }
    // Every time, because kits, grenades and wounds come and go.
    this.group.traverse((o) => {
      if (!(o instanceof THREE.Mesh) || o.material === UNSEEN) return;
      this.made.set(o, o.material);
      o.material = UNSEEN;
    });
  }

  private hangGrenades(count: number): void {
    if (count === (this.belt?.count ?? 0)) return;
    if (this.belt) this.group.remove(this.belt.model);
    this.belt = count > 0 ? { count, model: carriedGrenades(count).clone() } : null;
    if (this.belt) this.group.add(this.belt.model);
  }

  tossed(): void {
    this.tossedFor = 0;
  }

  struck(wound: Wound): void {
    this.ragdoll.hit(wound);
  }

  /** An explosion throws bodies about. */
  blast(at: THREE.Vector3, radius: number): void {
    this.ragdoll.blast(at, radius);
  }

  partAt(zone: Wound["zone"] | Limb, at: THREE.Vector3): PartName {
    return this.ragdoll.partAt(zone, at);
  }

  /** Where a shot at `at` goes through the drawn skin, and the bone under that. Everything in the world. */
  skinAt(at: THREE.Vector3, dir: THREE.Vector3): Skin | null {
    this.group.updateMatrixWorld();
    const from = at.clone().addScaledVector(dir, -0.4);
    const direct = this.rig.skinAlong(from, dir);
    if (direct) return direct;
    // The areas that count as a hit are a little wider than the body, so aim at the closest part of it.
    const near = new THREE.Vector3();
    let best = Infinity;
    for (const n of WOUNDABLE) {
      const p = this.group.localToWorld(this.pose[n].p.clone());
      const d = p.distanceTo(at);
      if (d >= best) continue;
      best = d;
      near.copy(p);
    }
    return this.rig.skinAlong(from, near.sub(from).normalize());
  }

  /** Whether the piece of the body on this bone is still there. */
  has(bone: THREE.Object3D): boolean {
    return !this.rig.isGone(bone);
  }

  /** Tear the body apart, as soon as the soldier is seen to die. */
  maim({ off, gone }: Toll): void {
    const all = [...this.lost.off, ...this.lost.gone];
    const fresh = (list: Tear[]) => list.filter((n) => !all.includes(n));
    const toll = { off: fresh(off), gone: fresh(gone) };
    // News of a death comes before the picture of it, which is drawn a little in the past.
    if (toll.off.length + toll.gone.length > 0) this.toll = { ...toll, left: 1.5 };
  }

  /** What came off since the last time this was asked. */
  takeTorn(): Toll | null {
    const { torn } = this;
    this.torn = null;
    return torn;
  }

  /** Middle of the body of someone dead and in view, or null. */
  get corpse(): THREE.Vector3 | null {
    return this.dead && this.group.visible ? this.group.localToWorld(this.pose.belly.p.clone()) : null;
  }

  /** Where the dead have come to rest, or null. */
  get restingPlace(): THREE.Vector3 | null {
    return this.group.visible ? this.ragdoll.rest : null;
  }

  /** Where an injured limb drips from, in the world. */
  get bleeding(): THREE.Vector3[] {
    if (!this.group.visible || this.ride || this.dead) return [];
    const from: BoneName[] = [];
    if (this.injured & 1) from.push(this.side > 0 ? "handL" : "handR");
    if (this.injured & 2) from.push("shinR");
    if (this.injured & 4) from.push("shinL");
    return from.map((n) => this.group.localToWorld(this.pose[n].p.clone()));
  }

  /** How the body moves over the ground, in metres per second. */
  get drift(): THREE.Vector3 {
    return this.velocity.clone();
  }

  /** A torn joint on the body's side, and the way it points. In the world. */
  stump(joint: Tear): { at: THREE.Vector3; out: THREE.Vector3 } {
    const from = this.pose[parentBone(joint)!];
    const at = boneOffset(joint).applyQuaternion(from.q).add(from.p);
    const out = at.clone().sub(joint === "belly" || /arm|leg/.test(joint) ? this.pose.hips.p.clone().lerp(from.p, 0.8) : from.p);
    return { at: this.group.localToWorld(at), out: out.normalize().transformDirection(this.group.matrixWorld) };
  }

  private stepTearing(dt: number): void {
    const { toll } = this;
    if (!toll) return;
    toll.left -= dt;
    if (toll.left < 0) this.toll = null;
    // Too far off or too many bodies about for the physics: nothing would fall, so nothing comes off.
    if (!this.dead || !this.ragdoll.isPhysical) return;
    this.toll = null;
    this.torn = toll;
    this.lost = { off: [...this.lost.off, ...toll.off], gone: [...this.lost.gone, ...toll.gone] };
    this.ragdoll.sever([...toll.off, ...toll.gone]);
    this.rig.tear(this.lost.off, this.lost.gone);
  }

  private mend(): void {
    this.toll = this.torn = null;
    if (this.lost.off.length + this.lost.gone.length === 0) return;
    this.lost = { off: [], gone: [] };
    this.ragdoll.mend();
    this.rig.mend();
  }

  /** Where a bone is drawn, in the soldier's own space. */
  bone(name: BoneName): THREE.Vector3 {
    return this.pose[name].p.clone();
  }

  muzzleWorld(out = new THREE.Vector3()): THREE.Vector3 {
    out.set(0, this.gun.rise, this.gun.muzzle).applyQuaternion(this.weapon.quaternion).add(this.weapon.position);
    return this.group.localToWorld(out);
  }

  update(dt: number, state: SoldierState): void {
    this.group.visible = !state.hidden;
    const back = this.dead && state.life !== Life.Dead;
    this.dead = state.life === Life.Dead;
    if (state.hidden || back) {
      // Appear in the right place, without gliding there. The dead come back at the start between waves.
      this.started = false;
      this.velocity.set(0, 0, 0);
      this.ragdoll.reset();
    }
    if (back) this.mend();
    if (state.hidden) return;
    this.hangGrenades(state.grenades);
    this.ride = state.ride;
    this.hands = state.hands;
    const s = state.ride ? this.sit(dt, state, state.ride) : state;
    this.stepDive(s);
    if (!state.ride) this.track(dt, s);
    this.stepSwap(dt, slotOf(s.buttons));
    this.weapon.visible = !state.ride?.driving;
    const speed = Math.hypot(this.velocity.x, this.velocity.z);
    const up = s.life === Life.Active && s.knock === 0;
    const sprint = up && has(s.buttons, Button.Sprint) && speed > 4.6 && s.stance === Stance.Stand;

    this.raisedFor -= dt;
    const raise = up && !sprint && !s.hands && s.dive === Dive.None && !has(s.buttons, Button.Throw) && (has(s.buttons, Button.Aim) || this.raisedFor > 0 || s.stance === Stance.Prone);
    this.raised = damp(this.raised, raise ? 1 : 0, 11, dt);
    this.sprinting = damp(this.sprinting, sprint ? 1 : 0, 9, dt);
    this.side = damp(this.side, sideOf(s.buttons), 10, dt);
    this.reload = damp(this.reload, s.reloading ? 1 : 0, 9, dt);
    this.recoil = damp(this.recoil, 0, 16, dt);
    this.holding = damp(this.holding, up && s.grip > 0 ? 1 : 0, 10, dt);
    this.injured = s.injured;
    this.slack = damp(this.slack, up && s.injured & 1 ? 1 : 0, 8, dt);
    this.limp.R = damp(this.limp.R, up && s.injured & 2 ? 1 : 0, 8, dt);
    this.limp.L = damp(this.limp.L, up && s.injured & 4 ? 1 : 0, 8, dt);
    this.captive = damp(this.captive, up && s.grip < 0 ? 1 : 0, 10, dt);
    this.windup = damp(this.windup, up && has(s.buttons, Button.Throw) ? 1 : 0, 14, dt);
    this.tossedFor += dt;
    this.relaxed = damp(this.relaxed, s.relaxed && up && !s.ride && !s.hands && s.dive === Dive.None && s.grip === 0 ? 1 : 0, 6, dt);
    const gesture = up && !s.ride && s.dive === Dive.None ? s.gesture : undefined;
    // One ends before the next begins.
    if (gesture && (gesture.kind === this.gesture.kind || this.gestured < 0.05)) this.gesture = gesture;
    this.gestured = damp(this.gestured, gesture === this.gesture ? 1 : 0, 9, dt);
    this.breath += dt;
    this.easeShape(dt, s, speed, sprint);
    this.tucked = damp(this.tucked, this.tuckOf(s), 9, dt);

    this.reloadedFor = s.reloading ? this.reloadedFor + dt : 0;
    this.stepMotion(dt, s, speed);
    this.stepFeet(dt, s, speed);
    this.poseTorso(dt, s);
    this.actTorso(dt, s);
    this.sinkToFeet(dt);
    this.poseDive();
    this.poseLegs(dt, s);
    this.poseWeapon(s);
    this.poseArms(dt, s);
    if (s.ride) {
      this.ragdoll.sit(dt, this.pose, this.weapon, this.group);
      return;
    }
    const condition = {
      mood: moodOf(s),
      rise: 1 - s.knock / RISE_TIME,
      health: s.hp,
      fall: s.fall,
      hand: this.side > 0 ? "R" : "L",
    } as const;
    this.ragdoll.update(dt, condition, this.pose, this.weapon, this.gun.muzzle, this.group);
    this.stepTearing(dt);
  }

  /** Heading of the weapon in the world. */
  gunTurn(): THREE.Quaternion {
    return this.group.quaternion.clone().multiply(this.weapon.quaternion);
  }

  /** Draw the pose, after the physics has had its say. */
  settle(): void {
    if (!this.group.visible) return;
    this.ragdoll.apply(this.pose, this.weapon, this.group);
    this.stow(this.held === 0 ? 1 : 0);
    if (this.hands) this.stow(this.held);
    // Hanging on the back it would stick through whoever holds them.
    if (this.captive > 0.5) for (const { model } of this.guns) model.visible = false;
    if (this.belt) {
      const { hips } = this.pose;
      this.belt.model.position.set(0, 0, this.rig.seat).applyQuaternion(hips.q).add(hips.p);
      this.belt.model.quaternion.copy(hips.q);
    }
    if (this.pack) {
      const { chest } = this.pose;
      this.pack.model.position.set(0, 0.02, this.back.z).applyQuaternion(chest.q).add(chest.p);
      this.pack.model.quaternion.copy(chest.q);
    }
    this.rig.apply(this.pose);
  }

  private stepDive(s: SoldierState): void {
    this.dive.kind = s.dive;
    if (s.dive === Dive.None) {
      this.dive.share = 0;
      return;
    }
    const progress = Math.min(1, s.diveTime / DIVE_TIME[s.dive]);
    const { smoothstep } = THREE.MathUtils;
    this.dive.share = smoothstep(progress, 0, 0.12) * (1 - smoothstep(progress, 0.8, 1));
    Object.assign(this.dive, divePose(s.dive, progress), { progress });
  }

  /** Fix the body to its seat and return the aim relative to the vehicle. */
  private sit(dt: number, s: SoldierState, ride: NonNullable<SoldierState["ride"]>): SoldierState {
    const g = this.group;
    const aim = aimDirection(s.yaw, s.pitch);
    const local = new THREE.Vector3(aim.x, aim.y, aim.z).applyQuaternion(ride.q.clone().invert());
    const wanted = this.raised > 0.05 && !ride.driving ? angleDelta(ride.yaw, Math.atan2(-local.x, -local.z)) : 0;
    this.seatTurn += angleDelta(this.seatTurn, wanted) * (1 - Math.exp(-14 * dt));
    g.position.set(s.x, s.y, s.z);
    g.quaternion.copy(ride.q).multiply(new THREE.Quaternion().setFromAxisAngle(Y, ride.yaw + this.seatTurn));
    g.updateMatrixWorld();
    this.started = true;
    this.last.copy(g.position);
    this.velocity.set(0, 0, 0);
    return { ...s, pitch: ride.driving ? 0 : Math.asin(THREE.MathUtils.clamp(local.y, -1, 1)) };
  }

  private track(dt: number, s: SoldierState): void {
    const g = this.group;
    if (!this.started) {
      this.started = true;
      this.last.set(s.x, s.y, s.z);
      this.steps.reset();
      g.position.copy(this.last);
      g.rotation.y = this.headingOf(s);
      g.updateMatrixWorld();
      if (s.life !== Life.Active) Object.assign(this.shape, SHAPES.fallen);
      for (const k of ["R", "L"] as const) {
        this.feet[k].planted.copy(this.home(k)).applyMatrix4(g.matrixWorld);
        this.feet[k].now.copy(this.home(k));
      }
    }
    if (dt > 0) {
      const k = 1 - Math.exp(-14 * dt);
      this.velocity.x += ((s.x - this.last.x) / dt - this.velocity.x) * k;
      this.velocity.z += ((s.z - this.last.z) / dt - this.velocity.z) * k;
    }
    this.last.set(s.x, s.y, s.z);
    g.position.set(s.x, this.steps.update(s, dt), s.z);
    g.rotation.set(0, this.headingOf(s), 0);
    g.updateMatrixWorld();
  }

  /** The body points where a dive is going, whichever way the player looks. */
  private headingOf(s: SoldierState): number {
    return s.yaw + this.tucked + angleDelta(s.yaw + this.tucked, s.fall) * this.dive.share;
  }

  /** In cover with the gun down, stand side on to it, looking toward the end they would come out at. */
  private tuckOf(s: SoldierState): number {
    const held = Math.hypot(s.coverX, s.coverZ);
    if (held < 0.5 || s.dive !== Dive.None || this.raised > 0.5 || s.life !== Life.Active || s.knock > 0) return 0;
    const into = Math.atan2(-s.coverX, -s.coverZ);
    const look = angleDelta(into, s.yaw);
    // Looking away from it, their back is to the cover already.
    if (Math.abs(look) > 1.9) return 0;
    return angleDelta(s.yaw, into - sideOf(s.buttons) * 1.25);
  }

  private easeShape(dt: number, s: SoldierState, speed: number, sprint: boolean): void {
    const moving = speed > 0.4;
    const name =
      s.life !== Life.Active || s.knock > RISE_TIME
        ? "fallen"
        : s.grip < 0
          ? "held"
        : s.ride && this.raised < 0.3
          ? "sit"
        : s.stance === Stance.Prone
          ? "prone"
          : s.stance === Stance.Crouch || s.gesture?.kind === "drag" || s.knock > RISE_TIME * 0.35
            ? moving
              ? "sneak"
              : "crouch"
            : sprint
              ? "sprint"
              : speed > 2.4
                ? "run"
                : "stand";
    const rate = name === "fallen" ? 6.5 : name === "prone" || this.shape.lie > 0.5 ? 6 : 9;
    for (const key of Object.keys(this.shape) as (keyof Shape)[]) {
      this.shape[key] = damp(this.shape[key], SHAPES[name][key], rate, dt);
    }
  }

  // -- Recorded motion -----------------------------------------------------------

  /** Velocity across and along the heading. */
  private localVelocity(s: SoldierState): [number, number] {
    const yaw = this.headingOf(s);
    const { x, z } = this.velocity;
    return [x * Math.cos(yaw) - z * Math.sin(yaw), x * Math.sin(yaw) + z * Math.cos(yaw)];
  }

  /** Mix the recorded motions that fit how the soldier moves. Dives, falls, seats and mounted guns have none. */
  private stepMotion(dt: number, s: SoldierState, speed: number): void {
    if (!motions) return;
    const fits = s.life === Life.Active && s.knock === 0 && !s.ride && !s.hands && s.grip === 0 && s.dive === Dive.None;
    // Dives start from the pose that was last drawn, and seats have a pose of their own.
    this.acted = s.ride ? 0 : damp(this.acted, fits ? 1 : 0, 10, dt);
    const name: GaitName = s.stance === Stance.Prone ? "prone" : s.stance === Stance.Crouch ? "crouch" : this.hostile && this.raised < 0.5 ? "enemy" : "stand";
    const fresh = Object.values(this.gaits).every((g) => g === 0);
    for (const k of Object.keys(this.gaits) as GaitName[]) this.gaits[k] = fresh ? Number(k === name) : damp(this.gaits[k], k === name ? 1 : 0, 9, dt);
    this.moving = THREE.MathUtils.smoothstep(speed, 0.15, 0.9);
    if (this.acted < 0.001) return;

    const [vx, vz] = this.localVelocity(s);
    const right = (this.side + 1) / 2;
    const stride = this.weigh((g) => motions!.stride(g, vx, vz));
    if (stride > 0) this.phase = (this.phase + (speed * dt) / stride) % 1;
    for (const [frame, moving] of [[this.idle, 0], [this.walk, 1]] as const) {
      const mix = new Frame();
      const flip = right < 1 ? new Frame() : null;
      for (const [g, share] of Object.entries(this.gaits) as [GaitName, number][]) {
        if (share < 0.01) continue;
        const on = moving && stride > 0 ? 1 : 0;
        if (right > 0) motions.gait(g, vx, vz, this.phase, this.breath, on, share * right, mix);
        // From the other shoulder, everything is the other way round, and so is the way they walk.
        if (flip) motions.gait(g, -vx, vz, this.phase, this.breath, on, share * (1 - right), flip);
      }
      if (flip) mix.add(flip.mirrored().data, 1);
      frame.data.set(mix.finish().data);
    }
    this.act.clear();
    this.act.add(this.idle.data, 1 - this.moving);
    this.act.add(this.walk.data, this.moving);
    this.act.finish();
  }

  /** Average over the gaits in use. */
  private weigh(of: (g: GaitName) => number): number {
    const list = Object.entries(this.gaits) as [GaitName, number][];
    return list.reduce((sum, [g, w]) => sum + of(g) * w, 0) / list.reduce((sum, [, w]) => sum + w, 0);
  }

  /** Where the head is above the feet when nothing bends the body: the recorded body stands under it. */
  private neutralHead(): number {
    const { hipZ, lie, lean } = this.shape;
    const bones = [["belly", 0], ["chest", 0.5], ["head", 1]] as const;
    return bones.reduce((z, [n, share]) => z + boneOffset(n).applyAxisAngle(X, -lie - lean * share).z, hipZ);
  }

  private recordedAnkle(frame: Frame, k: "R" | "L"): THREE.Vector3 {
    const at = frame.place(`ankle${k}`);
    const middle = frame.place("middle");
    at.z += this.neutralHead() - middle.z;
    at.x -= middle.x;
    return at;
  }

  /** Take over the recorded torso, bent further by aim, lean and cover, with the head where the server has it. */
  private actTorso(dt: number, s: SoldierState): void {
    if (this.acted < 0.001) return;
    const { hips, belly, chest, head } = this.pose;
    const { act } = this;
    // The head is around where the server has it, and moves with the body rather than the body under it.
    head.p.add(act.place("head").sub(act.place("middle")).multiplyScalar(this.acted));
    const heading = s.yaw + this.tucked;
    const bent = THREE.MathUtils.clamp(s.lean, -1, 1);
    const cover = (s.coverX * Math.cos(heading) - s.coverZ * Math.sin(heading)) * (1 - Math.abs(bent));
    const stoop = s.rise < 0 ? -s.rise * 1.1 : 0;
    const more = (share: number) =>
      new THREE.Quaternion().setFromEuler(
        new THREE.Euler(((s.pitch + s.tilt) * 0.55 - stoop) * share, s.twist * share, -(bent * 0.62 + cover * 0.26) * share, "YXZ"),
      );
    const own = [hips, belly, chest].map((j) => j.q.clone());
    const recorded = [act.turn("hips"), more(0.5).multiply(act.turn("belly")), more(1).multiply(act.turn("chest"))];
    const up = [[belly, hips, "belly"], [chest, belly, "chest"], [head, chest, "head"]] as const;
    const bendTo = (share: number) => {
      [hips, belly, chest].forEach((j, i) => j.q.slerpQuaternions(own[i], recorded[i], share));
      hips.p.copy(head.p);
      for (const [, from, n] of up) hips.p.sub(boneOffset(n).applyQuaternion(from.q));
    };
    // The recorded people stoop more than ours, which would lift the hips too high for the feet to stay down.
    let [least, most] = [0, 1];
    bendTo(most);
    if (this.legsReach()) least = most;
    for (let i = 0; i < 5 && least < most; i++) {
      const middle = (least + most) / 2;
      bendTo(middle);
      if (this.legsReach()) least = middle;
      else most = middle;
    }
    // What the legs allow changes with every step. The torso and the gun shouldn't swing along.
    this.stoop = damp(this.stoop, least, 2.5, dt);
    bendTo(this.stoop * this.acted);
    for (const [to, from, n] of up) to.p.copy(boneOffset(n)).applyQuaternion(from.q).add(from.p);
  }

  /** Whether the feet can stay where they are, once the hips have sunk as far as they may. A lifted foot matters less. */
  private legsReach(): boolean {
    const { R, L } = this.feet;
    const low = Math.min(R.now.y, L.now.y);
    return (["R", "L"] as const).every((k) => this.sinkFor(k) - (this.feet[k].now.y - low) * 3 <= this.mostSink());
  }

  private ankleAt(k: "R" | "L"): THREE.Vector3 {
    const at = this.feet[k].now.clone();
    at.y += this.groundUnder(at) + LEG.ankle + this.shape.footY;
    return at;
  }

  /** How far the hips have to come down for a leg to reach its foot without locking the knee. */
  private sinkFor(k: "R" | "L"): number {
    const { hips } = this.pose;
    const root = boneOffset(`leg${k}`).applyQuaternion(hips.q).add(hips.p);
    const ankle = this.ankleAt(k);
    const aside = Math.hypot(root.x - ankle.x, root.z - ankle.z);
    // One that hangs has nowhere to reach.
    return root.y - ankle.y - Math.sqrt(Math.max(0, REACH * REACH - aside * aside)) - this.limp[k];
  }

  /** The head may be this much lower than the server has it, which keeps it well inside its hit area. */
  private mostSink(): number {
    return THREE.MathUtils.clamp(THREE.MathUtils.mapLinear(this.shape.hipY, 0.92, 0.62, 0.06, 0.12), 0.06, 0.12);
  }

  /** Bring the whole body down where the legs would otherwise be too short for the step. */
  private sinkToFeet(dt: number): void {
    const upright = 1 - Math.min(1, Math.abs(this.shape.lie));
    const wanted = this.ride ? 0 : THREE.MathUtils.clamp(Math.max(this.sinkFor("R"), this.sinkFor("L")), 0, this.mostSink()) * upright;
    this.sunk = damp(this.sunk, wanted, 8, dt);
    for (const n of ["hips", "belly", "chest", "head"] as const) this.pose[n].p.y -= this.sunk;
  }

  // -- Legs --------------------------------------------------------------------

  /** Resting ankle position in body space. The rear foot matches the shooting shoulder. */
  private home(k: "R" | "L"): THREE.Vector3 {
    const { spread, footZR, footZL } = this.shape;
    const swap = (this.side + 1) / 2;
    const rear = THREE.MathUtils.lerp(footZL, footZR, k === "R" ? swap : 1 - swap);
    return new THREE.Vector3(k === "R" ? spread : -spread, 0, rear);
  }

  private stepFeet(dt: number, s: SoldierState, speed: number): void {
    if (s.ride) {
      for (const k of ["R", "L"] as const) {
        const foot = this.feet[k];
        foot.now.copy(this.home(k));
        foot.planted.copy(this.group.localToWorld(foot.now.clone()));
        foot.swing = 1;
      }
      return;
    }
    const flat = Math.abs(this.shape.lie) > 0.7;
    const [vx, vz] = this.localVelocity(s);
    const across = speed > 0.05 ? Math.abs(vx) / speed : 0;
    // Legs reach less far to the side, and further back than ahead, because the heel comes up.
    const cycle = flat ? 0.9 : (0.95 + speed * 0.29) * (1 - 0.2 * across);
    const behind = flat ? 0 : 0.09 * (1 - across) * THREE.MathUtils.smoothstep(speed, 0.15, 0.9);
    const duty = THREE.MathUtils.clamp(0.66 - speed * 0.05, 0.36, 0.62);
    // Recorded steps have their own length.
    if (this.acted < 0.001) this.phase = (this.phase + (speed * dt) / cycle) % 1;
    const stride = THREE.MathUtils.smoothstep(speed, 0.15, 0.9);

    for (const k of ["R", "L"] as const) {
      const foot = this.feet[k];
      const home = this.home(k);
      const t = (this.phase + (k === "R" ? 0 : 0.5)) % 1;
      const walk = home.clone();
      if (speed > 0.05) {
        // While a foot is down it moves back at exactly body speed, so it stays put on the ground.
        const half = (cycle * duty) / 2;
        const swing = (t - duty) / (1 - duty);
        const along =
          t < duty ? half - t * cycle : THREE.MathUtils.lerp(-half, half, THREE.MathUtils.smoothstep(swing, 0, 1));
        walk.x += (vx / speed) * along * (flat ? 0.3 : 1);
        walk.z += (vz / speed) * along * (flat ? 0.3 : 1) + behind;
        if (t >= duty && !flat) walk.y += Math.sin(swing * Math.PI) * (0.06 + speed * 0.05);
      }
      if (this.acted >= 0.001) {
        const [rest, step] = [this.recordedAnkle(this.idle, k), this.recordedAnkle(this.walk, k)];
        home.lerp(rest.setY(flat ? rest.y : 0), this.acted);
        walk.lerp(step, this.acted);
      }
      // A bad leg is dragged along.
      if (!flat) walk.y *= 1 - 0.75 * this.limp[k];
      const still = this.holdFoot(dt, foot, home, k === "R" ? this.feet.L : this.feet.R, stride > 0.5 || flat);
      foot.now.lerpVectors(still, walk, flat ? 1 : stride);
    }
  }

  /** Keep a standing foot planted, stepping only when the body has turned or shifted too far. */
  private holdFoot(dt: number, foot: Foot, home: THREE.Vector3, other: Foot, release: boolean): THREE.Vector3 {
    const g = this.group;
    const want = g.localToWorld(home.clone());
    if (release) {
      foot.planted.copy(g.localToWorld(foot.now.clone()));
      foot.swing = 1;
    } else if (foot.swing >= 1 && other.swing >= 1 && Math.hypot(want.x - foot.planted.x, want.z - foot.planted.z) > 0.1) {
      foot.from.copy(foot.planted);
      foot.swing = 0;
    }
    if (foot.swing < 1) {
      foot.swing = Math.min(1, foot.swing + dt / 0.24);
      foot.planted.lerpVectors(foot.from, want, THREE.MathUtils.smoothstep(foot.swing, 0, 1));
    }
    const local = g.worldToLocal(foot.planted.clone());
    local.y = foot.swing < 1 ? Math.sin(foot.swing * Math.PI) * 0.07 : 0;
    return local;
  }

  private groundUnder(local: THREE.Vector3): number {
    if (this.ride) return 0;
    const w = this.group.localToWorld(local.clone());
    const y = this.group.position.y;
    return THREE.MathUtils.clamp(standingHeight(this.map, w.x, w.z, y) - y, -0.45, 0.45);
  }

  /** Turn the torso over with the dive. The limbs are solved from wherever this puts it. */
  private poseDive(): void {
    const { share, pitch, curl, hipY, hipForward, kind } = this.dive;
    if (share === 0) return;
    const { hips, belly, chest, head } = this.pose;
    const turned = (angle: number) => new THREE.Quaternion().setFromAxisAngle(X, -angle);
    const hang = (name: "belly" | "chest" | "head", from: Joint) => boneOffset(name).applyQuaternion(from.q).add(from.p);
    hips.p.lerp(new THREE.Vector3(0, hipY, -hipForward), share);
    hips.q.slerp(turned(pitch), share);
    belly.p.copy(hang("belly", hips));
    belly.q.slerp(turned(pitch + 0.4 * curl), share);
    chest.p.copy(hang("chest", belly));
    chest.q.slerp(turned(pitch + 0.9 * curl), share);
    head.p.copy(hang("head", chest));
    // Eyes ahead in a slide or a vault, chin on the chest in a roll.
    const nod = { [Dive.None]: 0, [Dive.Slide]: pitch - 1.1, [Dive.Roll]: pitch + 1.4 * curl, [Dive.Vault]: 0.25 }[kind];
    head.q.slerp(turned(nod), share);
  }

  private poseLegs(dt: number, s: SoldierState): void {
    const { hips } = this.pose;
    const flat = THREE.MathUtils.clamp(Math.abs(this.shape.lie) / 1.4, 0, 1);
    for (const k of ["R", "L"] as const) {
      const out = k === "R" ? 1 : -1;
      const root = boneOffset(`leg${k}`).applyQuaternion(hips.q).add(hips.p);
      const foot = this.feet[k].now;
      const target = this.ankleAt(k);
      const upright = new THREE.Vector3(out * 0.18, 0, -1);
      const lying = new THREE.Vector3(out * 0.8, this.shape.lie > 0 ? -0.5 : 1, 0);
      const pole = upright.lerp(lying, flat);
      if (this.acted >= 0.001) pole.lerp(this.act.place(`knee${k}`), this.acted);
      const { share, pitch, curl } = this.dive;
      if (share > 0) {
        // Stretched out behind in a slide, knees pulled up to the chest in a roll.
        const reach = 0.85 - 0.45 * curl;
        const angle = pitch + Math.PI - 1.1 * curl;
        const tucked = new THREE.Vector3(out * 0.13, hips.p.y + Math.cos(angle) * reach, hips.p.z - Math.sin(angle) * reach);
        tucked.y = Math.max(LEG.ankle, tucked.y);
        target.lerp(tucked, share);
        pole.lerp(new THREE.Vector3(out * 0.18, 0, -1).applyQuaternion(hips.q), share);
      }
      const thigh = this.pose[`leg${k}`];
      const shin = this.pose[`shin${k}`];
      const ankle = this.pose[`foot${k}`];
      // Toes drop as the heel lifts, and trail behind when prone.
      const lift = THREE.MathUtils.clamp(foot.y * 2.6, 0, 0.8);
      const kneel = s.stance === Stance.Crouch && foot.z > 0.15 ? 0.7 : 0;
      const toe = this.shape.lie > 0 ? this.shape.lie * 0.95 : this.shape.lie * 0.8;
      ankle.q.setFromAxisAngle(X, -(lift + kneel * (1 - flat) + toe));
      if (this.acted >= 0.001) ankle.q.slerp(this.act.turn(`foot${k}`), this.acted);
      if (share === 0 && !this.ride) {
        this.liftHeel(root, target, ankle.q, 1 - flat);
        shortenStep(root, target);
      }
      // Only standing up is there room for it to hang. The toes scrape along.
      const hang = share > 0 || this.ride ? 0 : this.limp[k] * THREE.MathUtils.smoothstep(hips.p.y, 0.62, 0.8) * (1 - flat);
      const loose = this.dangle(dt, `leg${k}`, hang, root, this.groundUnder(target) + LEG.ankle + 0.05);
      if (loose) {
        target.lerp(loose.end, hang);
        pole.normalize().lerp(loose.pole, hang);
      }
      const leg = solveLimb(root, target, LEG.upper, LEG.lower, pole);
      thigh.p.copy(root);
      shin.p.copy(leg.mid);
      ankle.p.copy(leg.end);
      pointBone(root, leg.mid, leg.bend, thigh.q);
      pointBone(leg.mid, leg.end, leg.bend, shin.q);
      if (loose) ankle.q.slerp(shin.q.clone().multiply(new THREE.Quaternion().setFromAxisAngle(X, -0.45)), hang);
      if (share > 0) ankle.q.slerp(shin.q.clone().multiply(new THREE.Quaternion().setFromAxisAngle(X, -0.7)), share);
    }
  }

  /** Let an arm or leg swing from the body by its own weight. In body space, or null while it has its strength. */
  private dangle(dt: number, name: "armR" | "armL" | "legR" | "legL", share: number, root: THREE.Vector3, floor: number): { end: THREE.Vector3; pole: THREE.Vector3 } | null {
    const limb = this.dangling[name];
    if (share < 0.01) {
      limb.stop();
      return null;
    }
    const g = this.group;
    const world = (p: THREE.Vector3) => g.localToWorld(p.clone());
    const way = (x: number, z: number) => new THREE.Vector3(x, 0, z).transformDirection(g.matrixWorld);
    const [mid, end] = ({ armR: ["foreR", "handR"], armL: ["foreL", "handL"], legR: ["shinR", "footR"], legL: ["shinL", "footL"] } as const)[name];
    const at = world(root);
    limb.start(at, world(this.pose[mid].p), world(this.pose[end].p));
    limb.update(dt, { root: at, front: way(0, -1), out: way(name.endsWith("R") ? 1 : -1, 0), floor: g.position.y + floor });
    const [joint, tip] = [g.worldToLocal(limb.mid.clone()), g.worldToLocal(limb.end.clone())];
    const bend = joint.sub(root.clone().lerp(tip, 0.5));
    // Stretched out straight there is no telling which way it bends.
    return { end: tip, pole: bend.lengthSq() > 1e-4 ? bend.normalize() : new THREE.Vector3(0, 0, name.startsWith("leg") ? -1 : 1) };
  }

  /** Roll a foot that trails too far behind over its ball, as far as the leg needs. */
  private liftHeel(root: THREE.Vector3, target: THREE.Vector3, turn: THREE.Quaternion, share: number): void {
    if (share < 0.01 || target.z <= root.z || target.distanceTo(root) <= REACH) return;
    const flat = turn.clone();
    const ball = BALL.clone().applyQuaternion(flat).add(target);
    const roll = (angle: number) => {
      turn.copy(flat).multiply(new THREE.Quaternion().setFromAxisAngle(X, -angle * share));
      return target.copy(BALL).applyQuaternion(turn).negate().add(ball).distanceTo(root) <= REACH;
    };
    let [least, most] = [0, 0.9];
    if (roll(most)) {
      for (let i = 0; i < 7; i++) {
        const middle = (least + most) / 2;
        if (roll(middle)) most = middle;
        else least = middle;
      }
      roll(most);
    }
  }

  // -- Upper body --------------------------------------------------------------

  private poseTorso(dt: number, s: SoldierState): void {
    const { hips, belly, chest, head } = this.pose;
    const { lie, lean, hipY, hipZ } = this.shape;
        const run = Math.min(1, Math.hypot(this.velocity.x, this.velocity.z) / 4);
    const upright = 1 - Math.min(1, Math.abs(lie));
    // On slopes every step finds other ground. The body follows its average.
    this.low = damp(this.low, Math.min(0, this.groundUnder(this.feet.R.now), this.groundUnder(this.feet.L.now)), 5, dt);
    const bob = Math.cos(this.phase * Math.PI * 4) * 0.028 * run * upright * (1 - this.acted);
    const sway = Math.sin(this.phase * Math.PI * 2) * 0.09 * run * upright;
    // The body drops over a bad leg whenever that has to carry it.
    const load = Math.max(0, Math.sin(this.phase * Math.PI * 2)) * this.limp.R - Math.max(0, -Math.sin(this.phase * Math.PI * 2)) * this.limp.L;
    const sag = load * Math.min(1, run * 2) * upright;
    const breathe = Math.sin(this.breath * 1.7) * 0.012;

    // The lean starts at the hips and ends with the head at the offset the server uses.
    // Settle against cover, but peel off it to lean out.
    const bent = THREE.MathUtils.clamp(s.lean, -1, 1);
    // Past a normal lean the whole upper body steps out, like the hit areas do.
    const step = (s.lean - bent) * 0.44;
    const settle = 1 - Math.abs(bent);
    const heading = s.yaw + this.tucked;
    const coverX = (s.coverX * Math.cos(heading) - s.coverZ * Math.sin(heading)) * settle;
    const coverZ = (s.coverX * Math.sin(heading) + s.coverZ * Math.cos(heading)) * settle;
    // Down behind the cover: sink at the hips as far as the legs allow, then bend over. Up over it: straighten.
    const sink = s.rise < 0 ? Math.max(-0.18, s.rise * 0.5) : s.rise * 0.92;
    const stoop = s.rise < 0 ? (sink - s.rise) * 2.1 : 0;
    hips.p.set(bent * 0.12 + step + coverX * 0.04, hipY + sink + this.low * upright + bob - Math.abs(sag) * 0.09, hipZ + coverZ * 0.04 - this.holding * 0.1);
    hips.q.setFromAxisAngle(X, -lie).premultiply(new THREE.Quaternion().setFromAxisAngle(Y, sway));

    const pitch = s.pitch + s.tilt;
    const twist = -this.side * (0.32 * this.raised + 0.16) * upright - sway;
    const bend = (share: number) =>
      new THREE.Quaternion().setFromEuler(
        new THREE.Euler(
          -lie - (lean + stoop) * share + pitch * share * 0.55 + coverZ * 0.2 * share + breathe,
          (twist + s.twist) * share,
          -(bent * 0.62 + coverX * 0.26 + sag * 0.22) * share,
          "YXZ",
        ),
      );
    belly.p.copy(boneOffset("belly")).applyQuaternion(hips.q).add(hips.p);
    belly.q.copy(bend(0.5));
    chest.p.copy(boneOffset("chest")).applyQuaternion(belly.q).add(belly.p);
    chest.q.copy(bend(1));
    head.p.copy(boneOffset("head")).applyQuaternion(chest.q).add(chest.p);
    const look = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(pitch * 0.9, s.twist * 0.6 - THREE.MathUtils.clamp(this.tucked, -1.2, 1.2), -this.side * 0.13 * this.raised - bent * 0.3 - coverX * 0.12, "YXZ"),
    );
    head.q.copy(look);
  }

  private poseWeapon(s: SoldierState): void {
    const { chest, head } = this.pose;
    const w = this.weapon;
    const kick = this.recoil;
    const side = this.side;

    const aimQ = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(s.pitch + s.tilt + kick * 0.03, s.twist - this.tucked, -THREE.MathUtils.clamp(s.lean, -1, 1) * 0.3, "YXZ"),
    );
    // Originals have proper sights, which sit above the barrel.
    const up = this.gun.support ? 0.02 - this.gun.rise : 0.03;
    // With a prisoner in front, out past the side of their head.
    const aimP = new THREE.Vector3(side * (this.held === 1 ? 0.03 + 0.25 * this.holding : 0.075), up, this.gun.reach + kick * 0.05)
      .applyQuaternion(aimQ)
      .add(head.p);

    const readyQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(s.pitch * 0.4 - 0.42 + s.tilt, side * 0.3 + s.twist, 0, "YXZ"));
    const readyP = new THREE.Vector3(side * 0.12, 0.05, -0.25).applyQuaternion(chest.q).add(chest.p);

    const runQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.5, side * 1.05, side * 0.3, "YXZ"));
    const swing = Math.sin(this.phase * Math.PI * 2) * 0.05;
    const runP = new THREE.Vector3(side * 0.17 + swing, -0.02, -0.24).applyQuaternion(chest.q).add(chest.p);

    w.quaternion.copy(readyQ).slerp(runQ, this.sprinting);
    w.position.copy(readyP).lerp(runP, this.sprinting);
    // The recordings hold a rifle. Pistols keep their own way.
    if (this.held === 0 && this.acted >= 0.001) {
      w.quaternion.slerp(chest.q.clone().multiply(this.act.turn("gun")), this.acted);
      w.position.lerp(this.act.place("gunAt").applyQuaternion(chest.q).add(chest.p), this.acted);
    }
    const slack = this.relaxed * (1 - this.sprinting);
    if (slack > 0.01) {
      // Across the thighs, with the muzzle at the ground.
      const lowQ = chest.q.clone().multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(-1.05, side * 0.8, 0, "YXZ")));
      w.quaternion.slerp(lowQ, slack);
      w.position.lerp(new THREE.Vector3(side * 0.12, -0.27, -0.2).applyQuaternion(chest.q).add(chest.p), slack);
    }
    if (this.holding > 0.01) {
      // Against the side of the prisoner's head.
      const at = new THREE.Vector3(side * 0.34, head.p.y + 0.03, -HOLD.gap + 0.1);
      w.quaternion.slerp(new THREE.Quaternion().setFromEuler(new THREE.Euler(0.1, side * 1.25, 0, "YXZ")), this.holding);
      w.position.lerp(at, this.holding);
    }
    w.quaternion.slerp(aimQ, this.raised);
    w.position.lerp(aimP, this.raised);
    const { share, kind } = this.dive;
    if (share > 0) {
      // Reaching ahead with it in a slide, hugged across the chest in a roll.
      const slide = kind === Dive.Slide;
      const carry = slide ? new THREE.Vector3(side * 0.1, 0.62, -0.16) : new THREE.Vector3(side * 0.12, 0.08, -0.26);
      const turn = slide ? new THREE.Euler(1.25, side * 0.25, 0, "YXZ") : new THREE.Euler(0.4, side * 1.1, 0, "YXZ");
      w.position.lerp(carry.applyQuaternion(chest.q).add(chest.p), share);
      w.quaternion.slerp(chest.q.clone().multiply(new THREE.Quaternion().setFromEuler(turn)), share);
    }
    const lowered = Math.sin(this.swap * Math.PI);
    if (lowered > 0.01) {
      // Down to the hip, where one gun is exchanged for the other.
      const hipQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(-1.2, side * 0.2, 0, "YXZ"));
      const hipP = new THREE.Vector3(side * 0.22, 0.02, -0.12).applyQuaternion(this.pose.hips.q).add(this.pose.hips.p);
      w.quaternion.slerp(hipQ, lowered);
      w.position.lerp(hipP, lowered);
    }
    const loading = this.loading(s);
    if (loading) {
      w.quaternion.slerp(chest.q.clone().multiply(loading.turn("gun")), this.reload * this.acted);
      w.position.lerp(loading.place("gunAt").applyQuaternion(chest.q).add(chest.p), this.reload * this.acted);
    } else if (this.reload > 0.01) {
      // Tip the weapon up and inward to reach the magazine.
      w.quaternion.multiply(
        new THREE.Quaternion().setFromEuler(new THREE.Euler(0.35 * this.reload, 0, side * 0.45 * this.reload)),
      );
      w.position.y -= 0.05 * this.reload;
    }
  }

  /** The recorded moment of changing the magazine. */
  private loading(s: SoldierState): Frame | null {
    if (!motions || this.reload <= 0.01 || this.acted < 0.001) return null;
    const frame = motions.reload(this.held, s.stance, s.reloading ? this.reloadedFor / gunIn(this.info.outfit, this.held).reload : 1);
    return this.side < 0 ? frame.mirrored() : frame;
  }

  private stepSwap(dt: number, slot: Slot): void {
    if (!this.started) [this.held, this.wanted, this.swap] = [slot, slot, 1];
    if (slot !== this.wanted) {
      // Turning back halfway continues from the same height.
      this.swap = this.swap < 1 ? 1 - this.swap : 0;
      this.wanted = slot;
    }
    this.swap = Math.min(1, this.swap + dt / gunIn(this.info.outfit, slot).draw);
    if (this.swap >= 0.5) this.held = this.wanted;
  }

  /** The main weapon hangs across the back and the pistol sits on the hip. */
  private stow(slot: Slot): void {
    const { hips, chest } = this.pose;
    const { model } = this.guns[slot];
    model.visible = true;
    if (slot === 1) {
      model.position.set(this.rig.holster, 0.07, 0).applyQuaternion(hips.q).add(hips.p);
      model.quaternion.copy(hips.q).multiply(new THREE.Quaternion().setFromAxisAngle(X, -1.45));
    } else {
      // Flat against the back, with the barrel up over the left shoulder.
      const { z, tilt } = this.back;
      const lying = new THREE.Quaternion().setFromAxisAngle(X, tilt);
      model.position.set(0.03, -0.1, 0).applyQuaternion(lying).add(new THREE.Vector3(0, 0, z)).applyQuaternion(chest.q).add(chest.p);
      model.quaternion.copy(chest.q).multiply(lying).multiply(SLUNG);
    }
  }

  /** Where the free hand goes for what it is doing, in the soldier's own space. */
  private reachFor(arm: "armR" | "armL"): THREE.Vector3 {
    const { hips, chest, head } = this.pose;
    const out = arm === "armR" ? 1 : -1;
    const shoulder = boneOffset(arm).applyQuaternion(chest.q).add(chest.p);
    const { kind, x, z } = this.gesture;
    switch (kind) {
      case "point": {
        const to = this.group.worldToLocal(new THREE.Vector3(x, 0, z)).setY(0);
        // Across the chest is as far as it goes the other way.
        to.setX(out * Math.max(out * to.x, -0.4 * to.length())).normalize();
        return shoulder.addScaledVector(to, 0.56).setY(shoulder.y + 0.06);
      }
      case "wave":
        return shoulder.add(new THREE.Vector3(out * (0.14 + 0.17 * Math.sin(this.breath * 11)), 0.5, -0.12));
      case "radio":
        return head.p.clone().add(new THREE.Vector3(out * 0.13, 0.06, -0.06).applyQuaternion(head.q));
      case "smoke": {
        // Up to the mouth for a pull every few seconds, and down at the side in between.
        const pull = THREE.MathUtils.smoothstep(Math.sin(this.breath * 1.1), 0.55, 0.8);
        const mouth = head.p.clone().add(new THREE.Vector3(out * 0.03, 0.02, -0.15).applyQuaternion(head.q));
        return shoulder.add(new THREE.Vector3(out * 0.1, -0.42, -0.16)).lerp(mouth, pull);
      }
      case "talk": {
        const beat = this.breath * 2.3;
        return shoulder.add(new THREE.Vector3(out * (0.06 + 0.08 * Math.sin(beat)), -0.24 + 0.09 * Math.sin(beat * 1.7), -0.34));
      }
      case "carry":
        return shoulder.add(new THREE.Vector3(out * 0.1, -0.54, -0.02));
      case "drag": {
        // Toward the body, which trails behind people who walk forward.
        const to = this.group.worldToLocal(new THREE.Vector3(x, 0, z)).setY(0);
        if (to.lengthSq() < 0.01) to.set(0, 0, -1);
        return to.normalize().multiplyScalar(0.52).add(new THREE.Vector3(out * 0.1, 0.5, 0));
      }
      case "relieve":
        return hips.p.clone().add(new THREE.Vector3(out * 0.03, 0.02, -0.21));
    }
  }

  /** The hand that isn't on the trigger, in the world, while the soldier is drawn. */
  get freeHand(): { at: THREE.Vector3; yaw: number } | undefined {
    if (!this.group.visible) return undefined;
    return { at: this.group.localToWorld(this.pose[this.side > 0 ? "handL" : "handR"].p.clone()), yaw: this.group.rotation.y };
  }

  private poseArms(dt: number, s: SoldierState): void {
    const { chest } = this.pose;
    const w = this.weapon;
    const onWeapon = (x: number, y: number, z: number) =>
      new THREE.Vector3(x, y, z).applyQuaternion(w.quaternion).add(w.position);
    const original = this.gun.support;
    const trigger = original ? w.position.clone() : onWeapon(0, 0, 0.015);
    const [gripX, gripY, grip] = original ? [original.p.x * Math.sign(this.side || 1), original.p.y, original.p.z] : [this.held === 1 ? -this.side * 0.035 : 0, 0.01, this.gun.fore];
    const support = onWeapon(gripX, gripY, grip);
    if (this.held === 0) {
      // On long guns the hand comes back along the barrel to where the arm still has a bend in it.
      const shoulder = boneOffset(this.side > 0 ? "armL" : "armR").applyQuaternion(chest.q).add(chest.p);
      const most = (ARM.upper + ARM.lower) * 0.97;
      for (let z = grip; z < NEAREST_GRIP && support.distanceTo(shoulder) > most; ) {
        z = Math.min(NEAREST_GRIP, z + support.distanceTo(shoulder) - most + 0.002);
        support.copy(onWeapon(gripX, gripY, z));
      }
    }
    const onGun = support.clone();
    // Some of the recorded ways to stand leave that hand free.
    if (this.held === 0 && this.acted >= 0.001) support.lerp(this.act.place("support").applyQuaternion(chest.q).add(chest.p), this.acted * (1 - this.raised));
    const loading = this.loading(s);
    if (loading) support.lerp(loading.place("support").applyQuaternion(chest.q).add(chest.p), this.reload * this.acted);
    else if (this.reload > 0.01) {
      // The support hand travels between the belt and the magazine.
      const cycle = 0.5 - 0.5 * Math.cos(this.breath * 5.2);
      const pouch = new THREE.Vector3(-this.side * 0.12, -0.1, -0.2).applyQuaternion(chest.q).add(chest.p);
      support.lerp(onWeapon(0, -0.1, this.gun.feed).lerp(pouch, cycle), this.reload);
    }

    // Out of use, it hangs from the shoulder, except to reload.
    const free = this.side > 0 ? "armL" : "armR";
    const hang = this.slack * (1 - this.reload) * (1 - Math.min(1, Math.abs(this.shape.lie)));
    const loose = this.dangle(dt, free, hang, boneOffset(free).applyQuaternion(chest.q).add(chest.p), this.groundUnder(chest.p) + 0.06);
    this.dangling[free === "armL" ? "armR" : "armL"].stop();
    if (loose) support.lerp(loose.end, hang);

    if (this.holding > 0.01) {
      // The free arm goes round the prisoner's neck.
      const neck = new THREE.Vector3(this.side * 0.05, chest.p.y + 0.27, -HOLD.gap - 0.12);
      support.lerp(neck, this.holding * (1 - this.reload));
    }

    if (this.gestured > 0.01) support.lerp(this.reachFor(free), this.gestured * (1 - this.reload));

    const swing = Math.max(0, 1 - this.tossedFor / 0.4);
    if (this.windup > 0.01 || swing > 0) {
      // The free arm draws back past the ear, then follows through.
      const reach = (x: number, y: number, z: number) =>
        new THREE.Vector3(-this.side * x, y, z).applyQuaternion(chest.q).add(chest.p);
      support.lerp(reach(0.36, 0.52, 0.3), this.windup).lerp(reach(0.12, 0.38, -0.52), swing);
    }

    if (this.dive.kind === Dive.Vault) {
      // The free hand goes down on the top and stays there as the body passes over it.
      const { progress } = this.dive;
      const { smoothstep, lerp } = THREE.MathUtils;
      const above = 0.05 + 0.7 * Math.max(0, 1 - progress / VAULT_CLIMB);
      const hold = new THREE.Vector3(-this.side * 0.3, above, lerp(-0.45, 0.4, smoothstep(progress, 0.15, 0.7)));
      support.lerp(hold, smoothstep(progress, 0.05, 0.25) * (1 - smoothstep(progress, 0.6, 0.8)));
    }

    for (const k of ["R", "L"] as const) {
      const out = k === "R" ? 1 : -1;
      const isTrigger = (this.side * out + 1) / 2;
      const root = boneOffset(`arm${k}`).applyQuaternion(chest.q).add(chest.p);
      const target = support.clone().lerp(trigger, isTrigger);
      if (this.ride?.driving) target.copy(STEERING_WHEEL).add(new THREE.Vector3(out * 0.17, 0.03, 0.04));
      if (this.hands) target.copy(this.group.worldToLocal(this.hands[k === "R" ? 0 : 1].clone()));
      // Prisoners claw at the arm round their neck.
      if (this.captive > 0.01) target.lerp(new THREE.Vector3(out * 0.09, 0.24, -0.16).applyQuaternion(chest.q).add(chest.p), this.captive);
      const pole = new THREE.Vector3(out * (0.45 + 0.35 * isTrigger), -1, 0.25);
      if (this.holding > 0.01) pole.lerp(new THREE.Vector3(out, -0.15, isTrigger ? 0.6 : 0), this.holding * (1 - this.raised * isTrigger));
      if (this.held === 0 && this.acted >= 0.001) pole.normalize().lerp(this.act.place(`elbow${k}`).applyQuaternion(chest.q), this.acted * (1 - this.raised));
      if (loose && free.endsWith(k)) pole.normalize().lerp(loose.pole, hang);
      bendArm(this.pose, k, root, target, pole);
      const hand = this.pose[`hand${k}`];
      if (!original || this.ride?.driving || this.hands) continue;
      // Hands close around the weapon while they are on it.
      const grip = gripOf(original, this.side, isTrigger).premultiply(w.quaternion);
      hand.q.slerp(grip, Math.max(isTrigger, 1 - THREE.MathUtils.smoothstep(support.distanceTo(onGun), 0.03, 0.15)));
    }
  }
}

/** Solve one arm from its shoulder to where its hand goes. */
export function bendArm(pose: Pose, k: "R" | "L", root: THREE.Vector3, target: THREE.Vector3, pole: THREE.Vector3): void {
  const arm = solveLimb(root, target, ARM.upper, ARM.lower, pole);
  const [upper, fore, hand] = [pose[`arm${k}`], pose[`fore${k}`], pose[`hand${k}`]];
  upper.p.copy(root);
  fore.p.copy(arm.mid);
  hand.p.copy(arm.end);
  pointBone(root, arm.mid, arm.bend, upper.q);
  pointBone(arm.mid, arm.end, arm.bend, fore.q);
  hand.q.copy(fore.q);
}

/** How a hand lies on an original weapon, in the space of that weapon. */
export function gripOf(support: NonNullable<GunModel["support"]>, side: number, isTrigger: number): THREE.Quaternion {
  const held = support.q.clone().multiply(HAND_IN_HAND);
  if (side < 0) held.set(held.x, -held.y, -held.z, held.w);
  return held.slerp(HAND_ON_GUN, isTrigger);
}

/** Bring a foot that is still out of reach in along the ground, instead of locking the knee and lifting the foot. */
function shortenStep(root: THREE.Vector3, target: THREE.Vector3): void {
  const [x, z] = [target.x - root.x, target.z - root.z];
  const aside = Math.hypot(x, z);
  const most = Math.sqrt(Math.max(0, REACH * REACH - (target.y - root.y) ** 2));
  if (aside <= most) return;
  target.x = root.x + (x * most) / aside;
  target.z = root.z + (z * most) / aside;
}

function moodOf(s: SoldierState): Mood {
  if (s.life === Life.Dead) return "dead";
  if (s.life === Life.Downed) return "wounded";
  if (s.knock > RISE_TIME) return "falling";
  return s.knock > 0 ? "rising" : "steady";
}
