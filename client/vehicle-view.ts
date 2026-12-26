import * as THREE from "three";
import { VehicleStatus, type VehicleStatusId } from "../shared/fleet";
import type { GameMap } from "../shared/map";
import { aimDirection, angleDelta, damp } from "../shared/math";
import { unrotate } from "../shared/quat";
import { surfaceAt } from "../shared/surface";
import { isFlat, type Pose, sag, toWorld, type VehicleKind, VEHICLES, wheelPress } from "../shared/vehicle";
import type { Effects } from "./effects";
import { glassMaterial, type GlassShards } from "./glass";
import { originalVehicle } from "./originals";
import { type Piece, vehicleModel } from "./vehicle-models";

export interface CarState extends Pose {
  kind: VehicleKind;
  steer: number;
  /** 0 to 1. */
  hp: number;
  status: VehicleStatusId;
  seats: (number | null)[];
  /** Popped tyres and broken windows, as bits. */
  flats: number;
  broken: number;
}

/** Where damage to a vehicle shows and sounds. */
export interface Breakage {
  effects: Effects;
  glass: GlassShards;
  /** Something broke at this point. */
  heard(what: "tyre" | "glass", at: THREE.Vector3): void;
}

/** How long after a bullet passes a breaking window still counts as hit by it, in seconds. */
const SHOT_MEMORY = 0.5;

const burnt = new THREE.MeshLambertMaterial({ color: 0x1d1916 });
/** How much of its height and width the original tyre keeps without air. */
const FLAT = new THREE.Vector3(1.2, 0.78, 0.78);

interface Wheel {
  hub: THREE.Group;
  tyre: THREE.Mesh;
  x: number;
  z: number;
  radius: number;
  steers: boolean;
  press: number;
}

export class VehicleView {
  readonly group = new THREE.Group();
  /** Metres per second along its heading. */
  speed = 0;
  /** Everything of it that stops bullets. */
  readonly body: THREE.Mesh[] = [];
  /** Turns with the turret, and the gun in it goes up and down. */
  private readonly turret = new THREE.Group();
  private readonly gun = new THREE.Group();
  private readonly original: boolean;
  private readonly wheels: Wheel[] = [];
  private readonly last = new THREE.Vector3();
  private started = false;
  private roll = 0;
  private trail = 0;
  private burnt = false;
  private readonly panes: THREE.Mesh[];
  private flats = 0;
  private broken = 0;
  /** Direction of the last bullet to pass close by, and seconds since. */
  private readonly shot = { dir: new THREE.Vector3(), age: Infinity };

  constructor(
    readonly kind: VehicleKind,
    private readonly map: GameMap,
  ) {
    const { axles, wheelRadius, type, turret } = VEHICLES[kind];
    const own = vehicleModel(kind);
    const original = originalVehicle(kind);
    this.original = original !== undefined;
    const add = ({ geometry, materials }: Piece, to: THREE.Object3D) => {
      const mesh = new THREE.Mesh(geometry, materials);
      mesh.castShadow = mesh.receiveShadow = true;
      this.body.push(mesh);
      to.add(mesh);
      return mesh;
    };
    add(original?.body ?? own.body, this.group);
    if (type !== "tracks") {
      for (const { x, z, steers } of axles) {
        for (const side of [-x, x]) {
          const hub = new THREE.Group();
          const found = original?.wheels[this.wheels.length];
          const at = found?.at ?? { x: side, y: wheelRadius, z };
          this.wheels.push({ hub, tyre: add(found ?? own.wheel, hub), x: at.x, z: at.z, radius: at.y, steers, press: 0 });
          this.group.add(hub);
        }
      }
    }
    if (turret) {
      const { at } = turret;
      const [ring, mount] = [original?.turret, original?.gun];
      this.turret.position.copy(ring?.at ?? at);
      if (ring && mount) this.gun.position.subVectors(mount.at, ring.at);
      add(ring ?? own.turret!, this.turret);
      add(mount ?? own.gun!, this.gun);
      this.turret.add(this.gun);
      this.group.add(this.turret);
    }
    this.panes = VEHICLES[kind].windows.map(({ at, width, height, yaw, tilt }) => {
      const pane = new THREE.Mesh(new THREE.PlaneGeometry(width, height), glassMaterial());
      pane.position.set(at.x, at.y, at.z);
      pane.rotation.set(tilt, yaw, 0, "YXZ");
      this.group.add(pane);
      return pane;
    });
  }

  /** Remember a bullet that passed close, so glass it breaks falls the right way. */
  passed(from: THREE.Vector3, to: THREE.Vector3): void {
    const near = new THREE.Line3(from, to).closestPointToPoint(this.group.position, true, new THREE.Vector3());
    if (near.distanceTo(this.group.position) > VEHICLES[this.kind].hull.half.z + 1) return;
    this.shot.dir.subVectors(to, from).normalize();
    this.shot.age = 0;
  }

  /** Point the turret where its gunner looks. */
  aim(dt: number, s: Pose, yaw: number, pitch: number): void {
    const d = unrotate(s.q, aimDirection(yaw, pitch));
    this.turret.rotation.y += angleDelta(this.turret.rotation.y, Math.atan2(-d.x, -d.z)) * (1 - Math.exp(-9 * dt));
    this.gun.rotation.x = damp(this.gun.rotation.x, Math.asin(THREE.MathUtils.clamp(d.y, -1, 1)), 9, dt);
  }

  update(dt: number, s: CarState, breakage: Breakage): void {
    const { effects } = breakage;
    const g = this.group;
    g.position.set(s.x, s.y, s.z);
    g.quaternion.set(s.q.x, s.q.y, s.q.z, s.q.w);
    // What was already broken when we first see it just looks broken.
    const joined = !this.started;
    if (!this.started) {
      this.started = true;
      this.last.copy(g.position);
    }
    const moved = g.position.clone().sub(this.last).applyQuaternion(g.quaternion.clone().invert());
    const velocity = g.position.clone().sub(this.last).divideScalar(Math.max(dt, 0.001));
    this.last.copy(g.position);
    if (dt > 0) this.speed = damp(this.speed, -moved.z / dt, 12, dt);

    const spec = VEHICLES[s.kind];
    this.showDamage(dt, s, velocity, joined ? null : breakage);
    this.roll -= moved.z;
    for (const [i, w] of this.wheels.entries()) {
      const press = wheelPress(this.map, s, spec, w.x, w.z, isFlat(s.flats, i));
      w.press = damp(w.press, Math.min(press, 0.34), 30, dt);
      w.hub.position.set(w.x, w.radius - spec.ride - sag(spec) + w.press, w.z);
      w.hub.rotation.y = w.steers ? -s.steer : 0;
      w.tyre.rotation.x = -this.roll / w.radius;
    }

    if (s.status === VehicleStatus.Wreck && !this.burnt) {
      this.burnt = true;
      for (const mesh of this.body) mesh.material = burnt;
    }
    this.trail -= dt;
    if (this.trail > 0) return;
    this.trail = 0.07;
    this.smoke(s, effects);
    if (Math.abs(this.speed) > 4) {
      const { x, z } = spec.axles.at(-1)!;
      const side = Math.random() < 0.5 ? -x : x;
      if (wheelPress(this.map, s, spec, side, z) > 0) {
        const at = world(s, side, 0.1 - spec.ride, z + 0.3);
        effects.wheelDust(at, Math.abs(this.speed) / 14, surfaceAt(this.map, at.x, at.z));
      }
    }
  }

  private showDamage(dt: number, s: CarState, velocity: THREE.Vector3, breakage: Breakage | null): void {
    this.shot.age += dt;
    const popped = s.flats & ~this.flats;
    const smashed = s.broken & ~this.broken;
    this.flats = s.flats;
    this.broken = s.broken;
    if (popped) {
      this.wheels.forEach((w, i) => {
        if (!isFlat(popped, i)) return;
        if (this.original) w.tyre.scale.copy(FLAT);
        else w.tyre.geometry = vehicleModel(this.kind).flat.geometry;
        if (!breakage) return;
        const at = w.hub.getWorldPosition(new THREE.Vector3());
        breakage.effects.wheelDust(at, 0.6, surfaceAt(this.map, at.x, at.z));
        breakage.heard("tyre", at);
      });
    }
    if (!smashed) return;
    this.group.updateMatrixWorld();
    const push = velocity.clone();
    if (this.shot.age < SHOT_MEMORY) push.addScaledVector(this.shot.dir, 3);
    this.panes.forEach((pane, i) => {
      if (((smashed >> i) & 1) === 0) return;
      pane.visible = false;
      if (!breakage) return;
      const { width, height } = VEHICLES[this.kind].windows[i];
      const at = pane.getWorldPosition(new THREE.Vector3());
      breakage.glass.shatter(at, width, height, pane.getWorldQuaternion(new THREE.Quaternion()), push);
      breakage.heard("glass", at);
    });
  }

  private smoke(s: CarState, effects: Effects): void {
    const engine = world(s, 0, 0.35, VEHICLES[s.kind].hull.half.z * -0.65);
    if (s.status === VehicleStatus.Burning) {
      effects.fire(engine);
      if (Math.random() < 0.5) effects.smoke(engine, 1.2, 9);
    } else if (s.status === VehicleStatus.Wreck) {
      if (Math.random() < 0.16) effects.smoke(engine, 1.1, 11);
    } else if (s.hp < 0.4 && Math.random() < 0.3) {
      effects.smoke(engine, 0.5, 5);
    }
  }
}

function world(p: Pose, x: number, y: number, z: number): THREE.Vector3 {
  const at = toWorld(p, { x, y, z });
  return new THREE.Vector3(at.x, at.y, at.z);
}
