import type { Level } from "./level";
import { type Box, type GameMap, rayBox, standingHeight, waterDepth } from "./map";
import { aimDirection, clamp, type Vec3 } from "./math";
import { type Body, BODY_RADIUS, Button, DT, eyePosition, has, type Input, sideOf, Stance } from "./soldier";
import { solidsAround } from "./solids";

/** How far away a soldier can catch hold of cover, and how far it may be before they lose it. */
export const GRAB = 0.9;
const HOLD = 0.45;
/** Shorter things than this don't hide anyone. */
const MIN_TOP = 0.7;
/** Up to this height a crouched soldier can rise and shoot over the top. */
export const OVER_TOP = 1.45;
/** From this height a soldier can stand behind it. */
export const STAND_TOP = 1.8;
/** How far behind the end of a wall a soldier stays, in metres. */
const INSET = 0.3;
/** Ends further away than this can't be leaned around. */
const REACH = 0.75;
const PULL_SPEED = 2.2;
/** Locked to cover, a soldier takes up less room, so they really do sit against it. */
const TUCKED_RADIUS = 0.24;
/** Half the width of posts, which hide nobody. */
const TOO_THIN = 0.1;
/** Half the thickness of the walls of a level, which are only surfaces. */
const THIN = 0.04;
/** Top of the head when crouched, plus a little to spare. */
const CROUCHED = 1.31;
const CROUCHED_EYE = 1.12;
/** Eyes this far above the top see and shoot over it. */
const CLEARANCE = 0.27;
const TALLEST_EYE = 1.62;
/** Full lean round a corner. Without cover it is 1. */
export const COVER_LEAN = 1.5;

export const Cover = { None: 0, Low: 1, High: 2 } as const;
export type CoverKind = 0 | 1 | 2;
/** Out of cover to the left (-1), to the right (1) or over the top (2). */
export type Peek = -1 | 0 | 1 | 2;

/** An upright block, turned by the angle whose sine and cosine are given. */
export interface CoverSolid {
  x: number;
  z: number;
  sin: number;
  cos: number;
  hx: number;
  hz: number;
  low: number;
  high: number;
  /** Distance a tucked soldier keeps from it. */
  room: number;
  ray(o: Vec3, d: Vec3, max: number): number;
}

/** The side of something solid, as seen by the soldier against it. */
export interface Face {
  /** Unit direction into the cover. */
  nx: number;
  nz: number;
  /** Direction to the closest point, which differs from the above when going round a corner. */
  x: number;
  z: number;
  gap: number;
  /** Free space to the closest point of it. The same as `gap` unless they are past its end. */
  near: number;
  /** Height above the soldier's feet. */
  top: number;
  /** Distance to where the cover ends on either hand, facing it. Negative when past the end. */
  left: number;
  right: number;
}

export interface CoverSpot {
  x: number;
  y: number;
  z: number;
  /** Unit direction into the cover. */
  nx: number;
  nz: number;
  top: number;
}

type Spot = Pick<Vec3, "x" | "y" | "z">;

export const bodyRadius = (b: { coverX: number; coverZ: number }) =>
  BODY_RADIUS + (TUCKED_RADIUS - BODY_RADIUS) * Math.min(1, Math.hypot(b.coverX, b.coverZ));

/** Everything near a spot that is tall enough to matter, including parts held up by others. */
export function solidsNear(map: GameMap, at: Spot, reach: number, vehicles: readonly CoverSolid[] = []): CoverSolid[] {
  const near = (s: { x: number; z: number }, hx: number, hz: number) =>
    Math.abs(s.x - at.x) < hx + reach && Math.abs(s.z - at.z) < hz + reach;
  const out: CoverSolid[] = [];
  for (const b of solidsAround(map, at.x, at.z, reach)) {
    if (b.kind === "glass" || Math.max(b.hx, b.hz) < TOO_THIN || !near(b, b.hx, b.hz) || b.y + b.hy < at.y + MIN_TOP || b.y - b.hy > at.y + 2.2) continue;
    out.push({
      x: b.x, z: b.z, sin: 0, cos: 1, hx: b.hx, hz: b.hz, low: b.y - b.hy, high: b.y + b.hy,
      room: TUCKED_RADIUS, ray: (o, d, max) => rayBox(o, d, b, max),
    });
  }
  for (const v of map.level ? [...vehicles, ...coversOf(map.level)(at.x, at.z, reach)] : vehicles) {
    const wide = Math.max(v.hx, v.hz);
    if (near(v, wide, wide) && v.high > at.y + MIN_TOP && v.low < at.y + 1) out.push(v);
  }
  return out;
}

/** Side of a tile in metres. */
const TILE = 8;
const known = new WeakMap<Level, (x: number, z: number, reach: number) => CoverSolid[]>();

/** Finds the walls of a level to take cover behind around a spot, and some further away. */
function coversOf(level: Level): (x: number, z: number, reach: number) => CoverSolid[] {
  const before = known.get(level);
  if (before) return before;
  const tiles = new Map<string, CoverSolid[]>();
  const tile = (v: number) => Math.floor(v / TILE);
  for (const [x, z, yaw, half, low, high] of level.info.covers) {
    const [sin, cos] = [Math.sin(yaw), Math.cos(yaw)];
    const box: Box = { x: 0, y: (low + high) / 2, z: 0, hx: half, hy: (high - low) / 2, hz: THIN, kind: "wall" };
    const s: CoverSolid = {
      x, z, sin, cos, hx: half, hz: THIN, low, high, room: TUCKED_RADIUS,
      // Turn the ray instead of the wall.
      ray: (o, d, max) => {
        const [ox, oz] = toLocal(s, o.x, o.z);
        return rayBox({ x: ox, y: o.y, z: oz }, { x: d.x * cos - d.z * sin, y: d.y, z: d.x * sin + d.z * cos }, box, max);
      },
    };
    const [wx, wz] = [Math.abs(cos) * half + THIN, Math.abs(sin) * half + THIN];
    for (let tz = tile(z - wz); tz <= tile(z + wz); tz++) {
      for (let tx = tile(x - wx); tx <= tile(x + wx); tx++) {
        const key = `${tx},${tz}`;
        tiles.set(key, [...(tiles.get(key) ?? []), s]);
      }
    }
  }
  const find = (x: number, z: number, reach: number) => {
    const found = new Set<CoverSolid>();
    for (let tz = tile(z - reach); tz <= tile(z + reach); tz++) {
      for (let tx = tile(x - reach); tx <= tile(x + reach); tx++) for (const s of tiles.get(`${tx},${tz}`) ?? []) found.add(s);
    }
    return [...found];
  };
  known.set(level, find);
  return find;
}

const standsAt = (s: CoverSolid, y: number) => s.low <= y + 0.45 && s.high >= y + MIN_TOP;
const contains = (s: CoverSolid, x: number, z: number, margin: number) => {
  const [lx, lz] = toLocal(s, x, z);
  return Math.abs(lx) <= s.hx + margin && Math.abs(lz) <= s.hz + margin;
};

function toLocal(s: CoverSolid, x: number, z: number): [number, number] {
  const [dx, dz] = [x - s.x, z - s.z];
  return [dx * s.cos - dz * s.sin, dx * s.sin + dz * s.cos];
}
const turned = (s: CoverSolid, x: number, z: number): [number, number] => [x * s.cos + z * s.sin, -x * s.sin + z * s.cos];

/** Height of whatever is stacked at one place, up to the first opening. */
function topAt(solids: readonly CoverSolid[], x: number, z: number, y: number): number {
  const here = solids.filter((s) => contains(s, x, z, 0.02)).sort((a, b) => a.low - b.low);
  let top = y;
  for (const s of here) if (s.low <= Math.max(top, y + 0.45) + 0.1) top = Math.max(top, s.high);
  return top - y;
}

/** How far the cover goes on in direction (`tx`, `tz`), across neighbours that line up. */
function endOf(solids: readonly CoverSolid[], at: Spot, face: { x: number; z: number; depth: number }, end: number, tx: number, tz: number): number {
  for (let i = 0; i < 8 && end < 1.5; i++) {
    const deep = face.depth + 0.04;
    const x = at.x + tx * (end + 0.06) + face.x * deep;
    const z = at.z + tz * (end + 0.06) + face.z * deep;
    const next = solids.find((s) => s.sin === 0 && standsAt(s, at.y) && contains(s, x, z, 0.03));
    if (!next) break;
    const further = Math.abs(tx) > 0.5 ? (next.x - at.x) * tx + next.hx : (next.z - at.z) * tz + next.hz;
    if (further <= end + 0.01) break;
    end = further;
  }
  return end;
}

function faceOf(solids: readonly CoverSolid[], s: CoverSolid, at: Spot, held: { x: number; z: number } | null): Face | null {
  const [lx, lz] = toLocal(s, at.x, at.z);
  const [ox, oz] = [Math.abs(lx) - s.hx, Math.abs(lz) - s.hz];
  if (ox <= 0 && oz <= 0) return null;
  const inX = turned(s, -Math.sign(lx || 1), 0);
  const inZ = turned(s, 0, -Math.sign(lz || 1));
  const corner = ox > 0 && oz > 0;
  const useX = corner && held ? inX[0] * held.x + inX[1] * held.z > inZ[0] * held.x + inZ[1] * held.z : ox > oz;
  // With the middle of a wall gone, stay on this side of what is left instead of stepping into the gap.
  const loose = corner && held !== null && Math.max(ox, oz) > s.room + 0.12;
  const [nx, nz] = useX ? inX : inZ;
  const depth = useX ? ox : oz;
  let [x, z, d] = [nx, nz, depth];
  if (corner && !loose) {
    d = Math.hypot(ox, oz);
    [x, z] = [(inX[0] * ox + inZ[0] * oz) / d, (inX[1] * ox + inZ[1] * oz) / d];
  }
  // To the right when facing the cover.
  const [tx, tz] = [-nz, nx];
  const half = useX ? s.hz : s.hx;
  const along = (at.x - s.x) * tx + (at.z - s.z) * tz;
  const face = { x: nx, z: nz, depth };
  const straight = s.sin === 0;
  const right = straight ? endOf(solids, at, face, half - along, tx, tz) : half - along;
  const left = straight ? endOf(solids, at, face, half + along, -tx, -tz) : half + along;
  const onto = clamp(along, -half + 0.02, half - 0.02) - along;
  const inside = depth + 0.03;
  const top = topAt(solids, at.x + tx * onto + nx * inside, at.z + tz * onto + nz * inside, at.y);
  return { nx, nz, x, z, gap: d - s.room, near: Math.hypot(Math.max(0, ox), Math.max(0, oz)) - s.room, top, left, right };
}

/** The cover a soldier would hold on to from here. `held` is the direction of what they already hold. */
export function findFace(solids: readonly CoverSolid[], at: Spot, reach: number, held: { x: number; z: number } | null = null): Face | null {
  let best: Face | null = null;
  for (const s of solids) {
    if (!standsAt(s, at.y)) continue;
    const f = faceOf(solids, s, at, held);
    if (!f || f.near > reach || (best && f.near >= best.near)) continue;
    if (held && f.x * held.x + f.z * held.z < 0.3) continue;
    best = f;
  }
  return best;
}

/** Whether a soldier here would catch hold of the cover in direction (`nx`, `nz`), and not of something closer to them. */
export function catches(map: GameMap, at: Spot, { nx, nz }: { nx: number; nz: number }, vehicles: readonly CoverSolid[], reach = GRAB): boolean {
  const face = findFace(solidsNear(map, at, 1.8, vehicles), at, reach);
  return face !== null && face.nx * nx + face.nz * nz > 0.7;
}

/** How far to shuffle to the right to be hidden behind the cover and not stick out at its end. */
function shuffle({ left, right }: Face): number {
  if (left + right < 2 * INSET) return (right - left) / 2;
  if (right < INSET) return right - INSET;
  return left < INSET ? INSET - left : 0;
}

export const kindOf = (top: number): CoverKind => (top >= STAND_TOP ? Cover.High : Cover.Low);

/** What a soldier is holding on to this tick, or null. */
export function coverFor(map: GameMap, b: Body, vehicles: readonly CoverSolid[]): { face: Face; solids: CoverSolid[] } | null {
  const solids = solidsNear(map, b, 1.8, vehicles);
  const settled = Math.hypot(b.coverX, b.coverZ);
  const held = b.cover !== Cover.None && settled > 0 ? { x: b.coverX / settled, z: b.coverZ / settled } : null;
  // While still sliding in, it may be as far off as it was when they caught hold.
  const face = findFace(solids, b, held && settled > 0.8 ? HOLD : GRAB, held);
  return face && { face, solids };
}

/** Speed along and into the cover. `moveX` and `moveZ` are where the soldier wants to go, in world space. */
export function slideAlong(b: Body, face: Face, moveX: number, moveZ: number, speed: number, grip: number): void {
  const [tx, tz] = [-face.z, face.x];
  const along = moveX * tx + moveZ * tz;
  const toward = moveX * face.nx + moveZ * face.nz;
  let v = b.vx * tx + b.vz * tz;
  v += (along * speed - v) * grip;
  // Pushing into the cover as well goes round its end. Otherwise stop there.
  if (toward < 0.3 || Math.abs(along) < 0.05) {
    v = clamp(v, -Math.max(0, face.left - INSET) / DT, Math.max(0, face.right - INSET) / DT);
    v += clamp(shuffle(face) * 9, -2, 2);
  }
  // Someone arriving at a run slides the last bit.
  const closing = b.vx * face.x + b.vz * face.z;
  const pull = clamp(face.gap / DT, 0, Math.max(PULL_SPEED, closing * 0.96));
  b.vx = tx * v + face.x * pull;
  b.vz = tz * v + face.z * pull;
}

/** Follow the cover with the body, or straighten up after letting go. */
export function settleCover(b: Body, face: Face | null): void {
  const ease = 1 - Math.exp(-9 * DT);
  b.coverX += ((face?.x ?? 0) - b.coverX) * ease;
  b.coverZ += ((face?.z ?? 0) - b.coverZ) * ease;
  if (!face && Math.hypot(b.coverX, b.coverZ) < 0.01) b.coverX = b.coverZ = 0;
}

/** Head height compared with a normal crouch, tucked below the top or looking over it. */
export function riseFor(top: number, peek: Peek): number {
  if (top >= OVER_TOP) return 0;
  if (peek === 2) return Math.min(TALLEST_EYE, top + CLEARANCE) - CROUCHED_EYE;
  return peek === 0 ? Math.min(0, top - CROUCHED) : 0;
}

/** Whether the cover itself is out of the way of a shot from this position. */
export function isClear(solids: readonly CoverSolid[], eye: Vec3, yaw: number, pitch: number): boolean {
  const dir = aimDirection(yaw, clamp(pitch, -0.2, 0.6));
  // The muzzle is lower than the eye.
  const from = { ...eye, y: eye.y - 0.13 };
  return !solids.some((s) => s.ray(from, dir, 1.7) < 1.7);
}

/** Which way to come out for a clear shot: the side the player leans to first, then over the top. */
export function choosePeek(b: Body, face: Face, solids: readonly CoverSolid[], input: Input): Peek {
  const look = aimDirection(input.yaw, 0);
  // Looking away from the cover needs no peeking.
  if (look.x * face.nx + look.z * face.nz < 0.2) return 0;
  const stance = face.top >= STAND_TOP ? input.stance : Stance.Crouch;
  const works = (peek: Peek): boolean => {
    if (peek === 0 || (peek === 2 && face.top >= OVER_TOP)) return false;
    if (peek !== 2 && (peek === 1 ? face.right : face.left) > REACH) return false;
    const pose = { ...b, yaw: input.yaw, stance, lean: peek === 2 ? 0 : peek * COVER_LEAN, rise: riseFor(face.top, peek) };
    return isClear(solids, eyePosition(pose), input.yaw, input.pitch);
  };
  const side = sideOf(input.buttons);
  // Stay with a choice that still works, unless the player asks for the other side.
  if (b.peek !== 0 && !(has(input.buttons, Button.Lean) && b.peek !== side) && works(b.peek)) return b.peek;
  const other = -side as Peek;
  return ([side, 2, other] as Peek[]).find(works) ?? 0;
}

/**
 * The place in cover closest to `aim`, on a side of it that faces `from`. Near an end it snaps to the end,
 * which is where a soldier can lean out.
 */
export function coverSpot(map: GameMap, aim: { x: number; y?: number; z: number }, from: { x: number; z: number }, reach: number, vehicles: readonly CoverSolid[] = []): CoverSpot | null {
  const ground = (x: number, z: number, near: number) => standingHeight(map, x, z, near);
  const base = ground(aim.x, aim.z, map.level ? (aim.y ?? Infinity) : -Infinity);
  const solids = solidsNear(map, { ...aim, y: base }, reach + 1.8, vehicles);
  let best: (CoverSpot & { d: number }) | null = null;
  for (const s of solids) {
    if (!standsAt(s, base)) continue;
    const [ax, az] = toLocal(s, aim.x, aim.z);
    const [fx, fz] = toLocal(s, from.x, from.z);
    for (const [out, side] of [["x", 1], ["x", -1], ["z", 1], ["z", -1]] as const) {
      if ((out === "x" ? fx * side - s.hx : fz * side - s.hz) < 0.05) continue;
      const lx = out === "x" ? side * (s.hx + s.room + 0.01) : clamp(ax, -s.hx, s.hx);
      const lz = out === "z" ? side * (s.hz + s.room + 0.01) : clamp(az, -s.hz, s.hz);
      const [dx, dz] = turned(s, lx, lz);
      const p = { x: s.x + dx, z: s.z + dz };
      if (Math.hypot(p.x - aim.x, p.z - aim.z) >= Math.min(reach, best?.d ?? Infinity)) continue;
      const spot = tidy(map, solids, s, { ...p, y: ground(p.x, p.z, base) });
      if (!spot) continue;
      const d = Math.hypot(spot.x - aim.x, spot.z - aim.z);
      if (d < Math.min(reach + 0.6, best?.d ?? Infinity)) best = { ...spot, d };
    }
  }
  if (!best) return null;
  const { d: _, ...spot } = best;
  return spot;
}

/** Whether someone still on their feet can get to a place in cover, without squeezing past something beside it. */
export function hasRoom(solids: readonly CoverSolid[], at: Spot, { nx, nz }: { nx: number; nz: number }): boolean {
  const back = BODY_RADIUS - TUCKED_RADIUS;
  const [x, z] = [at.x - nx * back, at.z - nz * back];
  return !solids.some((s) => s.low < at.y + 1.6 && contains(s, x, z, BODY_RADIUS - 0.04));
}

/** Move a spot to where the soldier would come to rest, or null when there is no room for them. */
function tidy(map: GameMap, solids: readonly CoverSolid[], s: CoverSolid, p: Spot): CoverSpot | null {
  if (!standsAt(s, p.y)) return null;
  const face = faceOf(solids, s, p, null);
  if (!face) return null;
  let by = shuffle(face);
  if (by === 0 && Math.min(face.left, face.right) < 1) by = face.right < face.left ? face.right - INSET : INSET - face.left;
  const x = p.x - face.nz * by;
  const z = p.z + face.nx * by;
  const edge = map.size / 2 - 4;
  if (Math.abs(x) > edge || Math.abs(z) > edge || waterDepth(map, x, z) > 0.6) return null;
  const y = standingHeight(map, x, z, p.y);
  if (Math.abs(y - p.y) > 0.5) return null;
  if (map.level && (map.level.placeAt(x - face.nx * 0.45, z - face.nz * 0.45, y, 0.5) === null || map.level.isBlocked({ x, z }, s.room - 0.06, y + 0.4, y + 1.1))) return null;
  if (solids.some((o) => o.low < y + 1.1 && contains(o, x, z, o.room - 0.04)) || !hasRoom(solids, { x, y, z }, face)) return null;
  const { top } = faceOf(solids, s, { x, y, z }, null) ?? face;
  return top < MIN_TOP ? null : { x, y, z, nx: face.nx, nz: face.nz, top };
}
