import type { CalibreId } from "./ballistics";
import { stepImpact } from "./impact";
import { type Box, type GameMap, raycastWorld, rayBox, standingHeight, terrainHeight, waterDepth } from "./map";
import { aimDirection, angleDelta, clamp, distance2d, headingTo, lerp, pointAlong, type Vec3 } from "./math";
import { type Body, BODY_RADIUS, Button, DT, has, type Input, rayCapsule, Stance, stepMounted, type StanceId } from "./soldier";
import { solidsAround } from "./solids";
import { outline, type Pose, type VehicleKind } from "./vehicle";

/** What supply crates can hold. To add another, add it here, to `KITS`, and give it a model in `client/kit-models.ts`. */
export const KIT_KINDS = ["turret", "mortar"] as const;
export type KitKind = (typeof KIT_KINDS)[number];

/** Fires bullets straight ahead. */
export interface Gun {
  damage: number;
  /** With the distance, decides how hard it hits. */
  calibre: CalibreId;
  minSpread: number;
  maxSpread: number;
  kick: number;
  settle: number;
  aimFov: number;
  /** Goes through the plates of armoured vehicles. */
  pierces?: boolean;
}

/** Drops shells on a distant spot. Looking up and down sets the distance. */
export interface Lobber {
  /** Shortest and longest shot in metres. */
  range: readonly [number, number];
  /** How far shells stray, as a share of the distance. */
  error: number;
  blast: { radius: number; power: number; damage: number };
}

export interface Kit {
  label: string;
  hp: number;
  rounds: number;
  /** Seconds between shots. */
  interval: number;
  /** Height the barrel turns at, and how far ahead of that it ends. */
  pivot: number;
  barrel: number;
  /** Where the soldier is: this far behind the pivot, in this stance. */
  stand: number;
  stance: StanceId;
  /** Furthest turn to either side of where it was set up. */
  arc: number;
  pitch: readonly [number, number];
  /** Metal plate around the barrel that stops bullets: half width, then bottom and top. */
  shield?: { half: number; from: number; to: number };
  fires: { gun: Gun; lob?: undefined } | { gun?: undefined; lob: Lobber };
}

export const KITS: Record<KitKind, Kit> = {
  turret: {
    label: "machine gun",
    hp: 450,
    rounds: 300,
    interval: 60 / 550,
    pivot: 1.4,
    barrel: 0.95,
    stand: 0.8,
    stance: Stance.Stand,
    arc: 1.2,
    pitch: [-0.55, 0.6],
    shield: { half: 0.32, from: 1.02, to: 1.5 },
    fires: { gun: { damage: 48, calibre: "7.62x51", minSpread: 0.004, maxSpread: 0.022, kick: 0.0016, settle: 0.03, aimFov: 40 } },
  },
  mortar: {
    label: "mortar",
    hp: 250,
    rounds: 12,
    interval: 2.6,
    pivot: 0.35,
    barrel: 0.8,
    stand: 0.75,
    stance: Stance.Crouch,
    arc: 1.2,
    pitch: [-0.5, 0.5],
    fires: { lob: { range: [18, 95], error: 0.025, blast: { radius: 8, power: 900, damage: 150 } } },
  },
};

export interface Emplacement extends Vec3 {
  kind: KitKind;
  /** Direction it was set up in. */
  yaw: number;
}

export interface Crate {
  x: number;
  /** Which floor, where a level has several above each other. */
  y?: number;
  z: number;
  kit: KitKind;
}

/** Kits in a fresh crate. */
export const CRATE_STOCK = 2;
/** How close someone must be to a crate or gun to use it. */
export const REACH = 1.9;
export const PACK_SECONDS = 1.5;
const GRAVITY = 9.8;
/** Shells leave at this angle whatever the distance, so they clear walls and trees. */
const LOFT = 1.19;
/** Seconds before a shell goes off on contact, so a branch overhead doesn't kill the crew. */
const ARMING = 0.6;

// -- Setting up ----------------------------------------------------------------

/** Where a soldier would set up a kit, and what is wrong with that spot, if anything. */
export function setupSpot(
  map: GameMap,
  b: Body,
  kind: KitKind,
  others: readonly Vec3[],
  vehicles: readonly { pose: Pose; kind: VehicleKind }[],
): Emplacement & { problem: string | null } {
  const kit = KITS[kind];
  const ahead = aimDirection(b.yaw, 0);
  const x = b.x + ahead.x * (kit.stand + 0.1);
  const z = b.z + ahead.z * (kit.stand + 0.1);
  const y = standingHeight(map, x, z, b.y);
  const spot = { kind, x, y, z, yaw: b.yaw };
  return { ...spot, problem: spotProblem(map, b, spot, others, vehicles) };
}

/** What keeps a gun from being set up here by someone whose feet are at the height of `b`, or null. */
export function spotProblem(
  map: GameMap, b: { y: number }, spot: Emplacement, others: readonly Vec3[], vehicles: readonly { pose: Pose; kind: VehicleKind }[],
): string | null {
  const kit = KITS[spot.kind];
  if (Math.abs(spot.y - b.y) > 0.5) return "The ground is too steep here";
  if (waterDepth(map, spot.x, spot.z) > 0.3) return "The water is too deep here";
  const edge = map.size / 2 - 5;
  if (Math.abs(spot.x) > edge || Math.abs(spot.z) > edge) return "Too close to the edge";
  const blocked = (p: { x: number; z: number }, room: number) =>
    map.level?.isBlocked(p, room, spot.y + 0.4, spot.y + 1.7) ||
    solidsAround(map, p.x, p.z, room).some(
      (o) =>
        o.y + o.hy > spot.y + 0.4 &&
        o.y - o.hy < spot.y + 1.7 &&
        Math.abs(p.x - o.x) < o.hx + room &&
        Math.abs(p.z - o.z) < o.hz + room,
    );
  const crew = [-kit.arc, 0, kit.arc].map((turn) => gunnerSpot(spot, spot.yaw + turn));
  if (blocked(spot, 0.2) || crew.some((p) => blocked(p, BODY_RADIUS - 0.1))) return "Not enough room here";
  if (others.some((o) => distance2d(o, spot) < 1.6)) return "Too close to another gun";
  if (vehicles.some((v) => outline(v.pose, v.kind, spot.x, spot.z).gap < 0.5)) return "Too close to a vehicle";
  if (kit.fires.lob && raycastWorld(map, { ...spot, y: spot.y + 1 }, { x: 0, y: 1, z: 0 }, 30)) return "Needs open sky above";
  return null;
}

/** Nearest gun in reach that this side can take over, by the same rules on the server and in the prompt. */
export function gunInReach<T extends Vec3>(guns: readonly T[], at: Vec3, free: (gun: T) => boolean): T | null {
  let best: T | null = null;
  for (const g of guns) {
    const d = distance2d(g, at);
    if (d > REACH || Math.abs(g.y - at.y) > 1.2 || !free(g)) continue;
    if (!best || d < distance2d(best, at)) best = g;
  }
  return best;
}

/** Index of the nearest supply crate in reach, or -1. */
export function crateInReach(map: GameMap, at: Vec3): number {
  let best = -1;
  let bestD = REACH;
  map.crates.forEach((c, i) => {
    const d = distance2d(c, at);
    if (d >= bestD || Math.abs(terrainHeight(map, c.x, c.z, c.y) - at.y) > 1.5) return;
    best = i;
    bestD = d;
  });
  return best;
}

/** Guns take up a small circle on the ground. */
const GUN_ROOM = 0.6;
export function stepAside(b: Body, gun: Vec3): void {
  const [dx, dz] = [b.x - gun.x, b.z - gun.z];
  const d = Math.hypot(dx, dz);
  if (d >= GUN_ROOM || Math.abs(b.y - gun.y) > 1.2) return;
  b.x = gun.x + (d > 1e-4 ? dx / d : 1) * GUN_ROOM;
  b.z = gun.z + (d > 1e-4 ? dz / d : 0) * GUN_ROOM;
}

// -- Manning -------------------------------------------------------------------

export const gunnerSpot = (e: Emplacement, yaw: number) => ({
  x: e.x + Math.sin(yaw) * KITS[e.kind].stand,
  z: e.z + Math.cos(yaw) * KITS[e.kind].stand,
});

/** Turn an aim into one the gun can reach. Keeps full turns, so a view that has spun round doesn't jump. */
export function limitAim(e: Emplacement, yaw: number, pitch: number): { yaw: number; pitch: number } {
  const { arc, pitch: [low, high] } = KITS[e.kind];
  const off = angleDelta(e.yaw, yaw);
  return { yaw: yaw + clamp(off, -arc, arc) - off, pitch: clamp(pitch, low, high) };
}

/** Advance someone manning a gun by one tick. Runs on the server and in client prediction. Returns true when it fires. */
export function stepGunner(map: GameMap, b: Body, e: Emplacement, rounds: number, input: Input): boolean {
  const { interval, fires } = KITS[e.kind];
  stepImpact(b);
  const aim = limitAim(e, input.yaw, input.pitch);
  const turned = Math.abs(aim.yaw - b.yaw) + Math.abs(aim.pitch - b.pitch);
  const spot = gunnerSpot(e, aim.yaw);
  Object.assign(b, aim, spot, {
    y: standingHeight(map, spot.x, spot.z, e.y),
    vx: 0, vy: 0, vz: 0, lean: 0, cover: 0, peek: 0, rise: 0, coverX: 0, coverZ: 0, windup: 0, reloading: 0, pulled: 0, dive: 0, diveTime: 0, vaultTop: 0,
    stance: KITS[e.kind].stance,
    // The weapon they carry stays as it was.
    buttons: (input.buttons & ~Button.Sidearm) | (b.buttons & Button.Sidearm),
  });
  return stepMounted(b, fires.gun, interval, turned, has(input.buttons, Button.Fire) && rounds > 0);
}

export function gunMuzzle(e: Emplacement, yaw: number, pitch: number): Vec3 {
  const { pivot, barrel, fires } = KITS[e.kind];
  return pointAlong({ x: e.x, y: e.y + pivot, z: e.z }, aimDirection(yaw, fires.lob ? LOFT : pitch), barrel);
}

/** Distance along a ray to the gun itself, or Infinity. */
export function rayGun(o: Vec3, d: Vec3, e: Emplacement, yaw: number): number {
  const { pivot, shield } = KITS[e.kind];
  const body = rayCapsule(o, d, { ...e, y: e.y + 0.1 }, { ...e, y: e.y + pivot }, 0.13);
  if (!shield) return body;
  // Turn the ray instead of the plate.
  const turn = (x: number, z: number) => ({ x: x * Math.cos(yaw) - z * Math.sin(yaw), z: x * Math.sin(yaw) + z * Math.cos(yaw) });
  const plate: Box = { x: 0, y: (shield.from + shield.to) / 2, z: -0.2, hx: shield.half, hy: (shield.to - shield.from) / 2, hz: 0.03, kind: "metal" };
  const from = { ...turn(o.x - e.x, o.z - e.z), y: o.y - e.y };
  return Math.min(body, rayBox(from, { ...turn(d.x, d.z), y: d.y }, plate, 1000));
}

// -- Shells --------------------------------------------------------------------

/** Where shells land for this aim, on whatever ground is there. */
export function lobTarget(map: GameMap, e: Emplacement, yaw: number, pitch: number): Vec3 {
  const { fires: { lob }, pitch: [low, high] } = KITS[e.kind];
  const range = lob ? lerp(...lob.range, clamp((pitch - low) / (high - low), 0, 1)) : 0;
  const edge = map.size / 2 - 3;
  const ahead = aimDirection(yaw, 0);
  const x = clamp(e.x + ahead.x * range, -edge, edge);
  const z = clamp(e.z + ahead.z * range, -edge, edge);
  return { x, y: terrainHeight(map, x, z), z };
}

/** The aim that drops shells on a place, or null when it is out of reach. */
export function lobAim(e: Emplacement, at: { x: number; z: number }): { yaw: number; pitch: number } | null {
  const { fires: { lob }, pitch: [low, high], arc } = KITS[e.kind];
  if (!lob) return null;
  const [near, far] = lob.range;
  const d = distance2d(e, at);
  const yaw = headingTo(e, at);
  if (d < near || d > far || Math.abs(angleDelta(e.yaw, yaw)) > arc) return null;
  return { yaw, pitch: lerp(low, high, (d - near) / (far - near)) };
}

export interface Shell {
  p: Vec3;
  v: Vec3;
  age: number;
}

export function lob(from: Vec3, to: Vec3): Shell {
  const d = Math.max(1, distance2d(from, to));
  // Height gained over `d` at this angle, solved for the speed.
  const rise = d * Math.tan(LOFT) - (to.y - from.y);
  const flat = Math.sqrt((GRAVITY * d * d) / (2 * Math.max(1, rise)));
  const [x, z] = [(to.x - from.x) / d, (to.z - from.z) / d];
  return { p: { ...from }, v: { x: x * flat, y: flat * Math.tan(LOFT), z: z * flat }, age: 0 };
}

/** One tick of flight. Returns where it went off, or null while it is still in the air. */
export function stepShell(map: GameMap, s: Shell): Vec3 | null {
  s.age += DT;
  s.v.y -= GRAVITY * DT;
  const speed = Math.hypot(s.v.x, s.v.y, s.v.z);
  const dir = { x: s.v.x / speed, y: s.v.y / speed, z: s.v.z / speed };
  const hit = s.age > ARMING ? raycastWorld(map, s.p, dir, speed * DT) : null;
  s.p = pointAlong(s.p, dir, hit ? Math.max(0, hit.t - 0.05) : speed * DT);
  return hit ? s.p : null;
}
