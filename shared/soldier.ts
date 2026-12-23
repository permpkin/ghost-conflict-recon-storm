import { type GameMap, raycastWorld, standingHeight, STEP_HEIGHT } from "./map";
import { aimDirection, clamp, pointAlong, type Vec3 } from "./math";

export const TICK_RATE = 30;
export const DT = 1 / TICK_RATE;
export const MAX_HP = 100;
export const BODY_RADIUS = 0.35;
export const WEAPON_RANGE = 220;

export const Button = {
  Fire: 1,
  Aim: 2,
  Sprint: 4,
  Reload: 8,
  Use: 16,
  LeftShoulder: 32,
  /** Get in or out of a vehicle. */
  Ride: 128,
  Handbrake: 256,
} as const;
export const ALL_BUTTONS = 511;

export const Stance = { Stand: 0, Crouch: 1, Prone: 2 } as const;
export type StanceId = 0 | 1 | 2;

export const Life = { Active: 0, Downed: 1, Dead: 2 } as const;
export type LifeId = 0 | 1 | 2;

export type Role = "assault" | "gunner" | "sniper" | "medic";
export const SQUAD_ROLES: readonly Role[] = ["assault", "gunner", "sniper", "medic"];

export interface Weapon {
  name: string;
  damage: number;
  /** Seconds between shots. */
  interval: number;
  magazine: number;
  reserve: number;
  reload: number;
  /** Tightest and widest cone half-angle, in radians. */
  minSpread: number;
  maxSpread: number;
  /** Spread added by each shot. */
  kick: number;
  /** Spread lost per second while steady. */
  settle: number;
  /** Camera field of view while aiming. */
  aimFov: number;
}

export const WEAPONS: Record<Role, Weapon> = {
  assault: {
    name: "Assault rifle",
    damage: 34,
    interval: 60 / 650,
    magazine: 30,
    reserve: 210,
    reload: 2.2,
    minSpread: 0.003,
    maxSpread: 0.07,
    kick: 0.0075,
    settle: 0.075,
    aimFov: 40,
  },
  gunner: {
    name: "Machine gun",
    damage: 32,
    interval: 60 / 720,
    magazine: 100,
    reserve: 400,
    reload: 4.5,
    minSpread: 0.006,
    maxSpread: 0.09,
    kick: 0.0065,
    settle: 0.055,
    aimFov: 44,
  },
  sniper: {
    name: "Sniper rifle",
    damage: 95,
    interval: 1.35,
    magazine: 5,
    reserve: 45,
    reload: 3,
    minSpread: 0.0004,
    maxSpread: 0.11,
    kick: 0.05,
    settle: 0.06,
    aimFov: 14,
  },
  medic: {
    name: "Carbine",
    damage: 28,
    interval: 60 / 700,
    magazine: 30,
    reserve: 180,
    reload: 2,
    minSpread: 0.004,
    maxSpread: 0.065,
    kick: 0.0065,
    settle: 0.08,
    aimFov: 44,
  },
};

/** One tick of intent. Players and the AI host both steer soldiers with this. */
export interface Input {
  seq: number;
  /** Strafe right and move forward, each -1 to 1. */
  mx: number;
  mz: number;
  yaw: number;
  pitch: number;
  buttons: number;
  stance: StanceId;
}

/** The part of a soldier that the owning client predicts. */
export interface Body {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  yaw: number;
  pitch: number;
  stance: StanceId;
  buttons: number;
  ammo: number;
  reserve: number;
  cooldown: number;
  reloading: number;
  spread: number;
}

export function createBody(role: Role, x: number, y: number, z: number, yaw: number): Body {
  const w = WEAPONS[role];
  return {
    x,
    y,
    z,
    vx: 0,
    vy: 0,
    vz: 0,
    yaw,
    pitch: 0,
    stance: Stance.Stand,
    buttons: 0,
    ammo: w.magazine,
    reserve: w.reserve,
    cooldown: 0,
    reloading: 0,
    spread: w.minSpread,
  };
}

export const eyeHeight = (stance: StanceId) => [1.62, 1.12, 0.36][stance];
export const has = (buttons: number, flag: number) => (buttons & flag) !== 0;

const SPEED = [4.2, 2.3, 0.8] as const;
const SPREAD_SCALE = [1, 0.7, 0.45] as const;

export function isSprinting(input: Pick<Input, "buttons" | "mz" | "stance">): boolean {
  return (
    has(input.buttons, Button.Sprint) &&
    !has(input.buttons, Button.Aim) &&
    !has(input.buttons, Button.Fire) &&
    input.mz > 0.5 &&
    input.stance === Stance.Stand
  );
}

/** Advance one soldier by one tick. Runs identically on the server and in client prediction. */
export function stepBody(map: GameMap, b: Body, role: Role, input: Input): { fired: boolean } {
  const turned = Math.abs(b.yaw - input.yaw) + Math.abs(b.pitch - input.pitch);
  b.yaw = input.yaw;
  b.pitch = input.pitch;
  b.stance = input.stance;
  b.buttons = input.buttons;

  const len = Math.max(1, Math.hypot(input.mx, input.mz));
  const mx = input.mx / len;
  const mz = input.mz / len;
  let speed: number = SPEED[input.stance];
  if (isSprinting(input)) speed = 6.4;
  else if (has(input.buttons, Button.Aim)) speed *= 0.5;
  const sin = Math.sin(b.yaw);
  const cos = Math.cos(b.yaw);
  const grip = 1 - Math.exp(-11 * DT);
  b.vx += ((mx * cos - mz * sin) * speed - b.vx) * grip;
  b.vz += ((-mx * sin - mz * cos) * speed - b.vz) * grip;
  if (mx === 0 && mz === 0 && Math.hypot(b.vx, b.vz) < 0.05) {
    b.vx = 0;
    b.vz = 0;
  }

  moveAndCollide(map, b);
  return { fired: stepWeapon(b, WEAPONS[role], input, turned) };
}

/** Advance someone in a vehicle seat. They aim and shoot, but the vehicle moves them. */
export function stepRider(b: Body, role: Role, input: Input, speed: number, driving: boolean): boolean {
  const turned = Math.abs(b.yaw - input.yaw) + Math.abs(b.pitch - input.pitch);
  b.yaw = input.yaw;
  b.pitch = input.pitch;
  b.stance = Stance.Crouch;
  b.buttons = driving ? input.buttons & ~(Button.Fire | Button.Aim) : input.buttons;
  // A moving vehicle shakes the aim, less than running does.
  b.vx = speed * 0.25;
  b.vz = 0;
  const fired = stepWeapon(b, WEAPONS[role], { ...input, buttons: b.buttons }, turned);
  b.vx = 0;
  return fired;
}

function moveAndCollide(map: GameMap, b: Body): void {
  const edge = map.size / 2 - 4;
  b.x = clamp(b.x + b.vx * DT, -edge, edge);
  b.z = clamp(b.z + b.vz * DT, -edge, edge);

  const height = eyeHeight(b.stance) + 0.15;
  for (const box of map.boxes) {
    if (box.y + box.hy <= b.y + STEP_HEIGHT || box.y - box.hy >= b.y + height) continue;
    const dx = b.x - box.x;
    const dz = b.z - box.z;
    const px = clamp(dx, -box.hx, box.hx);
    const pz = clamp(dz, -box.hz, box.hz);
    const ox = dx - px;
    const oz = dz - pz;
    const d2 = ox * ox + oz * oz;
    if (d2 >= BODY_RADIUS * BODY_RADIUS) continue;
    if (d2 > 1e-8) {
      const d = Math.sqrt(d2);
      b.x += (ox / d) * (BODY_RADIUS - d);
      b.z += (oz / d) * (BODY_RADIUS - d);
    } else if (box.hx - Math.abs(dx) < box.hz - Math.abs(dz)) {
      b.x = box.x + Math.sign(dx || 1) * (box.hx + BODY_RADIUS);
    } else {
      b.z = box.z + Math.sign(dz || 1) * (box.hz + BODY_RADIUS);
    }
  }

  const floor = standingHeight(map, b.x, b.z, b.y);
  b.vy -= 18 * DT;
  b.y += b.vy * DT;
  // Stick to slopes instead of hopping down them.
  if (b.y <= floor || b.y - floor < 0.25) {
    b.y = floor;
    b.vy = 0;
  }
}

function stepWeapon(b: Body, w: Weapon, input: Input, turned: number): boolean {
  // May run one tick negative, so the average fire rate holds although ticks are coarser than shots.
  b.cooldown = Math.max(-DT, b.cooldown - DT);

  // The reticle opens when moving, turning or shooting and closes when steady.
  const speed = Math.hypot(b.vx, b.vz);
  const aiming = has(input.buttons, Button.Aim);
  const floor = w.minSpread + w.maxSpread * (aiming ? 0 : 0.18) * SPREAD_SCALE[b.stance];
  const wanted = clamp(floor + speed * 0.011 + turned * 0.12, 0, w.maxSpread);
  if (b.spread < wanted) b.spread = wanted;
  else b.spread = Math.max(wanted, b.spread - (w.settle * DT) / SPREAD_SCALE[b.stance]);

  if (b.reloading > 0) {
    b.reloading = Math.max(0, b.reloading - DT);
    if (b.reloading === 0) {
      const load = Math.min(w.magazine - b.ammo, b.reserve);
      b.ammo += load;
      b.reserve -= load;
    }
    return false;
  }
  const wantsReload = has(input.buttons, Button.Reload) && b.ammo < w.magazine;
  if ((wantsReload || b.ammo === 0) && b.reserve > 0) {
    b.reloading = w.reload;
    return false;
  }
  if (!has(input.buttons, Button.Fire) || b.cooldown > 0 || b.ammo === 0) return false;
  b.ammo--;
  b.cooldown += w.interval;
  return true;
}

/** After the shot leaves with the current spread, widen the cone for the next one. */
export function applyKick(b: Body, role: Role): void {
  const w = WEAPONS[role];
  b.spread = Math.min(w.maxSpread, b.spread + w.kick * SPREAD_SCALE[b.stance]);
}

export const sideOf = (buttons: number) => (has(buttons, Button.LeftShoulder) ? -1 : 1);

export function muzzlePosition(b: Body): Vec3 {
  const side = sideOf(b.buttons) * 0.16;
  return {
    x: b.x + Math.cos(b.yaw) * side,
    y: b.y + eyeHeight(b.stance) - 0.12,
    z: b.z - Math.sin(b.yaw) * side,
  };
}

export const CAMERA_SIDE = 0.55;
export const CAMERA_RISE = 0.14;

/**
 * Start of the over-the-shoulder sight line. The camera sits further back on this same line,
 * so the reticle and the server agree on what is being aimed at.
 */
export function sightOrigin(map: GameMap, b: Body, side = sideOf(b.buttons)): Vec3 {
  const pivot = { x: b.x, y: b.y + eyeHeight(b.stance) + CAMERA_RISE, z: b.z };
  const right = { x: Math.cos(b.yaw) * Math.sign(side || 1), y: 0, z: -Math.sin(b.yaw) * Math.sign(side || 1) };
  const reach = Math.abs(side) * CAMERA_SIDE;
  const wall = raycastWorld(map, pivot, right, reach + 0.15);
  return pointAlong(pivot, right, wall ? Math.max(0, wall.t - 0.15) : reach);
}

export type HitZone = "head" | "body" | "legs";
export const ZONE_DAMAGE: Record<HitZone, number> = { head: 3.2, body: 1, legs: 0.6 };

export interface Target {
  x: number;
  y: number;
  z: number;
  yaw: number;
  stance: StanceId;
  life: LifeId;
}

/** Distance along a ray to a capsule from `a` to `b`, or Infinity. */
export function rayCapsule(o: Vec3, d: Vec3, a: Vec3, b: Vec3, r: number): number {
  const ba = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
  const oa = { x: o.x - a.x, y: o.y - a.y, z: o.z - a.z };
  const baba = ba.x * ba.x + ba.y * ba.y + ba.z * ba.z;
  const bard = ba.x * d.x + ba.y * d.y + ba.z * d.z;
  const baoa = ba.x * oa.x + ba.y * oa.y + ba.z * oa.z;
  const rdoa = d.x * oa.x + d.y * oa.y + d.z * oa.z;
  const oaoa = oa.x * oa.x + oa.y * oa.y + oa.z * oa.z;
  const A = baba - bard * bard;
  if (baba > 1e-9 && A > 1e-9) {
    const B = baba * rdoa - baoa * bard;
    const C = baba * oaoa - baoa * baoa - r * r * baba;
    const h = B * B - A * C;
    if (h < 0) return Infinity;
    const t = (-B - Math.sqrt(h)) / A;
    const y = baoa + t * bard;
    if (y > 0 && y < baba) return t >= 0 ? t : Infinity;
    return raySphere(o, d, y <= 0 ? a : b, r);
  }
  return Math.min(raySphere(o, d, a, r), raySphere(o, d, b, r));
}

function raySphere(o: Vec3, d: Vec3, c: Vec3, r: number): number {
  const ox = o.x - c.x;
  const oy = o.y - c.y;
  const oz = o.z - c.z;
  const b = ox * d.x + oy * d.y + oz * d.z;
  const h = b * b - (ox * ox + oy * oy + oz * oz - r * r);
  if (h < 0) return Infinity;
  const t = -b - Math.sqrt(h);
  return t >= 0 ? t : Infinity;
}

export function raySoldier(o: Vec3, d: Vec3, s: Target): { t: number; zone: HitZone } | null {
  if (s.life !== Life.Active) return null;
  const f = aimDirection(s.yaw, 0);
  const at = (forward: number, up: number): Vec3 => ({
    x: s.x + f.x * forward,
    y: s.y + up,
    z: s.z + f.z * forward,
  });
  const [head, chest, hips, feet] =
    s.stance === Stance.Prone
      ? [at(0.55, 0.32), at(0.25, 0.22), at(-0.35, 0.2), at(-1.1, 0.12)]
      : s.stance === Stance.Crouch
        ? [at(0.1, 1.14), at(0.05, 0.85), at(0, 0.5), at(0, 0.15)]
        : [at(0.03, 1.66), at(0, 1.35), at(0, 0.95), at(0, 0.12)];
  let best: { t: number; zone: HitZone } | null = null;
  const test = (t: number, zone: HitZone) => {
    if (t < (best?.t ?? Infinity)) best = { t, zone };
  };
  test(raySphere(o, d, head, 0.15), "head");
  test(rayCapsule(o, d, chest, hips, 0.24), "body");
  test(rayCapsule(o, d, hips, feet, 0.17), "legs");
  return best;
}
