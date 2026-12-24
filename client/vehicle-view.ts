import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { VehicleStatus, type VehicleStatusId } from "../shared/fleet";
import type { GameMap } from "../shared/map";
import { damp } from "../shared/math";
import { surfaceAt } from "../shared/surface";
import { isFlat, type Pose, sag, toWorld, type VehicleKind, VEHICLES, wheelPress } from "../shared/vehicle";
import type { Effects } from "./effects";
import { glassMaterial, type GlassShards } from "./glass";
import { vehiclePaint } from "./textures";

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

/** Where the driver's hands go, relative to the floor under the seat. */
export const STEERING_WHEEL = new THREE.Vector3(0, 0.7, -0.4);

type Size = [number, number, number];
const PAINT = 0xffffff;
const FADED = 0xd9cfb8;
const DARK = 0x24231f;
const CANVAS = 0x6a6044;
const STEEL = 0x4b4a43;

class ModelBuilder {
  readonly painted: THREE.BufferGeometry[] = [];
  readonly plain: THREE.BufferGeometry[] = [];

  box(at: Size, size: Size, color = PAINT, tilt = 0): this {
    const g = new THREE.BoxGeometry(...size);
    const uv = g.attributes.uv;
    const faces = [[size[2], size[1]], [size[2], size[1]], [size[0], size[2]], [size[0], size[2]], [size[0], size[1]], [size[0], size[1]]];
    for (let i = 0; i < uv.count; i++) {
      const [u, v] = faces[Math.floor(i / 4)];
      uv.setXY(i, uv.getX(i) * u * 0.6 + at[0], uv.getY(i) * v * 0.6 + at[2]);
    }
    return this.add(g, at, color, tilt);
  }

  /** The same box on both sides of the vehicle. */
  pair(at: Size, size: Size, color = PAINT, tilt = 0): this {
    return this.box(at, size, color, tilt).box([-at[0], at[1], at[2]], size, color, tilt);
  }

  add(g: THREE.BufferGeometry, at: Size, color: number, tilt = 0): this {
    g.rotateX(tilt).translate(...at);
    const c = new THREE.Color(color);
    const n = g.attributes.position.count;
    g.setAttribute("color", new THREE.BufferAttribute(Float32Array.from({ length: n * 3 }, (_, i) => c.toArray()[i % 3]), 3));
    (color === PAINT || color === FADED ? this.painted : this.plain).push(g);
    return this;
  }

  /** Bonnet that narrows toward the grille and slopes down. */
  bonnet(at: Size, size: Size): this {
    const g = new THREE.BoxGeometry(...size);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      if (p.getZ(i) < 0) {
        p.setX(i, p.getX(i) * 0.86);
        if (p.getY(i) > 0) p.setY(i, p.getY(i) * 0.62);
      }
    }
    g.computeVertexNormals();
    return this.add(g, at, PAINT);
  }

  lamp(x: number, y: number, z: number, r: number): this {
    for (const side of [-x, x]) {
      this.add(new THREE.CylinderGeometry(r, r, 0.05, 8), [side, y, z], 0xe9dfb8, Math.PI / 2);
    }
    return this;
  }

  steering(seat: { x: number; y: number; z: number }): this {
    const at = STEERING_WHEEL.clone().add(seat);
    this.add(new THREE.TorusGeometry(0.19, 0.016, 5, 12), [at.x, at.y, at.z], DARK, -0.7);
    return this.box([at.x, at.y - 0.13, at.z - 0.13], [0.03, 0.03, 0.36], DARK, 0.85);
  }
}

function jeepModel(): ModelBuilder {
  const b = new ModelBuilder();
  b.box([0, -0.24, 0], [1.5, 0.1, 3.3]);
  b.bonnet([0, 0.12, -1.13], [1.3, 0.42, 1.1]);
  b.box([0, 0.06, -1.7], [1.34, 0.46, 0.07]).lamp(0.45, 0.12, -1.75, 0.095);
  for (let i = -3; i <= 3; i++) b.box([i * 0.085, 0.08, -1.74], [0.04, 0.32, 0.02], DARK);
  b.box([0, -0.24, -1.82], [1.6, 0.13, 0.1], STEEL);
  b.pair([0.7, 0.16, -1.15], [0.3, 0.05, 1.02]).pair([0.7, 0.04, -0.62], [0.3, 0.05, 0.3], PAINT, 0.9);
  b.box([0, 0.14, -0.56], [1.5, 0.46, 0.1]);
  // Windscreen: frame only, so it never hides the driver.
  b.pair([0.68, 0.68, -0.45], [0.05, 0.68, 0.05], FADED, 0.12).box([0, 1.0, -0.41], [1.41, 0.05, 0.05], FADED);
  b.box([0, 0.4, -0.5], [1.41, 0.06, 0.05], FADED).box([0, 0.7, -0.45], [0.03, 0.6, 0.03], FADED, 0.12);
  b.pair([0.76, -0.14, -0.05], [0.06, 0.22, 1.0]);
  b.pair([0.76, 0.03, 1.08], [0.06, 0.54, 1.3]).box([0, 0.03, 1.71], [1.56, 0.54, 0.06]);
  b.pair([0.64, 0.06, 1.08], [0.24, 0.06, 1.0]);
  for (const x of [-0.38, 0.38]) {
    b.box([x, 0.04, 0.2], [0.48, 0.14, 0.46], CANVAS).box([x, 0.36, 0.47], [0.46, 0.5, 0.08], CANVAS, 0.12);
  }
  b.box([0, 0.1, 1.24], [1.16, 0.14, 0.42], CANVAS).box([0, 0.38, 1.5], [1.16, 0.42, 0.07], CANVAS, 0.12);
  b.pair([0.64, 0.6, 0.66], [0.055, 0.95, 0.055], DARK).box([0, 1.06, 0.66], [1.33, 0.055, 0.055], DARK);
  b.add(new THREE.CylinderGeometry(0.34, 0.34, 0.2, 10), [0.3, 0.05, 1.86], DARK, Math.PI / 2);
  b.box([-0.42, 0.02, 1.85], [0.32, 0.44, 0.16], FADED).box([-0.42, 0.27, 1.85], [0.1, 0.06, 0.05], DARK);
  return b.steering(VEHICLES.jeep.seats[0].at);
}

function truckModel(): ModelBuilder {
  const b = new ModelBuilder();
  b.box([0, -0.42, 0.2], [0.9, 0.18, 5.8], STEEL).pair([0.75, -0.3, 0.25], [0.5, 0.36, 0.8], FADED);
  b.bonnet([0, 0.24, -2.06], [1.3, 0.86, 1.4]);
  b.box([0, 0.08, -2.78], [1.2, 0.82, 0.07]).lamp(0.74, 0.22, -2.68, 0.12);
  for (let i = -4; i <= 4; i++) b.box([i * 0.11, 0.08, -2.83], [0.05, 0.6, 0.02], DARK);
  b.box([0, -0.36, -2.93], [2.1, 0.2, 0.14], STEEL);
  b.pair([0.88, 0.1, -2.1], [0.5, 0.06, 1.15]).pair([0.88, -0.1, -1.4], [0.5, 0.06, 0.56], PAINT, 0.8);
  b.pair([0.9, -0.38, -0.8], [0.36, 0.05, 0.9], STEEL);
  // Open cab.
  b.box([0, -0.06, -0.62], [2.04, 0.1, 1.32]).box([0, 0.3, -1.32], [2.0, 0.66, 0.1]);
  b.pair([1.0, 0.14, -0.7], [0.06, 0.5, 1.18]).box([0, 0.44, 0.0], [2.0, 1.0, 0.07]);
  b.pair([0.95, 0.98, -1.24], [0.06, 0.74, 0.06], FADED, 0.1).box([0, 1.33, -1.2], [1.96, 0.06, 0.06], FADED);
  b.box([0, 0.66, -1.28], [1.96, 0.07, 0.06], FADED).box([0, 0.98, -1.24], [0.04, 0.68, 0.04], FADED, 0.1);
  b.box([0, 0.26, -0.33], [1.8, 0.16, 0.5], CANVAS).box([0, 0.62, -0.08], [1.8, 0.5, 0.08], CANVAS, 0.1);
  // Load bed with a bench down each side.
  b.box([0, 0.06, 1.66], [2.24, 0.12, 3.16]).pair([1.09, 0.32, 1.66], [0.06, 0.42, 3.16]);
  b.box([0, 0.32, 3.22], [2.24, 0.42, 0.06]).box([0, 0.5, 0.11], [2.24, 0.8, 0.06]);
  for (const y of [0.68, 0.9]) b.pair([1.09, y, 1.66], [0.04, 0.11, 3.16], FADED);
  for (const z of [0.3, 1.2, 2.2, 3.12]) b.pair([1.13, 0.55, z], [0.05, 0.9, 0.08], STEEL);
  b.pair([0.84, 0.42, 1.66], [0.38, 0.06, 3.0], CANVAS).pair([0.7, 0.26, 1.66], [0.04, 0.3, 3.0], STEEL);
  return b.steering(VEHICLES.truck.seats[0].at);
}

function wheelGeometry(radius: number, width: number, flat = false): THREE.BufferGeometry {
  const b = new ModelBuilder();
  // Without air the rubber is squashed down onto the rim and bulges sideways.
  const rubber = flat ? radius * 0.74 : radius;
  const bulge = flat ? width * 1.25 : width;
  b.add(new THREE.CylinderGeometry(rubber, rubber, bulge, 12), [0, 0, 0], 0x1f1d1a);
  b.add(new THREE.CylinderGeometry(radius * 0.56, radius * 0.56, bulge + 0.02, 8), [0, 0, 0], 0x7d7250);
  b.add(new THREE.CylinderGeometry(radius * 0.2, radius * 0.2, bulge + 0.06, 6), [0, 0, 0], STEEL);
  // Tread blocks make the spin readable.
  for (let i = 0; i < 12; i++) {
    const block = new THREE.BoxGeometry(0.05, bulge * 0.92, 0.07).translate(rubber, 0, 0).rotateY((i / 12) * Math.PI * 2);
    b.add(block, [0, 0, 0], 0x2b2824);
  }
  return mergeGeometries(b.plain).rotateZ(Math.PI / 2);
}

interface Model {
  painted: THREE.BufferGeometry;
  plain: THREE.BufferGeometry;
  wheel: THREE.BufferGeometry;
  flat: THREE.BufferGeometry;
}

const models = new Map<VehicleKind, Model>();
function modelOf(kind: VehicleKind): Model {
  let m = models.get(kind);
  if (!m) {
    const b = kind === "jeep" ? jeepModel() : truckModel();
    const { wheelRadius, wheelWidth } = VEHICLES[kind];
    m = {
      painted: mergeGeometries(b.painted),
      plain: mergeGeometries(b.plain),
      wheel: wheelGeometry(wheelRadius, wheelWidth),
      flat: wheelGeometry(wheelRadius, wheelWidth, true),
    };
    models.set(kind, m);
  }
  return m;
}

let materials: Record<"paint" | "plain" | "burnt", THREE.Material> | null = null;
const materialSet = () =>
  (materials ??= {
    paint: new THREE.MeshLambertMaterial({ map: vehiclePaint(), vertexColors: true }),
    plain: new THREE.MeshLambertMaterial({ vertexColors: true }),
    burnt: new THREE.MeshLambertMaterial({ color: 0x1d1916 }),
  });

interface Wheel {
  hub: THREE.Group;
  tyre: THREE.Mesh;
  x: number;
  z: number;
  steers: boolean;
  press: number;
}

export class VehicleView {
  readonly group = new THREE.Group();
  /** Metres per second along its heading. */
  speed = 0;
  private readonly body: THREE.Mesh[];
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
    const m = modelOf(kind);
    const { paint, plain } = materialSet();
    this.body = [new THREE.Mesh(m.painted, paint), new THREE.Mesh(m.plain, plain)];
    for (const { x, z, steers } of VEHICLES[kind].axles) {
      for (const side of [-x, x]) {
        const hub = new THREE.Group();
        const tyre = new THREE.Mesh(m.wheel, plain);
        hub.add(tyre);
        this.wheels.push({ hub, tyre, x: side, z, steers, press: 0 });
        this.group.add(hub);
        this.body.push(tyre);
      }
    }
    this.group.add(this.body[0], this.body[1]);
    for (const mesh of this.body) mesh.castShadow = mesh.receiveShadow = true;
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
    this.roll += -moved.z / spec.wheelRadius;
    for (const [i, w] of this.wheels.entries()) {
      const press = wheelPress(this.map, s, spec, w.x, w.z, isFlat(s.flats, i));
      w.press = damp(w.press, Math.min(press, 0.34), 30, dt);
      w.hub.position.set(w.x, spec.wheelRadius - spec.ride - sag(spec) + w.press, w.z);
      w.hub.rotation.y = w.steers ? -s.steer : 0;
      w.tyre.rotation.x = -this.roll;
    }

    if (s.status === VehicleStatus.Wreck && !this.burnt) {
      this.burnt = true;
      for (const mesh of this.body) mesh.material = materialSet().burnt;
    }
    this.trail -= dt;
    if (this.trail > 0) return;
    this.trail = 0.07;
    this.smoke(s, effects);
    if (Math.abs(this.speed) > 4) {
      const rear = this.wheels.at(Math.random() < 0.5 ? -1 : -2)!;
      if (rear.press > 0) {
        const at = world(s, rear.x, 0.1 - spec.ride, rear.z + 0.3);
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
        w.tyre.geometry = modelOf(this.kind).flat;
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
      effects.smoke(engine, 0.9);
    } else if (s.status === VehicleStatus.Wreck) {
      if (Math.random() < 0.35) effects.smoke(engine, 0.8);
    } else if (s.hp < 0.4 && Math.random() < 0.5) {
      effects.smoke(engine, 0.45);
    }
  }
}

function world(p: Pose, x: number, y: number, z: number): THREE.Vector3 {
  const at = toWorld(p, { x, y, z });
  return new THREE.Vector3(at.x, at.y, at.z);
}
