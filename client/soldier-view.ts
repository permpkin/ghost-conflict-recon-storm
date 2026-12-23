import * as THREE from "three";
import { type GameMap, standingHeight } from "../shared/map";
import { aimDirection, angleDelta, damp } from "../shared/math";
import type { RosterEntry } from "../shared/protocol";
import { Button, has, Life, type LifeId, sideOf, Stance, type StanceId } from "../shared/soldier";
import { ARM, boneOffset, createPose, createRig, createWeapon, LEG, type Pose, type Rig } from "./rig";
import { STEERING_WHEEL } from "./vehicle-view";

export interface SoldierState {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  stance: StanceId;
  life: LifeId;
  buttons: number;
  reloading: boolean;
  /** Set in a vehicle seat. Position is then the floor under the seat. */
  ride?: { q: THREE.Quaternion; yaw: number; driving: boolean };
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

const SHAPES: Record<"stand" | "run" | "sprint" | "crouch" | "sneak" | "prone" | "fallen" | "sit", Shape> = {
  stand: { hipY: 0.925, hipZ: 0.02, lie: 0, lean: 0.1, footY: 0, footZR: 0.1, footZL: -0.12, spread: 0.13 },
  run: { hipY: 0.88, hipZ: 0.02, lie: 0, lean: 0.2, footY: 0, footZR: 0, footZL: 0, spread: 0.1 },
  sprint: { hipY: 0.84, hipZ: 0.05, lie: 0, lean: 0.42, footY: 0, footZR: 0, footZL: 0, spread: 0.08 },
  crouch: { hipY: 0.44, hipZ: 0.06, lie: 0, lean: 0.22, footY: 0, footZR: 0.3, footZL: -0.27, spread: 0.15 },
  sneak: { hipY: 0.58, hipZ: 0.08, lie: 0, lean: 0.42, footY: 0, footZR: 0.05, footZL: -0.05, spread: 0.13 },
  prone: { hipY: 0.17, hipZ: 0.3, lie: 1.42, lean: -0.28, footY: 0.02, footZR: 1.08, footZL: 1.12, spread: 0.2 },
  sit: { hipY: 0.45, hipZ: 0.02, lie: 0, lean: 0.02, footY: 0, footZR: -0.44, footZL: -0.4, spread: 0.13 },
  fallen: { hipY: 0.15, hipZ: 0, lie: -1.5, lean: 0, footY: 0.02, footZR: -0.78, footZL: -0.68, spread: 0.18 },
};

const X = new THREE.Vector3(1, 0, 0);
const Y = new THREE.Vector3(0, 1, 0);

/** Upper and lower segment directions that reach from `root` toward `target`, bending toward `pole`. */
export function solveLimb(
  root: THREE.Vector3,
  target: THREE.Vector3,
  upper: number,
  lower: number,
  pole: THREE.Vector3,
): { mid: THREE.Vector3; end: THREE.Vector3; bend: THREE.Vector3 } {
  const dir = target.clone().sub(root);
  const reach = upper + lower;
  const d = THREE.MathUtils.clamp(dir.length(), Math.abs(upper - lower) + 0.02, reach * 0.999);
  dir.normalize();
  const bend = pole.clone().addScaledVector(dir, -pole.dot(dir));
  if (bend.lengthSq() < 1e-6) bend.set(0, 0, -1).addScaledVector(dir, dir.z);
  bend.normalize();
  const cos = THREE.MathUtils.clamp((upper * upper + d * d - lower * lower) / (2 * upper * d), -1, 1);
  const mid = root
    .clone()
    .addScaledVector(dir, cos * upper)
    .addScaledVector(bend, Math.sqrt(1 - cos * cos) * upper);
  return { mid, end: root.clone().addScaledVector(dir, d), bend };
}

/** Rotation that points a bone's -Y from `a` to `b`, with its front (-Z) turned toward `front`. */
function pointBone(a: THREE.Vector3, b: THREE.Vector3, front: THREE.Vector3, out: THREE.Quaternion): void {
  const y = a.clone().sub(b).normalize();
  const z = front.clone().negate().addScaledVector(y, front.dot(y)).normalize();
  const x = new THREE.Vector3().crossVectors(y, z);
  out.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
}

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
  private readonly pose: Pose = createPose();
  private readonly weapon: THREE.Group;
  private readonly muzzleZ: number;
  private readonly foreZ: number;
  private readonly shape: Shape = { ...SHAPES.stand };
  private readonly velocity = new THREE.Vector3();
  private readonly last = new THREE.Vector3();
  private readonly feet: Record<"R" | "L", Foot>;
  private started = false;
  private ride: SoldierState["ride"];
  /** Turn away from the seat while shooting. */
  private seatTurn = 0;
  private phase = 0;
  private side = 1;
  private raised = 0;
  private raisedFor = 0;
  private sprinting = 0;
  private reload = 0;
  private recoil = 0;
  private readonly jolt = new THREE.Vector2();
  private readonly joltSpeed = new THREE.Vector2();
  private limp = 0;
  private breath = Math.random() * 10;

  constructor(
    readonly info: RosterEntry,
    private readonly map: GameMap,
    versus: boolean,
  ) {
    const hostile = info.team === 1 && !versus;
    this.rig = createRig({
      camo: hostile ? "hostile" : info.team === 1 ? "red" : "squad",
      skin: hostile ? 0x9b6f4c : 0xb98a68,
      gear: info.team === 1 ? 0x3b3226 : 0x74684c,
      hostile,
      role: info.role,
    });
    const weapon = createWeapon(info.role, hostile);
    this.weapon = weapon.model;
    this.muzzleZ = weapon.muzzle;
    this.foreZ = weapon.fore;
    this.group.add(this.rig.mesh, this.weapon);
    const foot = (): Foot => ({
      planted: new THREE.Vector3(),
      from: new THREE.Vector3(),
      swing: 1,
      now: new THREE.Vector3(),
    });
    this.feet = { R: foot(), L: foot() };
  }

  fired(): void {
    this.recoil = Math.min(1.4, this.recoil + 0.7);
    this.raisedFor = 1.3;
  }

  /** Knock the torso away from a hit. Direction is in world space. */
  struck(dx: number, dz: number, strength: number): void {
    const yaw = this.group.rotation.y;
    const right = dx * Math.cos(yaw) - dz * Math.sin(yaw);
    const back = dx * Math.sin(yaw) + dz * Math.cos(yaw);
    this.joltSpeed.x += right * strength;
    this.joltSpeed.y += back * strength;
  }

  muzzleWorld(out = new THREE.Vector3()): THREE.Vector3 {
    out.set(0, 0.065, this.muzzleZ).applyQuaternion(this.weapon.quaternion).add(this.weapon.position);
    return this.group.localToWorld(out);
  }

  update(dt: number, state: SoldierState): void {
    this.ride = state.ride;
    const s = state.ride ? this.sit(dt, state, state.ride) : state;
    if (!state.ride) this.track(dt, s);
    this.weapon.visible = !state.ride?.driving;
    const speed = Math.hypot(this.velocity.x, this.velocity.z);
    const up = s.life === Life.Active;
    const sprint = up && has(s.buttons, Button.Sprint) && speed > 4.6 && s.stance === Stance.Stand;

    this.raisedFor -= dt;
    const raise = up && !sprint && (has(s.buttons, Button.Aim) || this.raisedFor > 0 || s.stance === Stance.Prone);
    this.raised = damp(this.raised, raise ? 1 : 0, 11, dt);
    this.sprinting = damp(this.sprinting, sprint ? 1 : 0, 9, dt);
    this.side = damp(this.side, sideOf(s.buttons), 10, dt);
    this.reload = damp(this.reload, s.reloading ? 1 : 0, 9, dt);
    this.recoil = damp(this.recoil, 0, 16, dt);
    this.limp = damp(this.limp, up ? 0 : 1, 7, dt);
    this.breath += dt;
    this.spring(dt);
    this.easeShape(dt, s, speed, sprint);

    this.stepFeet(dt, s, speed);
    this.poseTorso(s);
    this.poseLegs(s);
    this.poseWeapon(s);
    this.poseArms();
    this.rig.apply(this.pose);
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
      g.position.copy(this.last);
      g.rotation.y = s.yaw;
      g.updateMatrixWorld();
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
    g.position.set(s.x, damp(g.position.y, s.y, 20, dt), s.z);
    g.rotation.set(0, s.yaw, 0);
    g.updateMatrixWorld();
  }

  private spring(dt: number): void {
    const step = Math.min(dt, 0.03);
    for (const axis of ["x", "y"] as const) {
      this.joltSpeed[axis] += (-this.jolt[axis] * 90 - this.joltSpeed[axis] * 11) * step;
      this.jolt[axis] = THREE.MathUtils.clamp(this.jolt[axis] + this.joltSpeed[axis] * step, -0.7, 0.7);
    }
  }

  private easeShape(dt: number, s: SoldierState, speed: number, sprint: boolean): void {
    const moving = speed > 0.4;
    const name =
      s.life !== Life.Active
        ? "fallen"
        : s.ride && this.raised < 0.3
          ? "sit"
        : s.stance === Stance.Prone
          ? "prone"
          : s.stance === Stance.Crouch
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
    const yaw = s.yaw;
    const vx = this.velocity.x * Math.cos(yaw) - this.velocity.z * Math.sin(yaw);
    const vz = this.velocity.x * Math.sin(yaw) + this.velocity.z * Math.cos(yaw);
    const cycle = flat ? 0.9 : 1.15 + speed * 0.29;
    const duty = THREE.MathUtils.clamp(0.66 - speed * 0.05, 0.36, 0.62);
    this.phase = (this.phase + (speed * dt) / cycle) % 1;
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
        walk.z += (vz / speed) * along * (flat ? 0.3 : 1);
        if (t >= duty && !flat) walk.y += Math.sin(swing * Math.PI) * (0.06 + speed * 0.05);
      }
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
    } else if (foot.swing >= 1 && other.swing >= 1 && Math.hypot(want.x - foot.planted.x, want.z - foot.planted.z) > 0.14) {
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

  private poseLegs(s: SoldierState): void {
    const { hips } = this.pose;
    const flat = THREE.MathUtils.clamp(Math.abs(this.shape.lie) / 1.4, 0, 1);
    for (const k of ["R", "L"] as const) {
      const out = k === "R" ? 1 : -1;
      const root = boneOffset(`leg${k}`).applyQuaternion(hips.q).add(hips.p);
      const foot = this.feet[k].now;
      const target = foot.clone();
      target.y += this.groundUnder(foot) + LEG.ankle + this.shape.footY;
      const upright = new THREE.Vector3(out * 0.18, 0, -1);
      const lying = new THREE.Vector3(out * 0.8, this.shape.lie > 0 ? -0.5 : 1, 0);
      const pole = upright.lerp(lying, flat);
      const leg = solveLimb(root, target, LEG.upper, LEG.lower, pole);
      const thigh = this.pose[`leg${k}`];
      const shin = this.pose[`shin${k}`];
      const ankle = this.pose[`foot${k}`];
      thigh.p.copy(root);
      shin.p.copy(leg.mid);
      ankle.p.copy(leg.end);
      pointBone(root, leg.mid, leg.bend, thigh.q);
      pointBone(leg.mid, leg.end, leg.bend, shin.q);
      // Toes drop as the heel lifts, and trail behind when prone.
      const lift = THREE.MathUtils.clamp(foot.y * 2.6, 0, 0.8);
      const kneel = s.stance === Stance.Crouch && foot.z > 0.15 ? 0.7 : 0;
      const toe = this.shape.lie > 0 ? this.shape.lie * 0.95 : this.shape.lie * 0.8;
      ankle.q.setFromAxisAngle(X, -(lift + kneel * (1 - flat) + toe));
    }
  }

  // -- Upper body --------------------------------------------------------------

  private poseTorso(s: SoldierState): void {
    const { hips, belly, chest, head } = this.pose;
    const { lie, lean, hipY, hipZ } = this.shape;
    const alive = 1 - this.limp;
    const run = Math.min(1, Math.hypot(this.velocity.x, this.velocity.z) / 4);
    const upright = 1 - Math.min(1, Math.abs(lie));
    const low = Math.min(0, this.groundUnder(this.feet.R.now), this.groundUnder(this.feet.L.now));
    const bob = Math.cos(this.phase * Math.PI * 4) * 0.028 * run * upright;
    const sway = Math.sin(this.phase * Math.PI * 2) * 0.09 * run * upright;
    const breathe = Math.sin(this.breath * 1.7) * 0.012 * alive;

    hips.p.set(this.jolt.x * 0.12, hipY + low * upright + bob, hipZ + this.jolt.y * 0.1);
    hips.q.setFromAxisAngle(X, -lie).premultiply(new THREE.Quaternion().setFromAxisAngle(Y, sway));

    const pitch = s.pitch * alive;
    const twist = -this.side * (0.32 * this.raised + 0.16) * alive * upright - sway;
    const bend = (share: number) =>
      new THREE.Quaternion().setFromEuler(
        new THREE.Euler(
          -lie - lean * share + pitch * share * 0.55 + breathe + this.jolt.y * share,
          twist * share,
          -this.jolt.x * share,
          "YXZ",
        ),
      );
    belly.p.copy(boneOffset("belly")).applyQuaternion(hips.q).add(hips.p);
    belly.q.copy(bend(0.5));
    chest.p.copy(boneOffset("chest")).applyQuaternion(belly.q).add(belly.p);
    chest.q.copy(bend(1));
    head.p.copy(boneOffset("head")).applyQuaternion(chest.q).add(chest.p);
    const look = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(pitch * 0.9 + this.jolt.y * 0.6, 0, -this.side * 0.13 * this.raised, "YXZ"),
    );
    head.q.copy(look).slerp(chest.q, this.limp);
  }

  private poseWeapon(s: SoldierState): void {
    const { chest, head } = this.pose;
    const w = this.weapon;
    const kick = this.recoil;
    const side = this.side;

    const aimQ = new THREE.Quaternion().setFromAxisAngle(X, s.pitch + kick * 0.03);
    const aimP = new THREE.Vector3(side * 0.075, 0.03, -0.27 + kick * 0.05)
      .applyQuaternion(aimQ)
      .add(head.p);

    const readyQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(s.pitch * 0.4 - 0.42, side * 0.3, 0, "YXZ"));
    const readyP = new THREE.Vector3(side * 0.13, 0.08, -0.25).applyQuaternion(chest.q).add(chest.p);

    const runQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.5, side * 1.05, side * 0.3, "YXZ"));
    const swing = Math.sin(this.phase * Math.PI * 2) * 0.05;
    const runP = new THREE.Vector3(side * 0.17 + swing, -0.02, -0.24).applyQuaternion(chest.q).add(chest.p);

    w.quaternion.copy(readyQ).slerp(runQ, this.sprinting).slerp(aimQ, this.raised);
    w.position.copy(readyP).lerp(runP, this.sprinting).lerp(aimP, this.raised);
    if (this.reload > 0.01) {
      // Tip the weapon up and inward to reach the magazine.
      w.quaternion.multiply(
        new THREE.Quaternion().setFromEuler(new THREE.Euler(0.35 * this.reload, 0, side * 0.45 * this.reload)),
      );
      w.position.y -= 0.05 * this.reload;
    }
    if (this.limp > 0.001) {
      const dropped = new THREE.Vector3(0.52, 0.05, 0.1);
      dropped.y += this.groundUnder(dropped);
      w.position.lerp(dropped, this.limp);
      w.quaternion.slerp(new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0.4, Math.PI / 2)), this.limp);
    }
  }

  private poseArms(): void {
    const { chest } = this.pose;
    const w = this.weapon;
    const onWeapon = (x: number, y: number, z: number) =>
      new THREE.Vector3(x, y, z).applyQuaternion(w.quaternion).add(w.position);
    const trigger = onWeapon(0, 0, 0.015);
    const support = onWeapon(0, 0.01, this.foreZ);
    if (this.reload > 0.01) {
      // The support hand travels between the belt and the magazine.
      const cycle = 0.5 - 0.5 * Math.cos(this.breath * 5.2);
      const pouch = new THREE.Vector3(-this.side * 0.12, -0.1, -0.2).applyQuaternion(chest.q).add(chest.p);
      support.lerp(onWeapon(0, -0.1, -0.15).lerp(pouch, cycle), this.reload);
    }

    for (const k of ["R", "L"] as const) {
      const out = k === "R" ? 1 : -1;
      const isTrigger = (this.side * out + 1) / 2;
      const root = boneOffset(`arm${k}`).applyQuaternion(chest.q).add(chest.p);
      const target = support.clone().lerp(trigger, isTrigger);
      if (this.ride?.driving) target.copy(STEERING_WHEEL).add(new THREE.Vector3(out * 0.17, 0.03, 0.04));
      const pole = new THREE.Vector3(out * (0.45 + 0.35 * isTrigger), -1, 0.25);
      if (this.limp > 0.001) {
        const loose = new THREE.Vector3(out * 0.46, 0.06, 0.32 + out * 0.1);
        loose.y += this.groundUnder(loose);
        target.lerp(loose, this.limp);
        pole.lerp(new THREE.Vector3(out, 0.2, 0), this.limp);
      }
      const arm = solveLimb(root, target, ARM.upper, ARM.lower, pole);
      const upper = this.pose[`arm${k}`];
      const fore = this.pose[`fore${k}`];
      const hand = this.pose[`hand${k}`];
      upper.p.copy(root);
      fore.p.copy(arm.mid);
      hand.p.copy(arm.end);
      pointBone(root, arm.mid, arm.bend, upper.q);
      pointBone(arm.mid, arm.end, arm.bend, fore.q);
      hand.q.copy(fore.q);
    }
  }
}
