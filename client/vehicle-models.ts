import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { type Turret, type VehicleKind, VEHICLES, type VehicleSpec } from "../shared/vehicle";
import { vehiclePaint } from "./textures";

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

  /** Make everything so far wider. */
  widen(by: number): this {
    for (const g of [...this.painted, ...this.plain]) g.scale(by, 1, 1);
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
  b.box([0, 0.26, -0.72], [1.8, 0.16, 0.5], CANVAS).box([0, 0.62, -0.45], [1.8, 0.5, 0.08], CANVAS, 0.1);
  // Load bed with a bench down each side.
  b.box([0, 0.06, 1.66], [2.24, 0.12, 3.16]).pair([1.09, 0.32, 1.66], [0.06, 0.42, 3.16]);
  b.box([0, 0.32, 3.22], [2.24, 0.42, 0.06]).box([0, 0.5, 0.11], [2.24, 0.8, 0.06]);
  for (const y of [0.68, 0.9]) b.pair([1.09, y, 1.66], [0.04, 0.11, 3.16], FADED);
  for (const z of [0.3, 1.2, 2.2, 3.12]) b.pair([1.13, 0.55, z], [0.05, 0.9, 0.08], STEEL);
  b.pair([0.84, 0.42, 1.66], [0.38, 0.06, 3.0], CANVAS).pair([0.7, 0.26, 1.66], [0.04, 0.3, 3.0], STEEL);
  return b.widen(1.12).steering(VEHICLES.truck.seats[0].at);
}

function wheelShape(radius: number, width: number, flat = false): ModelBuilder {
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
  for (const g of b.plain) g.rotateZ(Math.PI / 2);
  return b;
}

/** A car with doors and a roof, or with an open bed behind the cab. Its measures come from what drives. */
function closedCar(spec: VehicleSpec, bed: boolean): ModelBuilder {
  const b = new ModelBuilder();
  const { hull: { at, half }, seats, windows, top } = spec;
  const [front, rear, deck, low] = [at.z - half.z, at.z + half.z, at.y + half.y, at.y - half.y];
  const roof = top[0].y;
  const screen = windows[0].at.z;
  const cabEnd = bed ? seats[0].at.z + 0.55 : rear - 0.25;
  const wide = half.x * 2;
  b.box([0, low + 0.08, at.z], [wide * 0.9, 0.12, half.z * 1.94], STEEL);
  b.bonnet([0, at.y + 0.02, (front + screen) / 2], [wide * 0.92, half.y * 1.8, screen - front - 0.1]);
  b.box([0, at.y - 0.06, front + 0.04], [wide * 0.8, half.y, 0.05], DARK).lamp(half.x * 0.68, at.y + 0.04, front, 0.09);
  b.box([0, low + 0.1, front - 0.02], [wide, 0.14, 0.12], STEEL).box([0, low + 0.1, rear], [wide, 0.14, 0.12], STEEL);
  // Doors and sides up to the windows, then posts and a roof, so people inside can be seen.
  b.pair([half.x - 0.04, at.y + 0.04, (screen + rear) / 2], [0.07, half.y * 1.9, rear - screen - 0.06]);
  b.box([0, at.y + 0.04, rear - 0.05], [wide - 0.06, half.y * 1.9, 0.06]);
  b.box([0, at.y + 0.12, screen - 0.04], [wide - 0.1, half.y * 1.6, 0.08]);
  const posts = bed ? [cabEnd] : [(screen + cabEnd) / 2 + 0.15, cabEnd];
  for (const z of posts) b.pair([half.x * 0.86, (deck + roof) / 2, z], [0.07, roof - deck, 0.09]);
  const { tilt } = windows[0];
  const lean = Math.tan(tilt) * (roof - deck);
  b.pair([half.x * 0.86, (deck + roof) / 2, screen], [0.06, (roof - deck) / Math.cos(tilt), 0.06], FADED, tilt);
  b.box([0, (deck + roof) / 2, screen], [0.04, (roof - deck) / Math.cos(tilt), 0.04], FADED, tilt);
  b.box([0, roof, (screen + lean / 2 + cabEnd) / 2], [wide * 0.9, 0.06, cabEnd - screen - lean / 2 + 0.1]);
  if (bed) {
    b.box([0, (low + roof) / 2 + 0.1, cabEnd], [wide * 0.88, roof - low - 0.3, 0.06]);
    b.box([0, low + 0.24, (cabEnd + rear) / 2], [wide - 0.1, 0.06, rear - cabEnd - 0.1], FADED);
  }
  for (const s of bed ? seats.slice(0, 2) : seats) {
    b.box([s.at.x, s.at.y + 0.22, s.at.z], [0.48, 0.14, 0.46], CANVAS).box([s.at.x, s.at.y + 0.54, s.at.z + 0.27], [0.46, 0.5, 0.08], CANVAS, 0.12);
  }
  return b.steering(seats[0].at);
}

/** Hull and tracks of an armoured vehicle. Its turret and gun move by themselves. */
function trackedHull({ hull: { half, at }, axles, ride }: VehicleSpec): ModelBuilder {
  const b = new ModelBuilder();
  const deck = at.y + half.y;
  const track = 0.52;
  const inner = (half.x - track) * 2;
  const tall = 0.95;
  b.box([0, at.y - 0.05, 0.1], [inner, half.y * 2 - 0.1, half.z * 1.8]);
  // The upper hull reaches over the tracks and slopes down to the nose.
  const upper = Math.max(0.3, deck - (tall - ride));
  b.box([0, deck - upper / 2, half.z * 0.18], [half.x * 2, upper, half.z * 1.64]);
  b.bonnet([0, deck - upper / 2, -half.z * 0.82], [half.x * 2, upper, half.z * 0.36]);
  b.lamp(half.x * 0.7, deck - upper * 0.7, -half.z, 0.09);
  b.box([0, deck + 0.03, half.z * 0.66], [half.x * 1.2, 0.06, half.z * 0.5], FADED);
  const x = half.x - track / 2;
  b.pair([x, tall - ride - 0.05, 0], [track, 0.09, half.z * 1.8], DARK).pair([x, 0.05 - ride, 0], [track, 0.09, half.z * 1.5], DARK);
  for (const end of [-1, 1]) b.pair([x, 0.45 - ride, end * half.z * 0.83], [track, 0.09, 0.9], DARK, -end * 1.05);
  const n = axles.length + 2;
  for (let i = 0; i < n; i++) {
    const z = half.z * 1.4 * (i / (n - 1) - 0.5);
    for (const side of [-x, x]) {
      b.add(new THREE.CylinderGeometry(0.34, 0.34, track * 0.9, 12).rotateZ(Math.PI / 2), [side, 0.4 - ride, z], 0x3b3a2c);
      b.add(new THREE.CylinderGeometry(0.14, 0.14, track * 0.96, 8).rotateZ(Math.PI / 2), [side, 0.4 - ride, z], STEEL);
    }
  }
  return b;
}

/** Around the middle of the turret, at the height of the barrel. */
function turretShape({ hull: { half, at }, armour }: VehicleSpec, turret: Turret): ModelBuilder {
  const b = new ModelBuilder();
  const box = armour[1];
  const low = at.y + half.y - turret.at.y;
  const high = box.at.y + box.half.y - turret.at.y;
  const g = new THREE.CylinderGeometry(box.half.x * 0.78, box.half.x * 1.05, high - low, 8).scale(1, 1, 1.18);
  b.add(g, [0, (low + high) / 2, 0.1], PAINT);
  b.add(new THREE.CylinderGeometry(0.28, 0.3, 0.12, 10), [box.half.x * 0.36, high + 0.05, 0.25], FADED);
  return b.box([0, 0, -box.half.x], [0.6, Math.min(0.42, high - low), 0.5], FADED);
}

/** Around the same place, pointing ahead. */
function barrel({ reach, blast }: Turret): ModelBuilder {
  const r = blast ? 0.075 : 0.045;
  return new ModelBuilder()
    .add(new THREE.CylinderGeometry(r, r, reach - 0.3, 10), [0, 0, -reach / 2 - 0.15], 0x55523f, Math.PI / 2)
    .add(new THREE.CylinderGeometry(r * 1.6, r * 1.6, 0.36, 10), [0, 0, -reach + 0.18], STEEL, Math.PI / 2);
}

/** Part of a vehicle that moves by itself, with a group for each of its materials. */
export interface Piece {
  geometry: THREE.BufferGeometry;
  materials: THREE.Material[];
}

export interface VehicleModel {
  body: Piece;
  wheel: Piece;
  flat: Piece;
  turret: Piece | null;
  gun: Piece | null;
}

let materials: THREE.Material[] | null = null;
const piece = ({ painted, plain }: ModelBuilder): Piece => {
  materials ??= [new THREE.MeshLambertMaterial({ map: vehiclePaint(), vertexColors: true }), new THREE.MeshLambertMaterial({ vertexColors: true })];
  const groups = [painted, plain].flatMap((list, i) => (list.length > 0 ? [{ geometry: mergeGeometries(list), material: materials![i] }] : []));
  return { geometry: mergeGeometries(groups.map((g) => g.geometry), true), materials: groups.map((g) => g.material) };
};

function build(kind: VehicleKind): VehicleModel {
  const spec = VEHICLES[kind];
  const { wheelRadius, wheelWidth, turret } = spec;
  const body = kind === "jeep" ? jeepModel() : kind === "truck" ? truckModel() : turret ? trackedHull(spec) : closedCar(spec, kind === "pickup");
  return {
    body: piece(body),
    wheel: piece(wheelShape(wheelRadius, wheelWidth)),
    flat: piece(wheelShape(wheelRadius, wheelWidth, true)),
    turret: turret && piece(turretShape(spec, turret)),
    gun: turret && piece(barrel(turret)),
  };
}

const models = new Map<VehicleKind, VehicleModel>();
/** The game's own look for a vehicle. */
export function vehicleModel(kind: VehicleKind): VehicleModel {
  const model = models.get(kind) ?? build(kind);
  models.set(kind, model);
  return model;
}
