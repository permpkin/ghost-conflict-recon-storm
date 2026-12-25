import { Hard, type Level, Part, parseLevel } from "./level";
import type { Vec3 } from "./math";
import { SURFACES } from "./surface";

/**
 * What the 3D level editor works on: polygons of any number of corners that share their points, so that moving one
 * point bends everything that meets there. `level-build.ts` turns it into a level that can be played.
 */

export interface Face {
  /** Numbers of its points, against the clock as seen from the front. */
  readonly corners: readonly number[];
  /** Number of its look in `LevelSource.looks`, or -1 for something that can't be seen. */
  readonly look: number;
  /** Flags from `Part`, or `BY_SLOPE`. */
  readonly part: number;
  /** Number of its surface, as in `Level.surfaces`. */
  readonly surface: number;
  /** Metres that the picture covers, for faces without a `uv` of their own. */
  readonly tile: number;
  /** Place on the picture for each corner, or null to lay it by size. */
  readonly uv: readonly number[] | null;
  /** Place on the picture laid over it (light, or the grain of the ground), for converted levels. */
  readonly over: readonly number[] | null;
  /** Light at each corner as red, green and blue, for converted levels. */
  readonly glow: readonly number[] | null;
}

export interface LevelSource {
  /** The converted level it started from, whose pictures, trees and sky it uses. */
  base: string | null;
  /** Names of looks: "own:" and one of the game's, or the name of a material in the base level. */
  looks: string[];
  /** x, y and z of each point. */
  points: number[];
  faces: Face[];
  /** Whether enemies are spread out anew each time it is saved, because nobody placed any. */
  scatter: boolean;
}

/** Instead of flags: floors are what is flat enough to stand on, and the rest are walls. Both stop bullets. */
export const BY_SLOPE = 128;
/** How far up a face has to point to be stood on, which is a slope of about 50 degrees. */
export const STANDS = 0.64;

/** Numbers that a face's surface can have. */
export const isSurface = (v: number) => v <= SURFACES.length || v === Hard.Metal || v === Hard.Wood;

export const pointAt = (points: ArrayLike<number>, i: number): Vec3 => ({ x: points[i * 3], y: points[i * 3 + 1], z: points[i * 3 + 2] });

/** Which way a polygon faces, with the length of twice its area. Bent ones get the average. */
export function facing(points: ArrayLike<number>, corners: readonly number[]): Vec3 {
  const n = { x: 0, y: 0, z: 0 };
  // Measured from its first corner, so that places far from the origin lose nothing to rounding.
  const [ox, oy, oz] = [points[corners[0] * 3], points[corners[0] * 3 + 1], points[corners[0] * 3 + 2]];
  for (let i = 1; i + 1 < corners.length; i++) {
    const [b, c] = [corners[i] * 3, corners[i + 1] * 3];
    const [ux, uy, uz] = [points[b] - ox, points[b + 1] - oy, points[b + 2] - oz];
    const [vx, vy, vz] = [points[c] - ox, points[c + 1] - oy, points[c + 2] - oz];
    n.x += uy * vz - uz * vy;
    n.y += uz * vx - ux * vz;
    n.z += ux * vy - uy * vx;
  }
  return n;
}

export function normalOf(points: ArrayLike<number>, corners: readonly number[]): Vec3 {
  const n = facing(points, corners);
  const length = Math.hypot(n.x, n.y, n.z) || 1;
  return { x: n.x / length, y: n.y / length, z: n.z / length };
}

/** Cut a polygon into triangles. Returns places in `corners`, three for each. */
export function triangulate(points: ArrayLike<number>, corners: readonly number[]): number[] {
  const count = corners.length;
  if (count === 3) return [0, 1, 2];
  const n = facing(points, corners);
  const size = [n.x, n.y, n.z].map(Math.abs);
  // Seen along the axis it faces most, with the same turn as from the front.
  const axis = size.indexOf(Math.max(...size));
  const [a, b] = [(axis + 1) % 3, (axis + 2) % 3];
  const sign = [n.x, n.y, n.z][axis] < 0 ? -1 : 1;
  const flat = corners.map((c) => [points[c * 3 + a], points[c * 3 + b] * sign]);
  const area = (i: number, j: number, k: number) =>
    (flat[j][0] - flat[i][0]) * (flat[k][1] - flat[i][1]) - (flat[j][1] - flat[i][1]) * (flat[k][0] - flat[i][0]);
  const long = (i: number, j: number) => (flat[j][0] - flat[i][0]) ** 2 + (flat[j][1] - flat[i][1]) ** 2;
  /** 0 for a sliver, more the rounder it is. */
  const shape = (i: number, j: number, k: number) => area(i, j, k) / (long(i, j) + long(j, k) + long(k, i) || 1);

  const left = Array.from(corners.keys());
  const out: number[] = [];
  while (left.length > 3) {
    let [best, at] = [1e-7, -1];
    for (let i = 0; i < left.length; i++) {
      const [p, q, r] = [left[(i + left.length - 1) % left.length], left[i], left[(i + 1) % left.length]];
      const round = shape(p, q, r);
      if (round <= best) continue;
      const holds = left.some((o) => o !== p && o !== q && o !== r && area(p, q, o) >= 0 && area(q, r, o) >= 0 && area(r, p, o) >= 0 &&
        // The same point can be passed twice.
        long(o, p) > 0 && long(o, q) > 0 && long(o, r) > 0);
      if (!holds) [best, at] = [round, i];
    }
    // Only corners on a straight line are left, or it crosses itself.
    if (at < 0) at = left.findIndex((q, i) => Math.abs(shape(left[(i + left.length - 1) % left.length], q, left[(i + 1) % left.length])) <= 1e-7);
    if (at < 0) at = 1;
    out.push(left[(at + left.length - 1) % left.length], left[at], left[(at + 1) % left.length]);
    left.splice(at, 1);
  }
  out.push(...left);
  return out;
}

/** What a face is for, as flags from `Part`. */
export function partOf(points: ArrayLike<number>, { part, corners }: Pick<Face, "part" | "corners">): number {
  if (part !== BY_SLOPE) return part;
  return (normalOf(points, corners).y > STANDS ? Part.Floor : Part.Wall) | Part.Shot;
}

// -- Files ---------------------------------------------------------------------

/** "GRLE" */
const MAGIC = 0x454c5247;
const VERSION = 1;
const LIMITS = { points: 2_000_000, faces: 1_000_000, corners: 65_535, looks: 4000, text: 1_000_000 } as const;
const pad = (size: number) => Math.ceil(size / 4) * 4;
const Has = { Uv: 1, Over: 2, Glow: 4 } as const;

/** A made level as it is stored: the level that is played, and the polygons it was built from. */
export interface MadeFile {
  /** Changes every time it is saved, to tell versions apart. */
  stamp: number;
  /** As from `packLevel`. */
  level: Uint8Array;
  source: LevelSource;
}

export function packMade({ stamp, level, source }: MadeFile): Uint8Array<ArrayBuffer> {
  const { faces, points } = source;
  const text = new TextEncoder().encode(JSON.stringify({ base: source.base, looks: source.looks, scatter: source.scatter }));
  const corners = faces.flatMap((f) => f.corners);
  const numbers = faces.flatMap((f) => [f.uv, f.over, f.glow].flatMap((l) => l ?? []));
  const lists = [
    Float32Array.from(points), Uint32Array.from(corners), Float32Array.from(numbers), Float32Array.from(faces, (f) => f.tile),
    Uint16Array.from(faces, (f) => f.corners.length), Int16Array.from(faces, (f) => f.look), Uint8Array.from(faces, (f) => f.part),
    Uint8Array.from(faces, (f) => f.surface), Uint8Array.from(faces, (f) => (f.uv ? Has.Uv : 0) | (f.over ? Has.Over : 0) | (f.glow ? Has.Glow : 0)),
  ];
  const head = [MAGIC, VERSION, stamp, level.byteLength, text.length, points.length / 3, faces.length, corners.length, numbers.length];
  const blocks = [Uint32Array.from(head), level, text, ...lists].map((l) => new Uint8Array(l.buffer, l.byteOffset, l.byteLength));
  const out = new Uint8Array(blocks.reduce((sum, b) => sum + pad(b.byteLength), 0));
  let at = 0;
  for (const b of blocks) {
    out.set(b, at);
    at += pad(b.byteLength);
  }
  return out;
}

const HEAD = 36;
function check(ok: boolean, what = "This isn't a level from the editor"): void {
  if (!ok) throw new Error(what);
}

/** The level inside a made one, to go through `parseLevel`, without looking at its polygons. Throws when it isn't one. */
function levelInside(bytes: ArrayBuffer): { stamp: number; level: ArrayBuffer } {
  check(bytes.byteLength >= HEAD);
  const [magic, version, stamp, size] = new Uint32Array(bytes, 0, 4);
  check(magic === MAGIC);
  check(version === VERSION, "This level was made with another version of the editor");
  check(HEAD + size <= bytes.byteLength, "The level ends too early");
  return { stamp, level: bytes.slice(HEAD, HEAD + size) };
}

/** The playable part of a made level. Throws when it isn't one. */
export function readMade(id: string, bytes: ArrayBuffer): Level {
  const { stamp, level } = levelInside(bytes);
  return Object.assign(parseLevel(id, level), { stamp });
}

/** Read a made level. Throws when it isn't one. The level inside still has to go through `parseLevel`. */
export function parseMade(bytes: ArrayBuffer): Omit<MadeFile, "level"> & { level: ArrayBuffer } {
  const { stamp, level } = levelInside(bytes);
  const [textSize, pointCount, faceCount, cornerCount, numberCount] = new Uint32Array(bytes, 16, 5);
  check(textSize <= LIMITS.text && pointCount <= LIMITS.points && faceCount <= LIMITS.faces, "The level is too large");
  let at = HEAD + pad(level.byteLength);
  const take = <T>(List: new (b: ArrayBuffer, from: number, count: number) => T, count: number, size: number): T => {
    check(at + count * size <= bytes.byteLength, "The level ends too early");
    const from = at;
    at += pad(count * size);
    return new List(bytes, from, count);
  };
  const { base, looks, scatter } = JSON.parse(new TextDecoder().decode(take(Uint8Array, textSize, 1))) as Record<string, unknown>;
  check(base === null || (typeof base === "string" && /^gr-[a-z0-9-]{1,40}$/.test(base)));
  check(Array.isArray(looks) && looks.length <= LIMITS.looks && looks.every((l) => typeof l === "string"));
  const points = Array.from(take(Float32Array, pointCount * 3, 4));
  check(points.every(Number.isFinite), "A point has no place");
  const corners = take(Uint32Array, cornerCount, 4);
  check(corners.every((c) => c < pointCount), "A polygon has no corner");
  const numbers = take(Float32Array, numberCount, 4);
  const tiles = take(Float32Array, faceCount, 4);
  const sizes = take(Uint16Array, faceCount, 2);
  const chosen = take(Int16Array, faceCount, 2);
  const parts = take(Uint8Array, faceCount, 1);
  const surfaces = take(Uint8Array, faceCount, 1);
  const has = take(Uint8Array, faceCount, 1);
  let [corner, number] = [0, 0];
  const list = (there: boolean, count: number): number[] | null => {
    if (!there) return null;
    check(number + count <= numberCount);
    return Array.from(numbers.subarray(number, (number += count)));
  };
  const faces = Array.from({ length: faceCount }, (_, i): Face => {
    const n = sizes[i];
    check(n >= 3 && corner + n <= cornerCount && chosen[i] >= -1 && chosen[i] < (looks as string[]).length && isSurface(surfaces[i]));
    check((parts[i] === BY_SLOPE || parts[i] < 8) && tiles[i] > 0 && Number.isFinite(tiles[i]));
    return {
      corners: Array.from(corners.subarray(corner, (corner += n))), look: chosen[i], part: parts[i], surface: surfaces[i], tile: tiles[i],
      uv: list(Boolean(has[i] & Has.Uv), n * 2), over: list(Boolean(has[i] & Has.Over), n * 2), glow: list(Boolean(has[i] & Has.Glow), n * 3),
    };
  });
  check(corner === cornerCount && number === numberCount);
  return { stamp, level, source: { base: base as string | null, looks: looks as string[], scatter: scatter === true, points, faces } };
}

/** What the list of made levels shows. */
export interface MadeEntry {
  id: string;
  name: string;
  /** Time of the last change, in milliseconds. */
  updated: number;
}

export const newMadeId = () => `my-${crypto.randomUUID()}`;
