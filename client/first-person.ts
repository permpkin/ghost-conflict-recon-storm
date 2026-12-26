import * as THREE from "three";
import { Dive } from "../shared/dive";
import { gunIn, type Slot } from "../shared/loadout";
import { type GameMap, raycastWorld } from "../shared/map";
import { aimDirection, clamp, damp } from "../shared/math";
import type { RosterEntry } from "../shared/protocol";
import { isSilenced } from "../shared/silencer";
import { type Body, Button, GRENADE_POCKETS, has, isSprinting, sideOf } from "../shared/soldier";
import { carriedGrenades } from "./grenades";
import { ARM, createArms, createPose, createWeapon, type GunModel, kitOf, type Rig } from "./rig";
import { bendArm, gripOf } from "./soldier-view";

const SETTING = "view";

/** Where the shoulders are, seen from the eyes. Further ahead than they really are, so that the arms reach. */
const SHOULDER = new THREE.Vector3(0.18, -0.32, -0.24);
/** Longest the upper arm and forearm stretch together. */
const REACH = (ARM.upper + ARM.lower) * 0.97;
/** Closest the support hand comes to the trigger, along the barrel. */
const NEAREST_GRIP = -0.14;
/** The end of the barrel stays this far from walls. */
const CLEAR = 0.06;

const turned = (x: number, y: number, z: number) => new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z, "YXZ"));

/** The gun and arms a player sees while looking out of their soldier's eyes. The rest of that soldier only casts a shadow. */
export class FirstPerson {
  /** Whether the player wants it. It is only `active` where it makes sense. */
  wanted = localStorage.getItem(SETTING) === "first";
  private readonly group = new THREE.Group();
  private readonly pose = createPose();
  private readonly grenade: THREE.Mesh;
  private worn: { info: RosterEntry; rig: Rig; guns: readonly [GunModel, GunModel] } | null = null;

  private held: Slot = 0;
  private swapped = 1;
  private side = 1;
  private aimed = 0;
  private sprinting = 0;
  private reloading = 0;
  private reloadedFor = 0;
  private windup = 0;
  private winding = false;
  private tossedFor = Infinity;
  private lowered = 0;
  private hanging = 0;
  private recoil = 0;
  private back = 0;
  private walked = 0;
  private readonly drift = new THREE.Vector2();
  private readonly looked = new THREE.Vector2();

  constructor(
    scene: THREE.Scene,
    private readonly map: GameMap,
  ) {
    this.grenade = carriedGrenades(1).clone();
    this.group.add(this.grenade);
    this.group.visible = false;
    scene.add(this.group);
  }

  /** Remember the choice for the next visit. */
  choose(on: boolean): void {
    this.wanted = on;
    localStorage.setItem(SETTING, on ? "first" : "third");
  }

  get active(): boolean {
    return this.group.visible;
  }

  hide(): void {
    this.group.visible = false;
  }

  fired(): void {
    this.recoil = Math.min(1.4, this.recoil + 0.8);
  }

  muzzleWorld(): THREE.Vector3 {
    const { model, muzzle, rise } = this.gun;
    return this.group.localToWorld(new THREE.Vector3(0, rise, muzzle).applyQuaternion(model.quaternion).add(model.position));
  }

  private get gun(): GunModel {
    return this.worn!.guns[this.held];
  }

  private dress(info: RosterEntry, versus: boolean, slot: Slot): void {
    if (this.worn?.info === info) return;
    this.dispose();
    const { primary, secondary } = info.outfit;
    const rig = createArms(kitOf(info, this.map.biome, versus));
    const guns = [createWeapon(primary, false, isSilenced(info.outfit)), createWeapon(secondary, false, isSilenced(info.outfit))] as const;
    for (const { model } of guns) model.traverse((o) => (o.castShadow = false));
    this.group.add(rig.mesh, ...guns.map((g) => g.model));
    this.worn = { info, rig, guns };
    [this.held, this.swapped] = [slot, 1];
  }

  /** Free what isn't shared with other soldiers. */
  dispose(): void {
    if (!this.worn) return;
    const { rig, guns } = this.worn;
    this.group.remove(rig.mesh, ...guns.map((g) => g.model));
    rig.mesh.traverse((o) => o instanceof THREE.SkinnedMesh && o.skeleton.dispose());
    this.worn = null;
  }

  /** Follow the camera, which has to be in place already. `scoped` means that the scope hides the gun. */
  update(dt: number, camera: THREE.Camera, info: RosterEntry, versus: boolean, own: Body, scoped: boolean): void {
    this.dress(info, versus, own.slot);
    this.group.position.copy(camera.position);
    this.group.quaternion.copy(camera.quaternion);
    this.group.visible = true;
    this.ease(dt, camera, own);
    this.placeGun(own);
    this.placeArms();
    this.worn!.rig.apply(this.pose);
    this.worn!.rig.mesh.visible = !scoped;
    this.worn!.guns.forEach((g, slot) => (g.model.visible = !scoped && slot === this.held));
    this.group.updateMatrixWorld(true);
  }

  private ease(dt: number, camera: THREE.Camera, own: Body): void {
    const speed = Math.hypot(own.vx, own.vz);
    const aiming = has(own.buttons, Button.Aim);
    const sprint = speed > 4.6 && isSprinting({ ...own, mz: 1 });
    if (own.slot !== this.held && this.swapped >= 1) this.swapped = 0;
    this.swapped = Math.min(1, this.swapped + dt / gunIn(this.worn!.info.outfit, own.slot).draw);
    if (this.swapped >= 0.5) this.held = own.slot;

    this.side = damp(this.side, sideOf(own.buttons), 12, dt);
    this.aimed = damp(this.aimed, aiming ? 1 : 0, 13, dt);
    this.sprinting = damp(this.sprinting, sprint ? 1 : 0, 9, dt);
    this.reloading = damp(this.reloading, own.reloading > 0 ? 1 : 0, 9, dt);
    this.reloadedFor = own.reloading > 0 ? this.reloadedFor + dt : 0;
    const winding = own.windup > 0;
    if (this.winding && !winding) this.tossedFor = 0;
    this.winding = winding;
    this.tossedFor += dt;
    this.windup = damp(this.windup, winding ? 1 : 0, 14, dt);
    this.lowered = damp(this.lowered, own.dive !== Dive.None || own.knock > 0 ? 1 : 0, 10, dt);
    this.hanging = damp(this.hanging, own.badArm > 0 ? 1 : 0, 8, dt);
    this.recoil = damp(this.recoil, 0, 16, dt);
    this.walked += speed * dt;

    // The gun trails a little behind when the view turns.
    const now = new THREE.Vector2(camera.rotation.y, camera.rotation.x);
    const turn = now.clone().sub(this.looked);
    this.looked.copy(now);
    if (turn.length() < 1) this.drift.addScaledVector(turn, 0.35);
    this.drift.clampLength(0, 0.07).multiplyScalar(Math.exp(-11 * dt));

    const wall = raycastWorld(this.map, camera.position, aimDirection(camera.rotation.y, camera.rotation.x), 1.6);
    const room = wall ? wall.t - CLEAR : Infinity;
    this.back = damp(this.back, clamp(0.44 - this.gun.muzzle - room, 0, 0.6), 18, dt);
  }

  private placeGun(own: Body): void {
    const { side, held, recoil, sprinting, reloading } = this;
    const { model, rise, support } = this.gun;
    const pistol = held === 1;
    const swing = this.walked * 2.1;
    const speed = Math.min(1, Math.hypot(own.vx, own.vz) / 4);
    const bob = speed * (1 - 0.8 * this.aimed);

    // Originals have proper sights above the barrel. Ours end just over it.
    const sights = support ? rise + (pistol ? 0.03 : 0.075) : pistol ? 0.09 : 0.142;
    const p = new THREE.Vector3(side * 0.16, pistol ? -0.17 : -0.2, pistol ? -0.52 : -0.44);
    p.lerp(new THREE.Vector3(0, -sights, pistol ? -0.54 : -0.4), this.aimed);
    const q = turned(0, side * 0.03 * (1 - this.aimed), 0);
    p.x += Math.sin(swing) * 0.012 * bob + this.drift.x;
    p.y += -Math.abs(Math.cos(swing)) * 0.012 * bob - this.drift.y;
    p.z += recoil * 0.05;
    q.multiply(turned(recoil * 0.035, 0, 0));

    p.lerp(new THREE.Vector3(side * 0.13 + Math.sin(swing) * 0.03, -0.29, -0.42), sprinting);
    q.slerp(turned(-0.25, side * 0.95, side * 0.25), sprinting);
    q.multiply(turned(0.3 * reloading, 0, side * 0.45 * reloading));
    p.y -= 0.03 * reloading + 0.14 * this.windup + 0.45 * this.lowered + 0.4 * Math.sin(this.swapped * Math.PI);
    // Up against a wall the gun comes in and points up.
    p.z += this.back * 0.35;
    p.y -= this.back * 0.12;
    q.multiply(turned(this.back * 1.6, 0, 0));
    model.position.copy(p);
    model.quaternion.copy(q);
  }

  private placeArms(): void {
    const { side } = this;
    const { model: gun, support: original, fore, feed } = this.gun;
    const onGun = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).applyQuaternion(gun.quaternion).add(gun.position);
    const pistol = this.held === 1;
    const trigger = original ? gun.position.clone() : onGun(0, 0, 0.015);
    const [x, y, z] = original ? [original.p.x * Math.sign(side || 1), original.p.y, original.p.z] : [pistol ? -side * 0.035 : 0, 0.01, fore];
    const shoulder = (out: number) => SHOULDER.clone().setX(out * SHOULDER.x);
    const free = side > 0 ? -1 : 1;
    const support = onGun(x, y, z);
    if (!pistol) {
      const from = shoulder(free);
      for (let at = z; at < NEAREST_GRIP && support.distanceTo(from) > REACH; ) {
        at = Math.min(NEAREST_GRIP, at + support.distanceTo(from) - REACH + 0.002);
        support.copy(onGun(x, y, at));
      }
    }
    const grip = support.clone();
    // Between the magazine and the belt, once every 1.2 seconds.
    const cycle = 0.5 - 0.5 * Math.cos(this.reloadedFor * 5.2);
    support.lerp(onGun(0, -0.1, feed).lerp(new THREE.Vector3(free * 0.12, -0.5, -0.36), cycle), this.reloading);
    support.lerp(new THREE.Vector3(free * 0.25, -0.75, -0.1), this.hanging * (1 - this.reloading));
    const toss = Math.max(0, 1 - this.tossedFor / 0.4);
    support.lerp(new THREE.Vector3(free * 0.3, 0.0, -0.5), this.windup).lerp(new THREE.Vector3(free * 0.12, -0.04, -0.72), toss);
    this.grenade.visible = this.winding;

    for (const [k, out] of [["R", 1], ["L", -1]] as const) {
      const isTrigger = (side * out + 1) / 2;
      const target = support.clone().lerp(trigger, isTrigger);
      bendArm(this.pose, k, shoulder(out), target, new THREE.Vector3(out * (0.45 + 0.35 * isTrigger), -1, 0.25));
      const hand = this.pose[`hand${k}`];
      if (original) hand.q.slerp(gripOf(original, side, isTrigger).premultiply(gun.quaternion), Math.max(isTrigger, 1 - THREE.MathUtils.smoothstep(support.distanceTo(grip), 0.03, 0.15)));
      if (out !== free) continue;
      this.grenade.quaternion.copy(hand.q);
      this.grenade.position.set(-GRENADE_POCKETS[0][0], -0.09, 0).applyQuaternion(hand.q).add(hand.p);
    }
  }
}
