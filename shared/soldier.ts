import {
  bodyRadius, choosePeek, Cover, COVER_LEAN, coverFor, type CoverKind, type CoverSolid, isClear, kindOf, type Peek, riseFor,
  settleCover, slideAlong,
} from "./cover";
import { Dive, DIVE_SPEED, DIVE_TIME, diveDrag, type DiveKind, divePoints, VAULT_CLIMB } from "./dive";
import { Grip, type GripId, HAUL_SPEED, haulerInput, HOLD, holderInput, keepRoom } from "./hold";
import { isKnockedDown, land, LIMP, lyingShare, ONE_ARM, RISE_TIME, stepImpact } from "./impact";
import type { Gun } from "./kits";
import { type Level, LEVEL_STEP } from "./level";
import { BURST, type FireMode, fullLoad, gunIn, type Guns, type Slot, type Weapon } from "./loadout";
import { type GameMap, MAX_WADE, raycastWorld, standingHeight, STEP_HEIGHT, terrainHeight, waterDepth } from "./map";
import { aimDirection, clamp, lerp, pointAlong, type Vec3 } from "./math";
import { solidsAround } from "./solids";
import { findVault, isOver } from "./vault";
import type { Duty } from "./vehicle";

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
  /** Which shoulder the camera is over, and which way Lean goes. */
  LeftShoulder: 32,
  Lean: 64,
  /** Get in or out of a vehicle. */
  Ride: 128,
  Handbrake: 256,
  /** Hold to wind up a grenade, release to throw. */
  Throw: 512,
  /** On for as long as the pistol should be in hand instead of the main weapon. */
  Sidearm: 1024,
  /** On for as long as they want to be locked to the cover beside them. */
  Cover: 2048,
  /** Go over whatever low thing they are moving toward, as soon as it is close enough. */
  Vault: 4096,
  /** On for as long as the selector should be on bursts, or on single shots. Without either it is on the gun's first mode. */
  Burst: 8192,
  Single: 16384,
  /** On while the player looks out of the soldier's eyes, which is then where they aim from. */
  FirstPerson: 32768,
  /** On for as long as their torch is, or the lights of the vehicle they drive. */
  Torch: 65536,
} as const;
export const ALL_BUTTONS = 131071;
export const GRENADES = 3;

export const Stance = { Stand: 0, Crouch: 1, Prone: 2 } as const;
export type StanceId = 0 | 1 | 2;

export const Life = { Active: 0, Downed: 1, Dead: 2 } as const;
export type LifeId = 0 | 1 | 2;

/** Gap between squad members at the start, in metres. */
export const SQUAD_SPACING = 1.8;

export const slotOf = (buttons: number): Slot => (has(buttons, Button.Sidearm) ? 1 : 0);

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
  /** The gun in hand. `ammo` and `reserve` are for this one. */
  slot: Slot;
  ammo: number;
  reserve: number;
  /** The same for the gun put away. */
  stowedAmmo: number;
  stowedReserve: number;
  /** Seconds until the gun in hand is ready after a swap. */
  swap: number;
  cooldown: number;
  /** Shots fired since the trigger was pulled, when the gun counts them. */
  pulled: number;
  reloading: number;
  spread: number;
  /** Sideways lean from -1 (left) to 1 (right). */
  lean: number;
  /** Torso knocked off the aim line, in radians. Shots follow it. */
  twist: number;
  twistSpeed: number;
  tilt: number;
  tiltSpeed: number;
  /** Seconds of stumbling left. */
  stagger: number;
  /** Seconds that an arm is of no use, and a leg. They count down while on their feet. */
  badArm: number;
  badLeg: number;
  /** Which leg: 1 for the right, -1 for the left. */
  badSide: 1 | -1;
  /** Falls to zero as hits land. At zero the soldier goes down. */
  poise: number;
  /** Seconds until back on their feet, or 0 when standing. */
  knock: number;
  /** Yaw the head points toward after a fall, or the way a dive is going. */
  fall: number;
  dive: DiveKind;
  /** Seconds into the dive. */
  diveTime: number;
  /** World height of what they are vaulting over. */
  vaultTop: number;
  /** Locked to cover that is low, so they must keep down, or high enough to stand behind. */
  cover: CoverKind;
  peek: Peek;
  /** Head height compared with a normal crouch: tucked below the top of the cover, or up over it. */
  rise: number;
  /** Direction to the cover being held. Its length is how settled they are, up to 1. */
  coverX: number;
  coverZ: number;
  grenades: number;
  /** Seconds the current throw has been held. */
  windup: number;
  /** 1 while carrying a kit from a supply crate, which is too heavy to sprint with. */
  load: 0 | 1;
  /** Holding somebody, or being held. */
  hold: GripId;
}

export function createBody(guns: Guns, x: number, y: number, z: number, yaw: number): Body {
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
    slot: 0,
    ...fullLoad(guns, 0),
    swap: 0,
    cooldown: 0,
    pulled: 0,
    reloading: 0,
    spread: gunIn(guns, 0).minSpread,
    lean: 0,
    twist: 0,
    twistSpeed: 0,
    tilt: 0,
    tiltSpeed: 0,
    stagger: 0,
    badArm: 0,
    badLeg: 0,
    badSide: 1,
    poise: 1,
    knock: 0,
    fall: 0,
    dive: Dive.None,
    diveTime: 0,
    vaultTop: 0,
    cover: Cover.None,
    peek: 0,
    rise: 0,
    coverX: 0,
    coverZ: 0,
    grenades: GRENADES,
    windup: 0,
    load: 0,
    hold: Grip.None,
  };
}

export const eyeHeight = (stance: StanceId) => [1.62, 1.12, 0.36][stance];
export const has = (buttons: number, flag: number) => (buttons & flag) !== 0;

/** Water deeper than this is too deep to lie down in. */
const SHALLOW = 0.3;
/** On levels nobody walks off anything higher than this. */
const DEEPEST_STEP = 1.6;
/** How fast they come down from a vault, in metres per second. */
const VAULT_DROP = 5;
/** Metres per second by stance, and the same in a hurry. */
export const SPEED = [4.2, 2.3, 0.8] as const;
export const HURRY = [6.4, 3.5, 1.5] as const;
const SPREAD_SCALE = [1, 0.7, 0.45] as const;

/** In a hurry: running, or going faster crouched or crawling. */
export function isSprinting(input: Pick<Input, "buttons" | "mz">): boolean {
  return (
    has(input.buttons, Button.Sprint) &&
    !has(input.buttons, Button.Aim) &&
    !has(input.buttons, Button.Fire) &&
    input.mz > 0.5
  );
}

/** Head movement at full lean, by stance: sideways, then down. */
const LEAN_REACH = [0.44, 0.4, 0.2] as const;
const LEAN_DROP = 0.08;

export const rightOf = (yaw: number) => ({ x: Math.cos(yaw), y: 0, z: -Math.sin(yaw) });

/** Eye position including lean and being knocked down. */
export function eyePosition(b: Pick<Body, "x" | "y" | "z" | "yaw" | "stance" | "lean" | "rise" | "knock">): Vec3 {
  const side = rightOf(b.yaw);
  const reach = b.lean * LEAN_REACH[b.stance];
  const up = 1 - clamp(b.knock / RISE_TIME, 0, 1);
  return {
    x: b.x + side.x * reach,
    y: b.y + 0.35 + (eyeHeight(b.stance) + b.rise - 0.35) * up - Math.abs(b.lean) * LEAN_DROP,
    z: b.z + side.z * reach,
  };
}

/** Where the gun points: the player's aim plus whatever a hit has done to the torso. */
export const gunDirection = (b: Body) => aimDirection(b.yaw + b.twist, b.pitch + b.tilt);

function stepLean(map: GameMap, b: Body, input: Input): void {
  let want = has(input.buttons, Button.Lean) && !isSprinting(input) ? sideOf(input.buttons) : 0;
  const full = b.cover === Cover.None ? 1 : COVER_LEAN;
  if (b.cover !== Cover.None) want = b.peek === 2 ? 0 : b.peek;
  if (want !== 0) {
    // Don't put the head through a wall.
    const right = rightOf(b.yaw);
    const dir = { x: right.x * want, y: 0, z: right.z * want };
    const reach = LEAN_REACH[b.stance] * full;
    const from = { x: b.x, y: b.y + eyeHeight(b.stance) + b.rise - LEAN_DROP, z: b.z };
    const wall = raycastWorld(map, from, dir, reach + 0.2);
    want *= wall ? full * clamp((wall.t - 0.2) / reach, 0, 1) : full;
  }
  b.lean += (want - b.lean) * (1 - Math.exp(-12 * DT));
  if (want === 0 && Math.abs(b.lean) < 0.004) b.lean = 0;
}

/** Returns how long the throw was held on the tick it is let go. */
function stepThrow(b: Body, input: Input): number | null {
  if (isKnockedDown(b)) {
    b.windup = 0;
    return null;
  }
  if (has(input.buttons, Button.Throw) && b.grenades > 0) {
    b.windup += DT;
    return null;
  }
  if (b.windup === 0) return null;
  const held = b.windup;
  b.windup = 0;
  b.grenades--;
  return held;
}

/** Start, continue or finish a dive. It starts when someone goes down while running. */
function stepDive(b: Body, wanted: StanceId, depth: number): void {
  if (b.dive !== Dive.None) {
    b.diveTime += DT;
    if (b.diveTime < DIVE_TIME[b.dive] && !isKnockedDown(b) && (depth <= SHALLOW || b.dive === Dive.Vault)) return;
    b.dive = Dive.None;
    b.diveTime = 0;
    return;
  }
  const free = !isKnockedDown(b) && b.stagger === 0 && b.windup === 0 && depth <= SHALLOW;
  if (!free || b.stance !== Stance.Stand || wanted === Stance.Stand || Math.hypot(b.vx, b.vz) < DIVE_SPEED) return;
  b.dive = wanted === Stance.Prone ? Dive.Slide : Dive.Roll;
  b.fall = Math.atan2(-b.vx, -b.vz);
}

/** Leave the ground to get over something. The speed is set so that the move ends right at the landing. */
function startVault(map: GameMap, b: Body, input: Input, vehicles: readonly CoverSolid[]): void {
  const moving = input.mx !== 0 || input.mz !== 0;
  if (!has(input.buttons, Button.Vault) || !moving || b.dive !== Dive.None || isKnockedDown(b)) return;
  if (input.stance === Stance.Prone || b.stance === Stance.Prone || b.windup > 0 || b.vy !== 0) return;
  const go = moveDirection(input);
  const vault = findVault(map, b, go.x, go.z, vehicles);
  if (!vault) return;
  b.dive = Dive.Vault;
  b.diveTime = 0;
  b.vaultTop = vault.top;
  b.fall = Math.atan2(-vault.nx, -vault.nz);
  b.vx = (vault.nx * vault.length) / DIVE_TIME[Dive.Vault];
  b.vz = (vault.nz * vault.length) / DIVE_TIME[Dive.Vault];
}

/** Where the movement keys point in the world. */
export function moveDirection({ mx, mz, yaw }: Pick<Input, "mx" | "mz" | "yaw">): { x: number; z: number } {
  const [sin, cos] = [Math.sin(yaw), Math.cos(yaw)];
  return { x: mx * cos - mz * sin, z: -mx * sin - mz * cos };
}

/** Put one gun away and take out the other. */
function stepSlot(b: Body, guns: Guns, input: Input): void {
  b.swap = Math.max(0, b.swap - DT);
  const wanted = slotOf(input.buttons);
  if (wanted !== b.slot && !isKnockedDown(b) && b.windup === 0) {
    b.slot = wanted;
    [b.ammo, b.stowedAmmo] = [b.stowedAmmo, b.ammo];
    [b.reserve, b.stowedReserve] = [b.stowedReserve, b.reserve];
    const gun = gunIn(guns, b.slot);
    b.swap = gun.draw;
    b.reloading = 0;
    b.cooldown = 0;
    b.pulled = 0;
    b.spread = gun.maxSpread / 2;
  }
  // Others see the gun that is really in hand.
  b.buttons = (b.buttons & ~Button.Sidearm) | (b.slot === 1 ? Button.Sidearm : 0);
}

const NO_CONTROL = ~(Button.Fire | Button.Aim | Button.Sprint | Button.Reload | Button.Use | Button.Lean | Button.Throw);

/** A copy of the soldier as if they had come out of cover, for throwing grenades without showing themselves. */
export function overCover(map: GameMap, b: Body, vehicles: readonly CoverSolid[] = []): Body {
  const held = b.cover === Cover.None ? null : coverFor(map, b, vehicles);
  if (!held) return b;
  const peek = choosePeek(b, held.face, held.solids, { ...b, seq: 0, mx: 0, mz: 0 });
  return { ...b, rise: riseFor(held.face.top, peek), lean: peek === 2 ? 0 : peek * COVER_LEAN };
}

/** Lock on to cover, or let go of it. Returns the input that is left to act on. */
function stepLock(map: GameMap, b: Body, input: Input, vehicles: readonly CoverSolid[]) {
  const free = b.dive === Dive.None && !isKnockedDown(b) && input.stance !== Stance.Prone;
  const held = free && has(input.buttons, Button.Cover) ? coverFor(map, b, vehicles) : null;
  b.cover = held ? kindOf(held.face.top) : Cover.None;
  if (!held) {
    b.peek = 0;
    return { held, input: { ...input, buttons: input.buttons & ~Button.Cover } };
  }
  const { face, solids } = held;
  const out = has(input.buttons, Button.Aim | Button.Fire | Button.Lean) && b.windup === 0 && !has(input.buttons, Button.Throw);
  const stance = b.cover === Cover.Low ? Stance.Crouch : input.stance;
  b.peek = out ? choosePeek(b, face, solids, input) : 0;
  let buttons = input.buttons & ~Button.Sprint;
  // The gun and the camera go to the shoulder they look out from.
  if (b.peek === 1) buttons &= ~Button.LeftShoulder;
  if (b.peek === -1) buttons |= Button.LeftShoulder;
  // Hold fire until the cover is out of the way.
  if (!isClear(solids, eyePosition({ ...b, yaw: input.yaw, stance }), input.yaw, input.pitch)) buttons &= ~Button.Fire;
  return { held, input: { ...input, buttons, stance } };
}

/** Advance one soldier by one tick. Runs identically on the server and in client prediction. */
export function stepBody(map: GameMap, b: Body, guns: Guns, raw: Input, vehicles: readonly CoverSolid[] = []): { fired: boolean; thrown: number | null } {
  stepImpact(b);
  // Whoever holds them decides where they go.
  if (b.hold === Grip.Held) return { fired: false, thrown: null };
  let input = finishBurst(b, guns, raw);
  if (isKnockedDown(b)) input = { ...input, mx: 0, mz: 0, buttons: input.buttons & NO_CONTROL };
  else if (b.stagger > 0 || b.badLeg > 0 || b.load === 1) input = { ...input, buttons: input.buttons & ~Button.Sprint };
  if (b.hold === Grip.Holding) input = holderInput(input);
  if (b.hold === Grip.Hauling) input = haulerInput(input);
  const depth = waterDepth(map, b.x, b.z);
  startVault(map, b, input, vehicles);
  const lock = stepLock(map, b, input, vehicles);
  const face = lock.held?.face ?? null;
  input = lock.input;
  // Whoever arrives in cover at a run slides in instead of diving.
  stepDive(b, face ? Stance.Stand : input.stance, depth);
  if (b.dive !== Dive.None) {
    // Momentum decides where they go, and both hands are busy.
    const stance = b.dive === Dive.Slide ? Stance.Prone : Stance.Crouch;
    input = { ...input, mx: 0, mz: 0, stance, buttons: input.buttons & NO_CONTROL };
  }
  const thrown = stepThrow(b, input);
  // The throwing hand is off the weapon.
  if (b.windup > 0) input = { ...input, buttons: input.buttons & ~(Button.Fire | Button.Aim | Button.Sprint | Button.Reload) };
  const turned = Math.abs(b.yaw - input.yaw) + Math.abs(b.pitch - input.pitch);
  b.yaw = input.yaw;
  b.pitch = input.pitch;
  // Lying down in water would drown them.
  b.stance = input.stance === Stance.Prone && depth > SHALLOW ? Stance.Crouch : input.stance;
  b.buttons = input.buttons;
  stepSlot(b, guns, input);

  const len = Math.max(1, Math.hypot(input.mx, input.mz));
  const mx = input.mx / len;
  const mz = input.mz / len;
  let speed: number = SPEED[b.stance];
  if (isSprinting(input)) speed = HURRY[b.stance];
  else if (has(input.buttons, Button.Aim)) speed *= 0.5;
  if (has(input.buttons, Button.Lean)) speed *= 0.6;
  if (b.stagger > 0) speed *= 0.45;
  if (b.badLeg > 0) speed *= LIMP.pace;
  if (b.hold === Grip.Holding) speed *= HOLD.pace;
  if (b.hold === Grip.Hauling) speed = Math.min(speed, HAUL_SPEED);
  speed *= 1 - 0.55 * Math.min(1, depth / MAX_WADE);
  // Stumbling feet can't stop the push of a hit straight away.
  const grip = 1 - Math.exp(-(b.stagger > 0 || isKnockedDown(b) ? 4 : 11) * DT);
  const { x: moveX, z: moveZ } = moveDirection({ mx, mz, yaw: b.yaw });
  if (face) {
    slideAlong(b, face, moveX, moveZ, speed, grip);
  } else if (b.dive === Dive.None) {
    b.vx += (moveX * speed - b.vx) * grip;
    b.vz += (moveZ * speed - b.vz) * grip;
  } else {
    const keep = Math.exp(-diveDrag(b.dive, b.diveTime / DIVE_TIME[b.dive]) * DT);
    b.vx *= keep;
    b.vz *= keep;
  }
  if (!face && mx === 0 && mz === 0 && Math.hypot(b.vx, b.vz) < 0.05) {
    b.vx = 0;
    b.vz = 0;
  }

  settleCover(b, face);
  const rise = face ? riseFor(face.top, b.peek) : 0;
  b.rise += (rise - b.rise) * (1 - Math.exp(-13 * DT));
  if (rise === 0 && Math.abs(b.rise) < 0.004) b.rise = 0;
  const [fromX, fromZ] = [b.x, b.z];
  moveAndCollide(map, b);
  if (b.hold === Grip.Holding) keepRoom(map, b);
  if (b.dive === Dive.Slide || b.dive === Dive.Roll) {
    // Whatever stops the body takes its momentum too.
    const went = Math.hypot(b.x - fromX, b.z - fromZ) / DT;
    const share = Math.min(1, went / Math.max(1e-6, Math.hypot(b.vx, b.vz)));
    b.vx *= share;
    b.vz *= share;
  }
  stepLean(map, b, input);
  return { fired: stepWeapon(b, gunIn(guns, b.slot), input, turned), thrown };
}

/** Advance someone in a vehicle seat. They aim and shoot, but the vehicle moves them. */
export function stepRider(b: Body, guns: Guns, raw: Input, speed: number, { driving, shut, turret }: Duty): boolean {
  stepImpact(b);
  b.windup = b.dive = b.diveTime = 0;
  if (turret) b.pulled = 0;
  const input = finishBurst(b, guns, raw);
  const pitch = turret ? clamp(input.pitch, ...turret.pitch) : input.pitch;
  const turned = Math.abs(b.yaw - input.yaw) + Math.abs(b.pitch - pitch);
  b.yaw = input.yaw;
  b.pitch = pitch;
  b.stance = Stance.Crouch;
  if (turret) {
    // The weapon they carry stays as it was.
    b.buttons = (input.buttons & ~Button.Sidearm) | (b.buttons & Button.Sidearm);
    b.reloading = 0;
    return stepMounted(b, turret.gun, turret.interval, turned + speed * 0.002, has(input.buttons, Button.Fire));
  }
  b.buttons = driving || shut ? input.buttons & ~(Button.Fire | Button.Aim) : input.buttons;
  stepSlot(b, guns, input);
  // A moving vehicle shakes the aim, less than running does.
  b.vx = speed * 0.25;
  b.vz = 0;
  const fired = stepWeapon(b, gunIn(guns, b.slot), { ...input, buttons: b.buttons }, turned);
  b.vx = 0;
  return fired;
}

/** The trigger and the spread of a gun on a mount. `turned` is how far it moved this tick. */
export function stepMounted(b: Body, gun: Gun | undefined, interval: number, turned: number, trigger: boolean): boolean {
  b.cooldown = Math.max(-DT, b.cooldown - DT);
  if (gun) {
    const wanted = clamp(gun.minSpread + turned * 0.06, 0, gun.maxSpread);
    b.spread = Math.min(gun.maxSpread, Math.max(wanted, b.spread - gun.settle * DT));
  }
  if (!trigger || b.cooldown > 0) return false;
  b.cooldown += interval;
  return true;
}

function moveAndCollide(map: GameMap, b: Body): void {
  const edge = map.size / 2 - 4;
  const [fromX, fromZ] = [b.x, b.z];
  b.x = clamp(b.x + b.vx * DT, -edge, edge);
  b.z = clamp(b.z + b.vz * DT, -edge, edge);
  const depth = waterDepth(map, b.x, b.z);
  // Anyone already in too deep can still walk out.
  if (depth > MAX_WADE && depth > waterDepth(map, fromX, fromZ)) [b.x, b.z] = [fromX, fromZ];

  const radius = bodyRadius(b);
  const height = eyeHeight(b.stance) + 0.15;
  const vaulting = b.dive === Dive.Vault;
  // Being pushed out of one solid can move them toward the next.
  for (const box of solidsAround(map, b.x, b.z, 2)) {
    if (box.y + box.hy <= b.y + STEP_HEIGHT || box.y - box.hy >= b.y + height) continue;
    if (vaulting && box.y + box.hy <= b.vaultTop + 0.02) continue;
    const dx = b.x - box.x;
    const dz = b.z - box.z;
    const px = clamp(dx, -box.hx, box.hx);
    const pz = clamp(dz, -box.hz, box.hz);
    const ox = dx - px;
    const oz = dz - pz;
    const d2 = ox * ox + oz * oz;
    if (d2 >= radius * radius) continue;
    if (d2 > 1e-8) {
      const d = Math.sqrt(d2);
      b.x += (ox / d) * (radius - d);
      b.z += (oz / d) * (radius - d);
    } else if (box.hx - Math.abs(dx) < box.hz - Math.abs(dz)) {
      b.x = box.x + Math.sign(dx || 1) * (box.hx + radius);
    } else {
      b.z = box.z + Math.sign(dz || 1) * (box.hz + radius);
    }
  }

  if (map.level) {
    const low = vaulting ? b.vaultTop + 0.02 : b.y + LEVEL_STEP;
    // Whoever lies down is lower than a step, and walls stop them too.
    stayInside(map.level, b, fromX, fromZ, radius, low, Math.max(b.y + height, low + 0.2));
  }
  const floor = standingHeight(map, b.x, b.z, b.y);
  if (vaulting) {
    stepVaultHeight(map, b, terrainHeight(map, b.x, b.z, b.y));
    return;
  }
  b.vy -= 18 * DT;
  b.y += b.vy * DT;
  // Stick to slopes instead of hopping down them.
  if (b.y <= floor || b.y - floor < 0.25) {
    land(b, -b.vy);
    b.y = floor;
    b.vy = 0;
  }
}

/** Keep someone out of a level's walls, and from walking off where there is no floor to come down on. */
function stayInside(level: Level, b: Body, fromX: number, fromZ: number, radius: number, low: number, high: number): void {
  const inside = (x: number, z: number): { x: number; z: number; stuck: number } | null => {
    const at = { x, z };
    const stuck = level.pushOut(at, radius, low, high);
    const floor = level.floorAt(at.x, at.z, b.y);
    return floor && floor.y < b.y + LEVEL_STEP && floor.y > b.y - DEEPEST_STEP ? { ...at, stuck } : null;
  };
  const goal = inside(b.x, b.z);
  if (goal && goal.stuck < 0.01) {
    [b.x, b.z] = [goal.x, goal.z];
    return;
  }
  // Slide along the edge, or else stay.
  const here = inside(fromX, fromZ);
  if (!here && b.y > level.bottom) return;
  const ways = [inside(b.x, fromZ), inside(fromX, b.z)].filter((w) => w !== null && w.stuck < 0.01);
  const next = ways[0] ?? here ?? { x: fromX, z: fromZ };
  [b.x, b.z] = [next.x, next.z];
}

/** Up to the top, level across it, then down on the other side. */
function stepVaultHeight(map: GameMap, b: Body, ground: number): void {
  const climb = DIVE_TIME[Dive.Vault] * VAULT_CLIMB;
  b.vy = 0;
  if (b.diveTime < climb) {
    b.y = Math.max(ground, b.y + (b.vaultTop - b.y) * Math.min(1, DT / (climb - b.diveTime)));
    return;
  }
  if (isOver(map, b, b.vaultTop, ground)) return;
  const floor = standingHeight(map, b.x, b.z, b.y);
  b.y = Math.max(floor, b.y - VAULT_DROP * DT);
  // Let go of them still falling when the far side is lower.
  if (b.y > floor) b.vy = -VAULT_DROP;
}

/** What the selector of this gun is on. */
export function fireMode({ modes }: Weapon, buttons: number): FireMode | null {
  if (!modes) return null;
  const wanted = has(buttons, Button.Single) ? "semi" : has(buttons, Button.Burst) ? "burst" : "auto";
  return modes.includes(wanted) ? wanted : modes[0];
}

/** A burst that has begun goes on as if the trigger were still held, unless something keeps them from shooting. */
function finishBurst(b: Body, guns: Guns, input: Input): Input {
  const going = b.pulled > 0 && b.pulled < BURST && b.ammo > 0 && fireMode(gunIn(guns, b.slot), input.buttons) === "burst";
  return going ? { ...input, buttons: input.buttons | Button.Fire } : input;
}

/** Whether the trigger asks for another shot. */
function pullTrigger(b: Body, w: Weapon, input: Input): boolean {
  if (!has(input.buttons, Button.Fire)) {
    b.pulled = 0;
    return false;
  }
  const mode = fireMode(w, input.buttons);
  return b.pulled < (mode === "semi" ? 1 : mode === "burst" ? BURST : Infinity);
}

function stepWeapon(b: Body, w: Weapon, input: Input, turned: number): boolean {
  const trigger = pullTrigger(b, w, input);
  // May run one tick negative, so the average fire rate holds although ticks are coarser than shots.
  b.cooldown = Math.max(-DT, b.cooldown - DT);

  // The reticle opens when moving, turning or shooting and closes when steady.
  const speed = Math.hypot(b.vx, b.vz);
  const aiming = has(input.buttons, Button.Aim);
  const unsteady = (b.badArm > 0 ? ONE_ARM.spread : 0) + (b.badLeg > 0 && b.stance !== Stance.Prone ? LIMP.spread : 0);
  const floor = w.minSpread + w.maxSpread * ((aiming ? 0 : 0.18) * SPREAD_SCALE[b.stance] + unsteady);
  const wanted = clamp(floor + speed * 0.011 + turned * 0.12, 0, w.maxSpread);
  if (b.spread < wanted) b.spread = wanted;
  else b.spread = Math.max(wanted, b.spread - (w.settle * DT) / SPREAD_SCALE[b.stance]);

  if (b.swap > 0) return false;
  if (b.reloading > 0) {
    b.reloading = Math.max(0, b.reloading - (b.badArm > 0 ? DT / ONE_ARM.reload : DT));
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
  if (!trigger || b.cooldown > 0 || b.ammo === 0) return false;
  if (w.modes) b.pulled++;
  b.ammo--;
  b.cooldown += w.interval;
  return true;
}

/** After the shot leaves with the current spread, widen the cone for the next one. */
export function applyKick(b: Body, guns: Guns): void {
  const w = gunIn(guns, b.slot);
  b.spread = Math.min(w.maxSpread, b.spread + w.kick * SPREAD_SCALE[b.stance] * (b.badArm > 0 ? ONE_ARM.kick : 1));
}

export const sideOf = (buttons: number) => (has(buttons, Button.LeftShoulder) ? -1 : 1);

/** How far beside the eye the gun is held. */
export const GUN_SIDE = 0.16;

export function muzzlePosition(b: Body): Vec3 {
  const eye = eyePosition(b);
  const right = rightOf(b.yaw);
  const side = sideOf(b.buttons) * GUN_SIDE;
  return { x: eye.x + right.x * side, y: eye.y - 0.12, z: eye.z + right.z * side };
}

export const CAMERA_SIDE = 0.55;
export const CAMERA_RISE = 0.14;
/** Passengers look over the heads of whoever is sitting beside them. */
export const RIDER_CAMERA_RISE = 0.5;

/**
 * Start of the over-the-shoulder sight line. The camera sits further back on this same line,
 * so the reticle and the server agree on what is being aimed at. In first person it starts at the eye.
 */
export function sightOrigin(map: GameMap, b: Parameters<typeof eyePosition>[0] & Pick<Body, "buttons">, side = sideOf(b.buttons), rise = CAMERA_RISE): Vec3 {
  const pivot = eyePosition(b);
  if (has(b.buttons, Button.FirstPerson)) return pivot;
  pivot.y += rise;
  const sign = Math.sign(side || 1);
  const out = rightOf(b.yaw);
  const right = { x: out.x * sign, y: 0, z: out.z * sign };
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
  lean: number;
  rise: number;
  knock: number;
  fall: number;
  dive: DiveKind;
  diveTime: number;
}

/** Where carried grenades hang, from the middle of the hips, in metres: to the right, and behind. First the right back pocket, then the left. */
export const GRENADE_POCKETS = [[0.1, 0.15], [-0.1, 0.15], [0, 0.17]] as const;
/** How far beside the middle of a carried grenade a bullet still sets it off. A little more than the grenade itself. */
const GRENADE_REACH = 0.065;

/** Where a ray meets a grenade someone carries, and how far along. Only from behind or from the side, because the body covers them. */
export function rayPockets(o: Vec3, d: Vec3, s: Target, grenades: number): { t: number; at: Vec3 } | null {
  // How someone lies after a fall is up to each player's own physics, so there is no telling where they are then.
  if (grenades === 0 || s.life !== Life.Active || s.knock > 0) return null;
  const { chest, hips } = bodyPoints(s);
  const right = rightOf(s.dive === Dive.None ? s.yaw : s.fall);
  const length = Math.hypot(chest.x - hips.x, chest.y - hips.y, chest.z - hips.z) || 1;
  const up = { x: (chest.x - hips.x) / length, y: (chest.y - hips.y) / length, z: (chest.z - hips.z) / length };
  const back = { x: right.y * up.z - right.z * up.y, y: right.z * up.x - right.x * up.z, z: right.x * up.y - right.y * up.x };
  if (d.x * back.x + d.y * back.y + d.z * back.z > 0.2) return null;
  let best: { t: number; at: Vec3 } | null = null;
  for (const [aside, behind] of GRENADE_POCKETS.slice(0, grenades)) {
    const at = {
      x: hips.x + right.x * aside + back.x * behind,
      y: hips.y + right.y * aside + back.y * behind,
      z: hips.z + right.z * aside + back.z * behind,
    };
    const t = raySphere(o, d, at, GRENADE_REACH);
    if (t < (best?.t ?? Infinity)) best = { t, at };
  }
  return best;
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

/** Main points of the body, shared by hit tests and by the AI's idea of what it can see. */
export function bodyPoints(s: Omit<Target, "life">): { head: Vec3; chest: Vec3; hips: Vec3; feet: Vec3 } {
  if (s.dive !== Dive.None) {
    const go = aimDirection(s.fall, 0);
    const at = ({ f, y }: { f: number; y: number }): Vec3 => ({ x: s.x + go.x * f, y: s.y + y, z: s.z + go.z * f });
    const { head, chest, hips, feet } = divePoints(s.dive, s.diveTime / DIVE_TIME[s.dive]);
    return { head: at(head), chest: at(chest), hips: at(hips), feet: at(feet) };
  }
  if (s.knock > 0) {
    // Partway between their stance and lying along the fall, as the body goes down and gets up again.
    const up = bodyPoints({ ...s, knock: 0 });
    const f = aimDirection(s.fall, 0);
    const down = lyingShare(s.knock);
    const at = (from: Vec3, forward: number, height: number): Vec3 => ({
      x: lerp(from.x, s.x + f.x * forward, down),
      y: lerp(from.y, s.y + height, down),
      z: lerp(from.z, s.z + f.z * forward, down),
    });
    return { head: at(up.head, 0.75, 0.16), chest: at(up.chest, 0.45, 0.18), hips: at(up.hips, 0, 0.16), feet: at(up.feet, -0.8, 0.1) };
  }
  const f = aimDirection(s.yaw, 0);
  const right = rightOf(s.yaw);
  // Past a normal lean the whole upper body steps out.
  const bend = clamp(s.lean, -1, 1);
  const step = (s.lean - bend) * LEAN_REACH[s.stance];
  const reach = bend * LEAN_REACH[s.stance];
  const at = (forward: number, up: number, lean = 0): Vec3 => ({
    x: s.x + f.x * forward + right.x * (reach * lean + (lean > 0 ? step : 0)),
    y: s.y + up - Math.abs(s.lean) * LEAN_DROP * lean,
    z: s.z + f.z * forward + right.z * (reach * lean + (lean > 0 ? step : 0)),
  });
  if (s.stance === Stance.Prone) {
    return { head: at(0.55, 0.32, 1), chest: at(0.25, 0.22, 0.7), hips: at(-0.35, 0.2), feet: at(-1.1, 0.12) };
  }
  if (s.stance === Stance.Crouch) {
    const [chest, hips] = s.rise > 0 ? [0.95, 0.9] : [0.75, 0.45];
    return {
      head: at(0.1, 1.14 + s.rise, 1),
      chest: at(0.05, 0.85 + s.rise * chest, 0.7),
      hips: at(0, 0.5 + s.rise * hips, 0.2),
      feet: at(0, 0.15),
    };
  }
  return { head: at(0.03, 1.66, 1), chest: at(0, 1.35, 0.75), hips: at(0, 0.95, 0.25), feet: at(0, 0.12) };
}

/** `aside` is how far beside the spine the ray passes, seen from above. */
export function raySoldier(o: Vec3, d: Vec3, s: Target): { t: number; zone: HitZone; aside: number } | null {
  if (s.life !== Life.Active) return null;
  const { head, chest, hips, feet } = bodyPoints(s);
  const [x, z] = [(chest.x + hips.x) / 2 - o.x, (chest.z + hips.z) / 2 - o.z];
  const aside = Math.abs(x * d.z - z * d.x) / (Math.hypot(d.x, d.z) || 1);
  let best: { t: number; zone: HitZone; aside: number } | null = null;
  const test = (t: number, zone: HitZone) => {
    if (t < (best?.t ?? Infinity)) best = { t, zone, aside };
  };
  test(raySphere(o, d, head, 0.15), "head");
  test(rayCapsule(o, d, chest, hips, 0.24), "body");
  test(rayCapsule(o, d, hips, feet, 0.17), "legs");
  return best;
}
