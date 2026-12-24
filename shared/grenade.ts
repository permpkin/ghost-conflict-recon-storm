import { type GameMap, raycastWorld, terrainHeight } from "./map";
import { aimDirection, clamp, pointAlong, type Vec3 } from "./math";
import { type Body, DT, eyePosition } from "./soldier";
import { type Pose, rayVehicle, type VehicleKind } from "./vehicle";

export const FUSE = 2.8;
export const GRENADE_BLAST = { radius: 7, power: 700, damage: 130 };
/** Seconds of holding the throw for full strength. */
export const FULL_WINDUP = 0.6;
export const MIN_THROW = 7;
export const MAX_THROW = 18;
/** Throws go out a little above the aim line, as an arm would. */
export const THROW_LIFT = 0.2;
export const GRENADE_GRAVITY = 9.8;
const SIZE = 0.06;
const BOUNCE = 0.34;
const GRIP = 0.62;

export interface Grenade {
  p: Vec3;
  v: Vec3;
  /** Seconds until it goes off. */
  fuse: number;
}

export const throwSpeed = (windup: number) =>
  MIN_THROW + (MAX_THROW - MIN_THROW) * clamp(windup / FULL_WINDUP, 0, 1);

export function throwGrenade(map: GameMap, b: Body, windup: number): Grenade {
  const dir = aimDirection(b.yaw + b.twist, clamp(b.pitch + b.tilt + THROW_LIFT, -1.5, 1.5));
  const speed = throwSpeed(windup);
  const eye = eyePosition(b);
  // Leave the hand in front of the face, unless something solid is there.
  const wall = raycastWorld(map, eye, dir, 0.5);
  return {
    p: pointAlong(eye, dir, wall ? Math.max(0, wall.t - SIZE * 2) : 0.4),
    v: { x: dir.x * speed + b.vx * 0.5, y: dir.y * speed, z: dir.z * speed + b.vz * 0.5 },
    fuse: FUSE,
  };
}

/** One tick of flight, bouncing off whatever is solid right now. */
export function stepGrenade(map: GameMap, g: Grenade, vehicles: readonly { state: Pose; kind: VehicleKind }[]): void {
  g.fuse -= DT;
  g.v.y -= GRENADE_GRAVITY * DT;
  let left = DT;
  for (let i = 0; i < 3 && left > 1e-4; i++) {
    const speed = Math.hypot(g.v.x, g.v.y, g.v.z);
    if (speed < 0.05) break;
    const dir = { x: g.v.x / speed, y: g.v.y / speed, z: g.v.z / speed };
    const reach = speed * left + SIZE;
    const hit = raycastWorld(map, g.p, dir, reach);
    let metal = hit?.t ?? reach;
    let struck = false;
    for (const v of vehicles) {
      const t = rayVehicle(g.p, dir, v.state, v.kind, metal);
      // Zero means a vehicle drove over the grenade, which then has nothing to bounce off.
      if (t <= 0 || t >= metal) continue;
      metal = t;
      struck = true;
    }
    if (struck) {
      g.p = pointAlong(g.p, dir, Math.max(0, metal - SIZE));
      g.v = { x: -g.v.x * BOUNCE, y: -g.v.y * BOUNCE, z: -g.v.z * BOUNCE };
      break;
    }
    if (!hit) {
      g.p = pointAlong(g.p, dir, speed * left);
      break;
    }
    const travel = Math.max(0, hit.t - SIZE);
    const at = pointAlong(g.p, dir, hit.t);
    g.p = pointAlong(g.p, dir, travel);
    left -= travel / speed;
    const n = hit.normal ?? (hit.box ? boxNormal(hit.box, at) : groundNormal(map, at));
    const into = g.v.x * n.x + g.v.y * n.y + g.v.z * n.z;
    // Soft landings stop dead instead of buzzing on the spot.
    const back = into < -0.9 ? -into * BOUNCE : 0;
    g.v.x = (g.v.x - n.x * into) * GRIP + n.x * back;
    g.v.y = (g.v.y - n.y * into) * GRIP + n.y * back;
    g.v.z = (g.v.z - n.z * into) * GRIP + n.z * back;
  }
  const floor = terrainHeight(map, g.p.x, g.p.z, g.p.y) + SIZE;
  if (g.p.y < floor) g.p.y = floor;
}

function groundNormal(map: GameMap, p: Vec3): Vec3 {
  const x = terrainHeight(map, p.x - 0.3, p.z) - terrainHeight(map, p.x + 0.3, p.z);
  const z = terrainHeight(map, p.x, p.z - 0.3) - terrainHeight(map, p.x, p.z + 0.3);
  const len = Math.hypot(x, 0.6, z);
  return { x: x / len, y: 0.6 / len, z: z / len };
}

function boxNormal(b: { x: number; y: number; z: number; hx: number; hy: number; hz: number }, p: Vec3): Vec3 {
  const d = { x: p.x - b.x, y: p.y - b.y, z: p.z - b.z };
  const gap = { x: b.hx - Math.abs(d.x), y: b.hy - Math.abs(d.y), z: b.hz - Math.abs(d.z) };
  if (gap.y <= gap.x && gap.y <= gap.z) return { x: 0, y: Math.sign(d.y) || 1, z: 0 };
  return gap.x <= gap.z ? { x: Math.sign(d.x) || 1, y: 0, z: 0 } : { x: 0, y: 0, z: Math.sign(d.z) || 1 };
}
