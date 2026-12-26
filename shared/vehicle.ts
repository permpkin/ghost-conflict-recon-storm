import type { CoverSolid } from "./cover";
import type { Gun } from "./kits";
import { type Level, LEVEL_STEP } from "./level";
import { type Box, type GameMap, terrainHeight, waterDepth } from "./map";
import { clamp, type Vec3 } from "./math";
import { headingOf, type Quat, rotate, spin, unrotate, yawQuat } from "./quat";
import { BODY_RADIUS, DT } from "./soldier";
import { solidsAround } from "./solids";
import { surfaceAt, WHEEL_DRAG } from "./surface";

/** Saved maps and snapshots go by this order, so add new ones at the end. */
export const VEHICLE_KINDS = ["jeep", "truck", "humvee", "uaz", "pickup", "bmp", "bradley", "t62", "t72", "t80", "m1"] as const;
export type VehicleKind = (typeof VEHICLE_KINDS)[number];

/** Box in vehicle space: centre plus half extents. */
export interface Hull {
  at: Vec3;
  half: Vec3;
}

export interface Seat {
  name: string;
  /** Floor under the rider. Vehicle space has its origin at the centre of mass and faces -Z. */
  at: Vec3;
  /** Direction the seat faces, relative to the vehicle. */
  yaw: number;
}

/** A pane of glass, upright in the XY plane until turned by `yaw` and then leaned back by `tilt`. */
export interface Window {
  at: Vec3;
  width: number;
  height: number;
  yaw: number;
  tilt: number;
}

/** The gun of an armoured vehicle. It turns all the way round, and whoever has that seat aims it. */
export interface Turret {
  seat: number;
  label: string;
  /** Middle of the turret, at the height of the barrel. */
  at: Vec3;
  /** How far ahead of that the barrel ends. */
  reach: number;
  pitch: readonly [number, number];
  /** Seconds between shots. */
  interval: number;
  gun: Gun;
  /** Shells go off where they land. */
  blast?: { radius: number; power: number; damage: number };
}

/** What someone in a seat can do from there. */
export interface Duty {
  driving: boolean;
  /** Behind armour, where nothing reaches them until the vehicle goes up. */
  shut: boolean;
  turret: Turret | null;
}

export interface VehicleSpec {
  name: string;
  /** Its name in the middle of a sentence. */
  called: string;
  /** How it moves and sounds. Tracks turn on the spot, and can't be popped. */
  type: "car" | "truck" | "tracks";
  /** Share of the damage of bullets that gets through its plates. Shells ignore them. */
  plating: number;
  turret: Turret | null;
  mass: number;
  hp: number;
  /** Height of the centre of mass above flat ground at rest. */
  ride: number;
  wheelRadius: number;
  wheelWidth: number;
  /** Suspension frequency in Hz. Lower is softer. */
  spring: number;
  grip: number;
  /** Newtons at low speed, and watts once moving. */
  force: number;
  power: number;
  topSpeed: number;
  reverseSpeed: number;
  brake: number;
  /** Furthest turn of the front wheels, or with tracks how fast it turns, in radians a second. */
  maxSteer: number;
  axles: { z: number; x: number; steers: boolean; handbrake: boolean }[];
  hull: Hull;
  /** Highest points, which it rests on when overturned. */
  top: Vec3[];
  /** Parts that stop bullets. */
  armour: Hull[];
  /** Glass, which never stops a bullet but breaks when one crosses it. */
  windows: Window[];
  /** The first seat drives. */
  seats: Seat[];
}

const vec = (x: number, y: number, z: number): Vec3 => ({ x, y, z });
const hull = (at: Vec3, half: Vec3): Hull => ({ at, half });
const corners4 = (x: number, y: number, front: number, back: number) => [
  vec(-x, y, front),
  vec(x, y, front),
  vec(-x, y, back),
  vec(x, y, back),
];

const mirrored = (x: number, y: number, z: number): Vec3[] => [vec(-x, y, z), vec(x, y, z)];
const seat = (name: string, x: number, y: number, z: number, yaw = 0): Seat => ({ name, at: vec(x, y, z), yaw });
const seatRow = (name: string, x: number, y: number, z: number): Seat[] => [seat(`${name} left`, -x, y, z), seat(`${name} right`, x, y, z)];
const windscreen = (x: number, y: number, z: number, width: number, height: number, tilt: number): Window[] =>
  mirrored(x, y, z).map((at) => ({ at, width, height, yaw: 0, tilt }));

const CAR = { type: "car", plating: 1, turret: null } as const;

interface Armoured {
  name: string;
  mass: number;
  hp: number;
  plating: number;
  topSpeed: number;
  /** Half the width and length, and how high the deck and the roof of the turret are above the ground. */
  half: { x: number; z: number };
  deck: number;
  roof: number;
  /** The turret, measured from the ground. */
  turret: Omit<Turret, "seat">;
  /** People who ride along in the back. */
  carries: number;
}

/** Height of the centre of mass of everything on tracks. */
const TRACK_RIDE = 0.95;
/** Hulls start this far above the ground, so the tracks climb what the nose would hit. */
const BELLY = 0.55;

function armoured({ name, mass, hp, plating, topSpeed, half, deck, roof, turret, carries }: Armoured): VehicleSpec {
  const h = (y: number) => y - TRACK_RIDE;
  const middle = turret.at;
  const wide = half.x * 0.62;
  return {
    name, called: name, type: "tracks", mass, hp, plating, topSpeed,
    ride: TRACK_RIDE,
    wheelRadius: 0.35,
    wheelWidth: 0.5,
    spring: 1.6,
    grip: 1,
    force: mass * 5,
    power: mass * 28,
    reverseSpeed: 4.5,
    brake: mass * 8,
    maxSteer: 0.9,
    axles: [-0.8, -0.27, 0.27, 0.8].map((z) => ({ z: z * half.z, x: half.x - 0.3, steers: false, handbrake: true })),
    hull: hull(vec(0, h((deck + BELLY) / 2), 0), vec(half.x, (deck - BELLY) / 2, half.z)),
    top: corners4(wide, h(roof), middle.z - wide, middle.z + wide),
    armour: [
      hull(vec(0, h((deck + 0.15) / 2), 0), vec(half.x, (deck - 0.15) / 2, half.z)),
      hull(vec(middle.x, h((deck + roof) / 2), middle.z), vec(wide, (roof - deck) / 2, wide * 1.2)),
    ],
    windows: [],
    turret: { ...turret, seat: 1, at: vec(middle.x, h(middle.y), middle.z) },
    seats: [
      seat("driver", -half.x * 0.35, h(0.5), -half.z * 0.5),
      // Looks out over the roof, as if through a sight.
      seat("gunner", middle.x, h(roof) - 0.75, middle.z),
      ...Array.from({ length: carries / 2 }, (_, i) => seatRow(["back", "middle", "forward"][i], half.x * 0.4, h(0.5), half.z * (0.75 - i * 0.22))).flat(),
    ],
  };
}

/** A tank's main gun. */
const CANNON = {
  label: "main gun",
  interval: 5,
  pitch: [-0.12, 0.35],
  gun: { damage: 1500, calibre: "120mm", minSpread: 0.002, maxSpread: 0.012, kick: 0.01, settle: 0.02, aimFov: 28, pierces: true },
  blast: { radius: 6, power: 1000, damage: 150 },
} as const satisfies Partial<Turret>;

export const VEHICLES: Record<VehicleKind, VehicleSpec> = {
  jeep: {
    ...CAR,
    name: "Jeep",
    called: "jeep",
    mass: 1150,
    hp: 700,
    ride: 0.62,
    wheelRadius: 0.36,
    wheelWidth: 0.22,
    spring: 1.7,
    grip: 1.05,
    force: 7600,
    power: 62_000,
    topSpeed: 18,
    reverseSpeed: 6,
    brake: 12_000,
    maxSteer: 0.58,
    axles: [
      { z: -1.12, x: 0.68, steers: true, handbrake: false },
      { z: 1.08, x: 0.68, steers: false, handbrake: true },
    ],
    hull: hull(vec(0, 0.04, 0), vec(0.82, 0.4, 1.75)),
    top: corners4(0.6, 1.05, -0.45, 0.62),
    armour: [hull(vec(0, 0.1, -1.15), vec(0.7, 0.3, 0.6)), hull(vec(0, -0.04, 0.55), vec(0.78, 0.3, 1.18))],
    windows: [-0.34, 0.34].map((x) => ({ at: vec(x, 0.7, -0.455), width: 0.62, height: 0.56, yaw: 0, tilt: 0.12 })),
    seats: [
      { name: "driver", at: vec(-0.38, -0.2, 0.2), yaw: 0 },
      { name: "front", at: vec(0.38, -0.2, 0.2), yaw: 0 },
      { name: "back left", at: vec(-0.38, -0.14, 1.2), yaw: 0 },
      { name: "back right", at: vec(0.38, -0.14, 1.2), yaw: 0 },
    ],
  },
  truck: {
    ...CAR,
    name: "Truck",
    called: "truck",
    type: "truck",
    mass: 3900,
    hp: 1300,
    ride: 1.0,
    wheelRadius: 0.48,
    wheelWidth: 0.34,
    spring: 1.6,
    grip: 0.95,
    force: 21_000,
    power: 125_000,
    topSpeed: 13,
    reverseSpeed: 4.5,
    brake: 36_000,
    maxSteer: 0.55,
    axles: [
      { z: -2.05, x: 0.96, steers: true, handbrake: false },
      { z: 1.35, x: 0.96, steers: false, handbrake: true },
      { z: 2.35, x: 0.96, steers: false, handbrake: true },
    ],
    hull: hull(vec(0, 0.12, 0.2), vec(1.25, 0.6, 3.05)),
    top: [...corners4(0.9, 1.35, -1.2, -0.2), ...corners4(1.2, 1.0, 0.1, 3.1)],
    armour: [
      hull(vec(0, 0.2, -2.05), vec(0.72, 0.5, 0.78)),
      hull(vec(0, 0.02, -0.7), vec(1.02, 0.42, 0.62)),
      hull(vec(0, 0.2, 1.6), vec(1.24, 0.45, 1.6)),
    ],
    windows: [
      ...[-0.47, 0.47].map((x) => ({ at: vec(x, 0.99, -1.24), width: 0.88, height: 0.62, yaw: 0, tilt: 0.1 })),
      ...[-1, 1].map((x) => ({ at: vec(x, 0.64, -0.78), width: 0.86, height: 0.48, yaw: Math.PI / 2, tilt: 0 })),
    ],
    seats: [
      { name: "driver", at: vec(-0.5, 0, -0.8), yaw: 0 },
      { name: "front", at: vec(0.5, 0, -0.8), yaw: 0 },
      ...(["back", "middle", "forward"] as const).flatMap((row, i): Seat[] => [
        { name: `${row} left`, at: vec(-0.76, 0.12, 2.55 - i * 0.95), yaw: -Math.PI / 2 },
        { name: `${row} right`, at: vec(0.76, 0.12, 2.55 - i * 0.95), yaw: Math.PI / 2 },
      ]),
    ],
  },
  humvee: {
    ...CAR,
    name: "Humvee",
    called: "Humvee",
    mass: 2400,
    hp: 1100,
    plating: 0.7,
    ride: 0.75,
    wheelRadius: 0.41,
    wheelWidth: 0.36,
    spring: 1.7,
    grip: 1.05,
    force: 14_500,
    power: 115_000,
    topSpeed: 17,
    reverseSpeed: 6,
    brake: 25_000,
    maxSteer: 0.55,
    axles: [
      { z: -1.63, x: 0.95, steers: true, handbrake: false },
      { z: 1.6, x: 0.95, steers: false, handbrake: true },
    ],
    hull: hull(vec(0, 0, 0.13), vec(1.08, 0.34, 2.28)),
    top: corners4(0.85, 1.03, -0.6, 0.9),
    armour: [hull(vec(0, 0.02, -1.45), vec(1.05, 0.33, 0.7)), hull(vec(0, 0.02, 0.82), vec(1.08, 0.36, 1.58))],
    windows: windscreen(0.5, 0.71, -0.75, 0.94, 0.4, 0.1),
    seats: [seat("driver", -0.52, -0.3, -0.05), seat("front", 0.52, -0.3, -0.05), ...seatRow("back", 0.52, -0.3, 0.8)],
  },
  uaz: {
    ...CAR,
    name: "UAZ",
    called: "UAZ",
    mass: 1650,
    hp: 750,
    ride: 0.68,
    wheelRadius: 0.41,
    wheelWidth: 0.2,
    spring: 1.7,
    grip: 1.05,
    force: 10_000,
    power: 72_000,
    topSpeed: 17,
    reverseSpeed: 6,
    brake: 17_000,
    maxSteer: 0.58,
    axles: [
      { z: -1.1, x: 0.8, steers: true, handbrake: false },
      { z: 1.1, x: 0.8, steers: false, handbrake: true },
    ],
    hull: hull(vec(0, 0.02, 0.15), vec(0.9, 0.33, 1.93)),
    top: corners4(0.7, 1.3, -0.3, 0.3),
    armour: [hull(vec(0, 0.08, -1.1), vec(0.86, 0.36, 0.65)), hull(vec(0, 0.02, 0.8), vec(0.9, 0.34, 1.27))],
    windows: windscreen(0.36, 0.86, -0.32, 0.68, 0.5, 0.2),
    seats: [seat("driver", -0.4, -0.16, 0.2), seat("front", 0.4, -0.16, 0.2), ...seatRow("back", 0.4, -0.12, 1.15)],
  },
  pickup: {
    ...CAR,
    name: "Pickup",
    called: "pickup",
    mass: 1700,
    hp: 700,
    ride: 0.66,
    wheelRadius: 0.32,
    wheelWidth: 0.24,
    spring: 1.7,
    grip: 1.05,
    force: 11_000,
    power: 95_000,
    topSpeed: 19,
    reverseSpeed: 6,
    brake: 18_000,
    maxSteer: 0.56,
    axles: [
      { z: -1.24, x: 0.71, steers: true, handbrake: false },
      { z: 1.35, x: 0.71, steers: false, handbrake: true },
    ],
    hull: hull(vec(0, -0.02, 0.1), vec(0.85, 0.3, 2.35)),
    top: corners4(0.72, 1, -0.45, 0.35),
    armour: [hull(vec(0, -0.02, -1.45), vec(0.83, 0.3, 0.75)), hull(vec(0, -0.02, 0.87), vec(0.85, 0.3, 1.57))],
    windows: windscreen(0.36, 0.66, -0.55, 0.68, 0.46, 0.5),
    seats: [seat("driver", -0.36, -0.42, -0.05), seat("front", 0.36, -0.42, -0.05), ...seatRow("bed", 0.42, -0.1, 1.45)],
  },
  bmp: armoured({
    name: "BMP", mass: 13_000, hp: 1300, plating: 0.15, topSpeed: 14, half: { x: 1.47, z: 3.36 }, deck: 1.6, roof: 2.2, carries: 6,
    turret: { ...CANNON, label: "cannon", interval: 4, at: vec(0, 1.83, 0.57), reach: 2.5, gun: { ...CANNON.gun, damage: 700 }, blast: { radius: 4.5, power: 600, damage: 110 } },
  }),
  bradley: armoured({
    name: "Bradley", mass: 22_000, hp: 1600, plating: 0.12, topSpeed: 14, half: { x: 1.6, z: 3.3 }, deck: 2, roof: 2.75, carries: 6,
    turret: {
      label: "autocannon", at: vec(-0.16, 2.43, 0.53), reach: 3.2, interval: 0.3, pitch: CANNON.pitch,
      gun: { damage: 110, calibre: "30mm", minSpread: 0.004, maxSpread: 0.02, kick: 0.003, settle: 0.02, aimFov: 32, pierces: true },
    },
  }),
  t62: armoured({
    name: "T-62", mass: 36_000, hp: 2100, plating: 0.05, topSpeed: 11, half: { x: 1.62, z: 3.3 }, deck: 1.5, roof: 2.25, carries: 0,
    turret: { ...CANNON, interval: 5.5, at: vec(0, 1.79, -0.16), reach: 5.8 },
  }),
  t72: armoured({
    name: "T-72", mass: 41_000, hp: 2400, plating: 0.05, topSpeed: 12, half: { x: 1.8, z: 3.5 }, deck: 1.4, roof: 2.15, carries: 0,
    turret: { ...CANNON, at: vec(0, 1.74, 0.31), reach: 6.2 },
  }),
  t80: armoured({
    name: "T-80", mass: 44_000, hp: 2500, plating: 0.05, topSpeed: 13, half: { x: 1.74, z: 3.58 }, deck: 1.5, roof: 2.2, carries: 0,
    turret: { ...CANNON, at: vec(0, 1.74, 0.47), reach: 6.6 },
  }),
  m1: armoured({
    name: "M1 Abrams", mass: 57_000, hp: 2800, plating: 0.05, topSpeed: 13, half: { x: 1.84, z: 3.95 }, deck: 1.4, roof: 2.35, carries: 0,
    turret: { ...CANNON, at: vec(0, 1.77, -0.57), reach: 4.9 },
  }),
};

export const dutyOf = (kind: VehicleKind, seat: number): Duty => {
  const { type, turret } = VEHICLES[kind];
  return { driving: seat === 0, shut: type === "tracks", turret: turret?.seat === seat ? turret : null };
};

/** Room a driver keeps to either side of its middle: half its width and some slack. */
export const roomFor = (kind: VehicleKind) => (VEHICLES[kind].type === "tracks" ? 2.3 : 1.6);

export interface Pose {
  x: number;
  y: number;
  z: number;
  q: Quat;
}

/** Everything the driver's client needs to carry on the simulation by itself. */
export interface VehicleState extends Pose {
  /** Velocity and angular velocity, both in world space. */
  v: Vec3;
  w: Vec3;
  /** Front wheel angle. Positive steers right. */
  steer: number;
  /** Popped tyres, one bit per wheel: axle by axle from the front, left then right. */
  flats: number;
}

export interface Drive {
  throttle: number;
  /** -1 left to 1 right. */
  steer: number;
  handbrake: boolean;
}

/** Decides whether a hull smashes through a solid, and what that costs in m/s. */
export type Ram = (box: Box, at: Vec3, velocity: Vec3, mass: number) => { broke: boolean; loss: number };

export const PARKED: Drive = { throttle: 0, steer: 0, handbrake: true };

/** `floor` says which floor, where a level has several above each other. */
export function createVehicle(map: GameMap, kind: VehicleKind, x: number, z: number, yaw: number, floor?: number): VehicleState {
  const y = terrainHeight(map, x, z, floor) + VEHICLES[kind].ride;
  return { x, y, z, q: yawQuat(yaw), v: vec(0, 0, 0), w: vec(0, 0, 0), steer: 0, flats: 0 };
}

export const cloneVehicle = (s: VehicleState): VehicleState => ({
  ...s,
  q: { ...s.q },
  v: { ...s.v },
  w: { ...s.w },
});

export function toWorld(p: Pose, local: Vec3): Vec3 {
  const r = rotate(p.q, local);
  return vec(p.x + r.x, p.y + r.y, p.z + r.z);
}

const toLocal = (p: Pose, at: Vec3): Vec3 => unrotate(p.q, vec(at.x - p.x, at.y - p.y, at.z - p.z));

// -- Rigid body ---------------------------------------------------------------

const GRAVITY = 13;
const SUBSTEPS = 2;
const H = DT / SUBSTEPS;
const DAMPING = 0.4;
const BUMP_STOP = 0.26;

const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: Vec3, b: Vec3): Vec3 =>
  vec(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
const plus = (a: Vec3, b: Vec3, k = 1): Vec3 => vec(a.x + b.x * k, a.y + b.y * k, a.z + b.z * k);
const unit = (a: Vec3): Vec3 => {
  const len = Math.hypot(a.x, a.y, a.z) || 1;
  return vec(a.x / len, a.y / len, a.z / len);
};

/** Angular response to a torque, treating the hull as a solid box. */
function invInertia(s: Pose, spec: VehicleSpec, torque: Vec3): Vec3 {
  const { x, y, z } = spec.hull.half;
  const k = 3 / spec.mass;
  const t = unrotate(s.q, torque);
  return rotate(s.q, vec((t.x * k) / (y * y + z * z), (t.y * k) / (x * x + z * z), (t.z * k) / (x * x + y * y)));
}

function push(s: VehicleState, spec: VehicleSpec, r: Vec3, impulse: Vec3): void {
  s.v = plus(s.v, impulse, 1 / spec.mass);
  s.w = plus(s.w, invInertia(s, spec, cross(r, impulse)));
}

/** Knock a vehicle at a world point. */
export function applyImpulse(s: VehicleState, kind: VehicleKind, at: Vec3, impulse: Vec3): void {
  push(s, VEHICLES[kind], vec(at.x - s.x, at.y - s.y, at.z - s.z), impulse);
}

export const velocityAt = (s: VehicleState, r: Vec3): Vec3 => plus(s.v, cross(s.w, r));

/** Mass felt when pushing at offset `r` along `n`. */
const pushMass = (s: Pose, spec: VehicleSpec, r: Vec3, n: Vec3): number =>
  1 / (1 / spec.mass + dot(cross(invInertia(s, spec, cross(r, n)), r), n));

/** Floors of a level that are further above a point than this are overhead, not underneath. */
const OVERHEAD = 1;

/** Height of the ground under or just above a point. */
function groundAt(map: GameMap, x: number, y: number, z: number): number {
  if (!map.level) return terrainHeight(map, x, z);
  const floor = map.level.floorAt(x, z, y);
  return floor && floor.y < y + OVERHEAD ? floor.y : map.level.bottom;
}

function groundNormal(map: GameMap, x: number, y: number, z: number): Vec3 {
  if (map.level) {
    const floor = map.level.floorAt(x, z, y);
    const n = floor ? map.level.normal(floor.triangle) : vec(0, 1, 0);
    return n.y < 0 ? vec(-n.x, -n.y, -n.z) : n;
  }
  const e = 0.4;
  return unit(
    vec(
      terrainHeight(map, x - e, z) - terrainHeight(map, x + e, z),
      2 * e,
      terrainHeight(map, x, z - e) - terrainHeight(map, x, z + e),
    ),
  );
}

/** Stop motion into a surface and rub along it. Returns the closing speed. */
function bounce(s: VehicleState, spec: VehicleSpec, r: Vec3, n: Vec3, friction: number): number {
  const v = velocityAt(s, r);
  const closing = -dot(v, n);
  if (closing <= 0) return 0;
  const j = closing * 1.15 * pushMass(s, spec, r, n);
  push(s, spec, r, vec(n.x * j, n.y * j, n.z * j));
  const slide = plus(v, n, closing);
  const speed = Math.hypot(slide.x, slide.y, slide.z);
  if (speed > 1e-3) {
    const t = vec(-slide.x / speed, -slide.y / speed, -slide.z / speed);
    const k = Math.min(friction * j, speed * pushMass(s, spec, r, t));
    push(s, spec, r, vec(t.x * k, t.y * k, t.z * k));
  }
  return closing;
}

/**
 * Advance one tick. The server and the driver's client both run this, so driving feels immediate.
 * Returns the hardest knock taken against scenery, in m/s.
 */
export function stepVehicle(map: GameMap, s: VehicleState, kind: VehicleKind, drive: Drive, ram?: Ram): number {
  const spec = VEHICLES[kind];
  let knock = 0;
  const surface = surfaceAt(map, s.x, s.z, s.y);
  const soft = (surface && WHEEL_DRAG[surface]) ?? 0;
  for (let i = 0; i < SUBSTEPS; i++) {
    s.v.y -= GRAVITY * H;
    stepWheels(map, s, spec, drive);
    const drag = 1 - (0.04 + soft + 1.6 * Math.min(2, waterDepth(map, s.x, s.z))) * H;
    s.v = vec(s.v.x * drag, s.v.y, s.v.z * drag);
    const calm = 1 - 0.5 * H;
    s.w = vec(s.w.x * calm, s.w.y * calm, s.w.z * calm);
    knock = Math.max(knock, hitTerrain(map, s, spec), hitProps(map, s, spec, ram), map.level ? hitWalls(map.level, s, spec) : 0);
    s.x += s.v.x * H;
    s.y += s.v.y * H;
    s.z += s.v.z * H;
    spin(s.q, s.w, H);
  }
  const edge = map.size / 2 - 6;
  for (const k of ["x", "z"] as const) {
    if (Math.abs(s[k]) <= edge) continue;
    s[k] = clamp(s[k], -edge, edge);
    s.v[k] = 0;
  }
  return knock;
}

/** How far each wheel's spring is pressed from full droop, 0 when airborne. */
export function wheelPress(map: GameMap, p: Pose, spec: VehicleSpec, x: number, z: number, flat = false): number {
  const up = rotate(p.q, vec(0, 1, 0));
  if (up.y < 0.25) return 0;
  const tip = toWorld(p, vec(x, -spec.ride - sag(spec) + (flat ? flatDrop(spec) : 0), z));
  return Math.max(0, (groundAt(map, tip.x, tip.y, tip.z) - tip.y) / up.y);
}

/** Spring compression under the vehicle's own weight. */
export const sag = (spec: VehicleSpec) => GRAVITY / (2 * Math.PI * spec.spring) ** 2;

/** How much closer to the ground a wheel sits without its tyre pressure. */
export const flatDrop = (spec: VehicleSpec) => spec.wheelRadius * 0.28;

export const isFlat = (flats: number, wheel: number) => ((flats >> wheel) & 1) === 1;
export const wheelCount = (spec: VehicleSpec) => spec.axles.length * 2;

export function countFlats(flats: number): number {
  let n = 0;
  for (let bits = flats; bits !== 0; bits >>= 1) n += bits & 1;
  return n;
}

/** Steering error from flat tyres, toward the side that has more of them. */
function flatPull(spec: VehicleSpec, flats: number): number {
  let pull = 0;
  spec.axles.forEach((axle, i) => {
    const weight = axle.steers ? 0.055 : 0.02;
    if (isFlat(flats, i * 2)) pull -= weight;
    if (isFlat(flats, i * 2 + 1)) pull += weight;
  });
  return pull;
}

function stepWheels(map: GameMap, s: VehicleState, spec: VehicleSpec, drive: Drive): void {
  const wheels = spec.axles.length * 2;
  const share = spec.mass / wheels;
  const omega = 2 * Math.PI * spec.spring;
  const forwardSpeed = -unrotate(s.q, s.v).z;

  // Steering narrows with speed, so a keyboard's full lock doesn't throw the vehicle over.
  const lock = spec.maxSteer / (1 + Math.max(0, Math.abs(forwardSpeed) - 3) * 0.16);
  s.steer += clamp(clamp(drive.steer, -1, 1) * lock - s.steer, -2.6 * H, 2.6 * H);

  const { throttle } = drive;
  let engine = 0;
  let brake = 0;
  if (throttle * forwardSpeed < 0 && Math.abs(forwardSpeed) > 0.6) {
    brake = spec.brake * Math.abs(throttle);
  } else if (throttle !== 0) {
    const lame = 1 - (0.5 * countFlats(s.flats)) / wheels;
    const limit = (throttle > 0 ? spec.topSpeed : spec.reverseSpeed) * lame;
    const pull = Math.min(spec.force, spec.power / Math.max(1, Math.abs(forwardSpeed)));
    engine = throttle * pull * clamp((limit - Math.abs(forwardSpeed)) / 2, 0, 1);
  } else {
    // Engine braking, then hold once nearly stopped.
    brake = Math.abs(forwardSpeed) < 0.8 ? spec.brake : spec.mass * 1.1;
  }

  const up = rotate(s.q, vec(0, 1, 0));
  // Work out every wheel before moving anything, so wheel order can't nudge a parked vehicle.
  const pushes: [Vec3, Vec3][] = [];
  const wander = s.flats === 0 ? 0 : flatPull(spec, s.flats) * Math.min(1, Math.abs(forwardSpeed) / 3);
  const tracked = spec.type === "tracks";
  const turning = tracked ? dot(s.w, up) : 0;
  for (const [i, axle] of spec.axles.entries()) {
    for (const end of [0, 1]) {
      const x = end === 0 ? -axle.x : axle.x;
      const flat = isFlat(s.flats, i * 2 + end);
      const press = wheelPress(map, s, spec, x, axle.z, flat);
      if (press === 0) continue;
      const r = rotate(s.q, vec(x, -spec.ride - sag(spec) + (flat ? flatDrop(spec) : 0) + press, axle.z));
      const n = groundNormal(map, s.x + r.x, s.y + r.y, s.z + r.z);
      let v = velocityAt(s, r);
      const stop = Math.max(0, press - BUMP_STOP) * 5;
      const load = share * (omega * omega * (press + stop) - 2 * DAMPING * omega * dot(v, n));
      if (load <= 0) continue;

      const a = axle.steers ? s.steer + wander : 0;
      let ahead = rotate(s.q, vec(Math.sin(a), 0, -Math.cos(a)));
      ahead = unit(plus(ahead, n, -dot(ahead, n)));
      const side = cross(ahead, n);
      // Tracks slip sideways as they turn, so only the rest of the motion meets their grip.
      if (tracked) v = plus(v, cross(up, r), -turning);
      const rolling = dot(v, ahead);
      const locked = drive.handbrake && axle.handbrake;
      const stopping = (share * rolling) / H;
      // A flat tyre drags along the ground.
      const limit = locked ? Infinity : brake / wheels + (flat ? load * 0.22 : 0);
      let along = (locked ? 0 : engine / wheels) - clamp(stopping, -limit, limit);
      let across = (-dot(v, side) * share * 0.8) / H;
      // Each tyre has one budget of grip, shared between driving, braking and cornering.
      const grip = spec.grip * load * (locked ? 0.6 : 1) * (flat ? 0.5 : 1);
      const used = Math.hypot(along, across);
      if (used > grip) {
        along *= grip / used;
        across *= grip / used;
      }
      pushes.push([r, vec(n.x * load * H, n.y * load * H, n.z * load * H)]);
      // Tyre forces act part-way up toward the centre of mass, which stands in for anti-roll bars.
      const lifted = plus(r, up, spec.ride * 0.6);
      pushes.push([lifted, plus(vec(ahead.x * along * H, ahead.y * along * H, ahead.z * along * H), side, across * H)]);
    }
  }
  for (const [r, impulse] of pushes) push(s, spec, r, impulse);
  // The two tracks run at different speeds. Backing up it steers like a car, so the same keys lead the same way.
  if (tracked && pushes.length > wheels) s.w = plus(s.w, up, ((forwardSpeed < -0.5 ? s.steer : -s.steer) - turning) * Math.min(1, 8 * H));
}

function hitTerrain(map: GameMap, s: VehicleState, spec: VehicleSpec): number {
  const { at, half } = spec.hull;
  const points = [...spec.top];
  for (const y of [-half.y, half.y]) {
    points.push(...corners4(half.x, at.y + y, at.z - half.z, at.z + half.z));
  }
  let knock = 0;
  let lift = 0;
  for (const p of points) {
    const r = rotate(s.q, p);
    const [x, y, z] = [s.x + r.x, s.y + r.y, s.z + r.z];
    const deep = groundAt(map, x, y, z) - y;
    if (deep <= 0) continue;
    lift = Math.max(lift, deep);
    knock = Math.max(knock, bounce(s, spec, r, groundNormal(map, x, y, z), 0.6));
  }
  s.y += lift * 0.4;
  return knock;
}

/** Upright cylinders along the hull that a level's walls push back. */
const PROBES = [-1, 0, 1];

function hitWalls(level: Level, s: VehicleState, spec: VehicleSpec): number {
  const { at, half } = spec.hull;
  let knock = 0;
  for (const end of PROBES) {
    const c = toWorld(s, vec(at.x, at.y, at.z + end * (half.z - half.x)));
    const to = { x: c.x, z: c.z };
    // Wheels climb whatever people can step on to.
    const low = c.y - at.y - spec.ride + LEVEL_STEP;
    level.pushOut(to, half.x, low, Math.max(low + 0.2, c.y + half.y));
    const [dx, dz] = [to.x - c.x, to.z - c.z];
    const depth = Math.hypot(dx, dz);
    if (depth < 1e-4) continue;
    const n = vec(dx / depth, 0, dz / depth);
    knock = Math.max(knock, bounce(s, spec, vec(c.x - n.x * half.x - s.x, c.y - s.y, c.z - n.z * half.x - s.z), n, 0.35));
    s.x += dx;
    s.z += dz;
  }
  return knock;
}

// -- Box contact ----------------------------------------------------------------

interface Solid {
  c: Vec3;
  q: Quat;
  half: Vec3;
}

const UPRIGHT: Quat = { x: 0, y: 0, z: 0, w: 1 };
const solidOf = (p: Pose, h: Hull): Solid => ({ c: toWorld(p, h.at), q: p.q, half: h.half });
const axesOf = (q: Quat) => [rotate(q, vec(1, 0, 0)), rotate(q, vec(0, 1, 0)), rotate(q, vec(0, 0, 1))];

function clampInto(b: Solid, p: Vec3): Vec3 {
  const l = unrotate(b.q, plus(p, b.c, -1));
  const { half } = b;
  return plus(
    b.c,
    rotate(b.q, vec(clamp(l.x, -half.x, half.x), clamp(l.y, -half.y, half.y), clamp(l.z, -half.z, half.z))),
  );
}

/** Shallowest way to push `a` out of `b`, and a point inside both, or null when apart. */
function contact(a: Solid, b: Solid): { n: Vec3; depth: number; at: Vec3 } | null {
  const A = axesOf(a.q);
  const B = axesOf(b.q);
  const reach = (axes: Vec3[], h: Vec3, n: Vec3) =>
    h.x * Math.abs(dot(axes[0], n)) + h.y * Math.abs(dot(axes[1], n)) + h.z * Math.abs(dot(axes[2], n));
  const gap = plus(a.c, b.c, -1);
  let depth = Infinity;
  let n = A[0];
  for (const axis of [...A, ...B]) {
    const d = dot(gap, axis);
    const over = reach(A, a.half, axis) + reach(B, b.half, axis) - Math.abs(d);
    if (over <= 0) return null;
    if (over < depth) {
      depth = over;
      n = d < 0 ? vec(-axis.x, -axis.y, -axis.z) : axis;
    }
  }
  // Alternating projections settle on a shared point.
  let at = a.c;
  for (let i = 0; i < 6; i++) at = clampInto(a, clampInto(b, at));
  return { n, depth, at };
}

function hitProps(map: GameMap, s: VehicleState, spec: VehicleSpec, ram?: Ram): number {
  const reach = Math.hypot(spec.hull.half.x, spec.hull.half.z) + 0.3;
  let knock = 0;
  // Each contact can move it a little further.
  for (const b of solidsAround(map, s.x, s.z, reach + 2)) {
    if (!near(b, s, reach)) continue;
    const hit = contact(solidOf(s, spec.hull), { c: b, q: UPRIGHT, half: vec(b.hx, b.hy, b.hz) });
    if (!hit) continue;
    const r = vec(hit.at.x - s.x, hit.at.y - s.y, hit.at.z - s.z);
    const closing = -dot(velocityAt(s, r), hit.n);
    // Leaning on something slowly is never a ram.
    if (ram && closing > 1) {
      const { broke, loss } = ram(b, hit.at, vec(-hit.n.x * closing, -hit.n.y * closing, -hit.n.z * closing), spec.mass);
      if (broke) {
        const j = loss * pushMass(s, spec, r, hit.n);
        push(s, spec, r, vec(hit.n.x * j, hit.n.y * j, hit.n.z * j));
        // The list of solids has just changed. Anything else in the way is met next substep.
        return Math.max(knock, loss);
      }
    }
    knock = Math.max(knock, bounce(s, spec, r, hit.n, 0.35));
    s.x += hit.n.x * hit.depth * 0.8;
    s.y += hit.n.y * hit.depth * 0.8;
    s.z += hit.n.z * hit.depth * 0.8;
  }
  return knock;
}

const near = (b: Box, p: Pose, reach: number) =>
  Math.abs(b.x - p.x) < b.hx + reach && Math.abs(b.z - p.z) < b.hz + reach && Math.abs(b.y - p.y) < b.hy + reach;

/** Resolve a crash between two vehicles. Returns the closing speed, or 0 when apart. */
export function collideVehicles(a: VehicleState, ak: VehicleKind, b: VehicleState, bk: VehicleKind): number {
  const [as, bs] = [VEHICLES[ak], VEHICLES[bk]];
  if (Math.hypot(a.x - b.x, a.z - b.z) > as.hull.half.z + bs.hull.half.z + 1.5) return 0;
  const hit = contact(solidOf(a, as.hull), solidOf(b, bs.hull));
  if (!hit) return 0;
  const { n, at, depth } = hit;
  const ra = vec(at.x - a.x, at.y - a.y, at.z - a.z);
  const rb = vec(at.x - b.x, at.y - b.y, at.z - b.z);
  const closing = -dot(plus(velocityAt(a, ra), velocityAt(b, rb), -1), n);
  if (closing > 0) {
    const j = (closing * 1.15) / (1 / pushMass(a, as, ra, n) + 1 / pushMass(b, bs, rb, n));
    push(a, as, ra, vec(n.x * j, n.y * j, n.z * j));
    push(b, bs, rb, vec(-n.x * j, -n.y * j, -n.z * j));
  }
  const total = as.mass + bs.mass;
  for (const k of ["x", "y", "z"] as const) {
    a[k] += (n[k] * depth * bs.mass) / total;
    b[k] -= (n[k] * depth * as.mass) / total;
  }
  return Math.max(0, closing);
}

// -- Queries ---------------------------------------------------------------------

/** Quick test against the vehicle's bounding circle. */
const reaches = (o: Vec3, d: Vec3, p: Pose, spec: VehicleSpec, max: number): boolean => {
  const along = clamp((p.x - o.x) * d.x + (p.y - o.y) * d.y + (p.z - o.z) * d.z, 0, max);
  const miss = Math.hypot(o.x + d.x * along - p.x, o.y + d.y * along - p.y, o.z + d.z * along - p.z);
  return miss <= spec.hull.half.z + 1;
};

/** Distance along a ray to the vehicle's bodywork, or Infinity. */
export function rayVehicle(o: Vec3, d: Vec3, p: Pose, kind: VehicleKind, max: number): number {
  const spec = VEHICLES[kind];
  if (!reaches(o, d, p, spec, max)) return Infinity;
  const lo = toLocal(p, o);
  const ld = unrotate(p.q, d);
  let best = Infinity;
  for (const { at, half } of spec.armour) {
    let enter = 0;
    let leave = max;
    for (const k of ["x", "y", "z"] as const) {
      const offset = at[k] - lo[k];
      if (Math.abs(ld[k]) < 1e-9) {
        if (Math.abs(offset) > half[k]) leave = -1;
        continue;
      }
      const a = (offset - half[k]) / ld[k];
      const b = (offset + half[k]) / ld[k];
      enter = Math.max(enter, Math.min(a, b));
      leave = Math.min(leave, Math.max(a, b));
    }
    if (enter <= leave) best = Math.min(best, enter);
  }
  return best;
}

/** First wheel along a ray, or null. */
export function rayWheels(o: Vec3, d: Vec3, p: Pose, kind: VehicleKind, max: number): { t: number; wheel: number } | null {
  const spec = VEHICLES[kind];
  // Tracks are part of the armour.
  if (spec.type === "tracks" || !reaches(o, d, p, spec, max)) return null;
  const lo = toLocal(p, o);
  const ld = unrotate(p.q, d);
  const { wheelRadius: r, wheelWidth } = spec;
  let best: { t: number; wheel: number } | null = null;
  spec.axles.forEach((axle, i) => {
    for (const side of [0, 1]) {
      // A cylinder lying along x: inside both the round part and the two flat faces.
      const x = lo.x - (side === 0 ? -axle.x : axle.x);
      const y = lo.y - (r - spec.ride);
      const z = lo.z - axle.z;
      let enter = 0;
      let leave = best?.t ?? max;
      if (Math.abs(ld.x) < 1e-9) {
        if (Math.abs(x) > wheelWidth / 2) continue;
      } else {
        const a = (-wheelWidth / 2 - x) / ld.x;
        const b = (wheelWidth / 2 - x) / ld.x;
        enter = Math.max(enter, Math.min(a, b));
        leave = Math.min(leave, Math.max(a, b));
      }
      const a = ld.y * ld.y + ld.z * ld.z;
      const b = y * ld.y + z * ld.z;
      const c = y * y + z * z - r * r;
      if (a < 1e-9) {
        if (c > 0) continue;
      } else {
        const h = b * b - a * c;
        if (h < 0) continue;
        enter = Math.max(enter, (-b - Math.sqrt(h)) / a);
        leave = Math.min(leave, (-b + Math.sqrt(h)) / a);
      }
      if (enter <= leave) best = { t: enter, wheel: i * 2 + side };
    }
  });
  return best;
}

/** Every pane a ray crosses within `max`. */
export function rayWindows(o: Vec3, d: Vec3, p: Pose, kind: VehicleKind, max: number): { t: number; window: number }[] {
  const spec = VEHICLES[kind];
  if (!reaches(o, d, p, spec, max)) return [];
  const lo = toLocal(p, o);
  const ld = unrotate(p.q, d);
  const crossed: { t: number; window: number }[] = [];
  spec.windows.forEach(({ at, width, height, yaw, tilt }, i) => {
    const flat = (v: Vec3) => unrotate(tiltQuat(tilt), unrotate(yawQuat(yaw), v));
    const from = flat(plus(lo, at, -1));
    const dir = flat(ld);
    if (Math.abs(dir.z) < 1e-9) return;
    const t = -from.z / dir.z;
    if (t < 0 || t > max) return;
    if (Math.abs(from.x + dir.x * t) <= width / 2 && Math.abs(from.y + dir.y * t) <= height / 2) {
      crossed.push({ t, window: i });
    }
  });
  return crossed;
}

const tiltQuat = (a: number): Quat => ({ x: Math.sin(a / 2), y: 0, z: 0, w: Math.cos(a / 2) });

export const seatPoint = (p: Pose, kind: VehicleKind, seat: number): Vec3 =>
  toWorld(p, VEHICLES[kind].seats[seat].at);

export const isOverturned = (p: Pose) => rotate(p.q, vec(0, 1, 0)).y < 0.35;

/** Offset from the vehicle's ground outline to a point: how far outside it is, and the way out. */
export function outline(p: Pose, kind: VehicleKind, x: number, z: number, margin = 0) {
  const { at, half } = VEHICLES[kind].hull;
  const tilt = Math.min(1, Math.abs(rotate(p.q, vec(0, 1, 0)).y));
  const yaw = headingOf(p.q);
  const [sin, cos] = [Math.sin(yaw), Math.cos(yaw)];
  const c = toWorld(p, at);
  const [dx, dz] = [x - c.x, z - c.z];
  const lx = dx * cos - dz * sin;
  const lz = dx * sin + dz * cos;
  const wide = half.x * tilt + half.y * Math.sqrt(1 - tilt * tilt) + margin;
  const long = half.z + margin;
  const ox = Math.abs(lx) - wide;
  const oz = Math.abs(lz) - long;
  const sideways = ox > oz;
  const [nx, nz] = sideways ? [Math.sign(lx || 1), 0] : [0, Math.sign(lz || 1)];
  return {
    gap: ox > 0 && oz > 0 ? Math.hypot(ox, oz) : Math.max(ox, oz),
    nx: nx * cos + nz * sin,
    nz: -nx * sin + nz * cos,
  };
}

/** Faster than this, a vehicle leaves whoever was behind it instead of dragging them along. */
export const COVER_SPEED = 1;

/** The vehicle as something to take cover behind. */
export function vehicleCover(p: Pose, kind: VehicleKind): CoverSolid {
  const { at, half } = VEHICLES[kind].hull;
  const upright = Math.min(1, Math.abs(rotate(p.q, vec(0, 1, 0)).y));
  const slope = Math.sqrt(1 - upright * upright);
  const yaw = headingOf(p.q);
  const c = toWorld(p, at);
  const tall = half.y * upright + half.x * slope;
  return {
    x: c.x, z: c.z, sin: Math.sin(yaw), cos: Math.cos(yaw),
    hx: half.x * upright + half.y * slope, hz: half.z,
    // The wheels and axles count as well, or a truck would be too high off the ground.
    low: c.y - tall - 0.3 * upright, high: c.y + tall,
    room: BODY_RADIUS,
    ray: (o, d, max) => rayVehicle(o, d, p, kind, max),
  };
}

/** Keep someone on foot outside a vehicle. Returns true when they were touching it. */
export function pushClear(b: { x: number; y: number; z: number }, p: Pose, kind: VehicleKind): boolean {
  if (Math.hypot(b.x - p.x, b.z - p.z) > VEHICLES[kind].hull.half.z + 2 || Math.abs(b.y + 0.9 - p.y) > 2) return false;
  const o = outline(p, kind, b.x, b.z, BODY_RADIUS);
  if (o.gap >= 0) return false;
  b.x -= o.nx * o.gap;
  b.z -= o.nz * o.gap;
  return true;
}
