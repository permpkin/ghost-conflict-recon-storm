import { type Level, Part } from "../../shared/level";
import type { Face, LevelSource } from "../../shared/level-source";
import { hasArea, joinPairs } from "./shape";

/** What is drawn of a converted level with one material. */
export interface Drawn {
  look: string;
  position: ArrayLike<number>;
  uv: ArrayLike<number>;
  over: ArrayLike<number> | null;
  glow: ArrayLike<number> | null;
  /** Corners of the triangles. */
  index: ArrayLike<number>;
}

/** Points closer together than this are the same one. */
const SAME = 0.001;

/**
 * Turn a converted level into polygons to edit. What is drawn and what stops people come in separate files, but mostly
 * are the same triangles, so those become one face again. What stops people unseen gets a face without a look.
 */
export function importLevel(level: Level, drawn: readonly Drawn[]): LevelSource {
  const points: number[] = [];
  const known = new Map<string, number>();
  const point = (list: ArrayLike<number>, i: number): number => {
    const place = [list[i * 3], list[i * 3 + 1], list[i * 3 + 2]];
    const key = place.map((v) => Math.round(v / SAME)).join();
    let n = known.get(key);
    if (n === undefined) {
      known.set(key, (n = known.size));
      points.push(...place);
    }
    return n;
  };
  const keyOf = (corners: readonly number[]) => corners.toSorted((a, b) => a - b).join();

  const { mesh, parts, surfaces } = level;
  const solid = new Map<string, number[]>();
  const cornersOf = (t: number) => [0, 1, 2].map((k) => point(mesh.points, mesh.corners[t * 3 + k]));
  for (let t = 0; t < parts.length; t++) {
    const key = keyOf(cornersOf(t));
    const list = solid.get(key);
    if (list) list.push(t);
    else solid.set(key, [t]);
  }

  const looks: string[] = [];
  const faces: Face[] = [];
  const used = new Uint8Array(parts.length);
  for (const d of drawn) {
    let look = looks.indexOf(d.look);
    if (look < 0) look = looks.push(d.look) - 1;
    for (let i = 0; i < d.index.length; i += 3) {
      const three = [d.index[i], d.index[i + 1], d.index[i + 2]];
      const corners = three.map((v) => point(d.position, v));
      if (new Set(corners).size < 3 || !hasArea(points, corners)) continue;
      const t = solid.get(keyOf(corners))?.find((s) => !used[s]);
      if (t !== undefined) used[t] = 1;
      const take = (list: ArrayLike<number> | null, size: number) => list && three.flatMap((v) => Array.from({ length: size }, (_, k) => list[v * size + k]));
      faces.push({
        corners, look, part: t === undefined ? 0 : parts[t], surface: t === undefined ? 0 : surfaces[t], tile: 2,
        uv: take(d.uv, 2), over: take(d.over, 2), glow: take(d.glow, 3),
      });
    }
  }
  for (let t = 0; t < parts.length; t++) {
    const corners = cornersOf(t);
    if (used[t] || !(parts[t] & (Part.Floor | Part.Wall | Part.Shot)) || new Set(corners).size < 3 || !hasArea(points, corners)) continue;
    faces.push({ corners, look: -1, part: parts[t], surface: surfaces[t], tile: 2, uv: null, over: null, glow: null });
  }
  return { base: level.id, looks, points, faces: joinPairs(points, faces), scatter: false };
}
