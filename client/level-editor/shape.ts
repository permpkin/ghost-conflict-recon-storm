import { type Face, facing, normalOf } from "../../shared/level-source";
import type { Vec3 } from "../../shared/math";
import type { EditMesh } from "./mesh";

/** What can be done to the polygons. Everything here has to run inside a change of the mesh. */

type Mesh = EditMesh<unknown>;
/** Two points, the lower number first. */
export type Side = readonly [a: number, b: number];
export const sideKey = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`);
export const sidesOf = ({ corners }: Pick<Face, "corners">): Side[] => corners.map((a, i) => [a, corners[(i + 1) % corners.length]]);
export const pointsOf = (mesh: Mesh, faces: Iterable<number>): Set<number> => new Set([...faces].flatMap((f) => mesh.face(f).corners));

const PER_CORNER = { uv: 2, over: 2, glow: 3 } as const;
type Lists = Pick<Face, "uv" | "over" | "glow">;
/** What a face has at each corner, worked out anew from that of its old corners. */
const relist = (face: Lists, make: (list: readonly number[], size: number) => number[]): Lists => {
  const out = { uv: null, over: null, glow: null } as Record<keyof Lists, number[] | null>;
  for (const name of ["uv", "over", "glow"] as const) if (face[name]) out[name] = make(face[name], PER_CORNER[name]);
  return out;
};
/** A face with only some of its corners, or with them in another order. `keep` has their places in the list. */
const pick = (face: Face, keep: readonly number[]): Face => ({
  ...face, corners: keep.map((k) => face.corners[k]), ...relist(face, (list, size) => keep.flatMap((k) => list.slice(k * size, (k + 1) * size))),
});
/** Without anything from a converted level that only suits the place it had. */
const plain = (face: Face): Face => ({ ...face, uv: null, over: null, glow: null });

/** Put a new point on the side between two others, in every face there. `t` is how far along from `a`. */
export function splitSide(mesh: Mesh, a: number, b: number, t = 0.5): number {
  const faces = mesh.along(a, b);
  const [p, q] = [mesh.at(a), mesh.at(b)];
  const middle = mesh.addPoint(p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t);
  for (const i of faces) {
    let face = mesh.face(i);
    // From the back, so that the places before it stay the same.
    for (let k = face.corners.length - 1; k >= 0; k--) {
      const next = (k + 1) % face.corners.length;
      const [from, to] = [face.corners[k], face.corners[next]];
      if (!((from === a && to === b) || (from === b && to === a))) continue;
      const share = from === a ? t : 1 - t;
      face = {
        ...face, corners: face.corners.toSpliced(k + 1, 0, middle),
        ...relist(face, (list, size) => list.toSpliced((k + 1) * size, 0, ...Array.from({ length: size }, (_, j) => list[k * size + j] + (list[next * size + j] - list[k * size + j]) * share))),
      };
    }
    mesh.setFace(i, face);
  }
  return middle;
}

/** Cut a face in two between two of its points. Returns the new face, or null when they are neighbours. */
export function splitFace(mesh: Mesh, i: number, a: number, b: number): number | null {
  const face = mesh.face(i);
  const n = face.corners.length;
  const [from, to] = [face.corners.indexOf(a), face.corners.indexOf(b)].sort((x, y) => x - y);
  if (from < 0 || to - from < 2 || (from === 0 && to === n - 1)) return null;
  const all = Array.from({ length: n }, (_, k) => k);
  const other = pick(face, [...all.slice(to), ...all.slice(0, from + 1)]);
  mesh.setFace(i, pick(face, all.slice(from, to + 1)));
  return mesh.addFace(other);
}

/** Cut every face that has two or more of these points, from one to the next. Returns how many cuts were made. */
export function connect(mesh: Mesh, points: ReadonlySet<number>): number {
  let cuts = 0;
  const open = [...new Set([...points].flatMap((p) => [...mesh.facesAt(p)]))];
  for (let i = open.pop(); i !== undefined; i = open.pop()) {
    const mine = mesh.face(i).corners.filter((c) => points.has(c));
    for (let k = 0; k + 1 < mine.length; k++) {
      const made = splitFace(mesh, i, mine[k], mine[k + 1]);
      if (made === null) continue;
      cuts++;
      open.push(i, made);
      break;
    }
  }
  return cuts;
}

/** Cut each face into one four-sided piece per corner. Returns all the pieces. */
export function subdivide(mesh: Mesh, faces: Iterable<number>): number[] {
  const list = [...faces];
  const before = new Map(list.map((i) => [i, new Set(mesh.face(i).corners)]));
  const sides = new Map(list.flatMap((i) => sidesOf(mesh.face(i))).map((s) => [sideKey(...s), s]));
  for (const [a, b] of sides.values()) splitSide(mesh, a, b);
  const out: number[] = [];
  for (const i of list) {
    const face = mesh.face(i);
    const n = face.corners.length;
    const old = before.get(i)!;
    const middle = mesh.addPoint(...centre(face.corners.map((c) => mesh.at(c))));
    const average = relist(face, (list, size) => Array.from({ length: size }, (_, j) => face.corners.reduce((sum, _c, k) => sum + list[k * size + j], 0) / n));
    mesh.setFace(i, null);
    for (const [k, c] of face.corners.entries()) {
      if (!old.has(c)) continue;
      const three = pick(face, [(k + n - 1) % n, k, (k + 1) % n]);
      const add = (name: keyof Lists) => three[name] && [...three[name], ...average[name]!];
      out.push(mesh.addFace({ ...three, corners: [...three.corners, middle], uv: add("uv"), over: add("over"), glow: add("glow") }));
    }
  }
  return out;
}

/** Push faces out along the way they face, with new sides around them. Returns the sides. */
export function extrude(mesh: Mesh, faces: Iterable<number>, by: number): number[] {
  const list = [...faces];
  const rim = new Map<string, { side: Side; face: Face }>();
  for (const i of list) {
    const face = mesh.face(i);
    for (const side of sidesOf(face)) {
      const key = sideKey(...side);
      // A side between two of the faces is inside, not on the rim.
      if (!rim.delete(key)) rim.set(key, { side, face });
    }
  }
  const way = new Map<number, Vec3>();
  for (const i of list) {
    const n = normalOf(mesh.points, mesh.face(i).corners);
    for (const c of mesh.face(i).corners) {
      const sum = way.get(c) ?? { x: 0, y: 0, z: 0 };
      way.set(c, { x: sum.x + n.x, y: sum.y + n.y, z: sum.z + n.z });
    }
  }
  const lifted = new Map<number, number>();
  for (const [c, n] of way) {
    const [x, y, z] = mesh.at(c);
    const length = Math.hypot(n.x, n.y, n.z) || 1;
    lifted.set(c, mesh.addPoint(x + (n.x / length) * by, y + (n.y / length) * by, z + (n.z / length) * by));
  }
  for (const i of list) {
    const face = mesh.face(i);
    mesh.setFace(i, { ...face, corners: face.corners.map((c) => lifted.get(c)!) });
  }
  return [...rim.values()].map(({ side: [a, b], face }) => mesh.addFace({ ...plain(face), corners: [a, b, lifted.get(b)!, lifted.get(a)!] }));
}

/** Add a face to each side, reaching from there by `by`. Returns the sides at the other end. */
export function extend(mesh: Mesh, sides: Iterable<Side>, by: readonly [number, number, number], like: Omit<Face, "corners" | "uv" | "over" | "glow">): Side[] {
  const copies = new Map<number, number>();
  const copy = (p: number) => {
    const [x, y, z] = mesh.at(p);
    if (!copies.has(p)) copies.set(p, mesh.addPoint(x + by[0], y + by[1], z + by[2]));
    return copies.get(p)!;
  };
  return [...sides].map(([a, b]): Side => {
    const [next] = mesh.along(a, b);
    const face = next === undefined ? null : mesh.face(next);
    // Goes along the side the other way than the face that is there, so that both show the same way.
    const forward = face !== null && face.corners[(face.corners.indexOf(a) + 1) % face.corners.length] === b;
    const [p, q] = forward ? [b, a] : [a, b];
    mesh.addFace({ ...plain({ ...like, ...face } as Face), corners: [p, q, copy(q), copy(p)] });
    return [copy(p), copy(q)];
  });
}

/** Copy faces, with points of their own. */
export function duplicate(mesh: Mesh, faces: Iterable<number>): number[] {
  const copies = new Map<number, number>();
  const copy = (c: number) => {
    if (!copies.has(c)) copies.set(c, mesh.addPoint(...mesh.at(c)));
    return copies.get(c)!;
  };
  return [...faces].map((i) => mesh.addFace({ ...mesh.face(i), corners: mesh.face(i).corners.map(copy) }));
}

/** Turn faces around, so that they are seen from the other side. */
export function flip(mesh: Mesh, faces: Iterable<number>): void {
  for (const i of faces) mesh.setFace(i, pick(mesh.face(i), mesh.face(i).corners.map((_, k) => k).reverse()));
}

/** Bring points together in one place. Faces that are left without a surface go. */
export function weld(mesh: Mesh, points: Iterable<number>): number {
  const [first, ...rest] = points;
  const middle = centre([first, ...rest].map((p) => mesh.at(p)));
  const gone = new Set(rest);
  for (const i of new Set(rest.flatMap((p) => [...mesh.facesAt(p)]).concat([...mesh.facesAt(first)]))) {
    const face = mesh.face(i);
    const joined: Face = { ...face, corners: face.corners.map((c) => (gone.has(c) ? first : c)) };
    const keep = joined.corners.flatMap((c, k) => (c === joined.corners[(k + 1) % joined.corners.length] ? [] : [k]));
    mesh.setFace(i, new Set(joined.corners).size < 3 ? null : pick(joined, keep));
  }
  mesh.movePoint(first, ...middle);
  return first;
}

/** Make one face of several that lie next to each other. False when they don't form one piece without holes. */
export function join(mesh: Mesh, faces: Iterable<number>): boolean {
  const list = [...faces];
  if (list.length < 2) return false;
  const inside = new Set<string>();
  const seen = new Set<string>();
  for (const i of list) for (const s of sidesOf(mesh.face(i))) (seen.has(sideKey(...s)) ? inside : seen).add(sideKey(...s));
  /** From each point on the rim to the next, with the face and corner that it comes from. */
  const next = new Map<number, { to: number; face: Face; at: number }>();
  for (const i of list) {
    const face = mesh.face(i);
    for (const [at, [a, b]] of sidesOf(face).entries()) {
      if (inside.has(sideKey(a, b))) continue;
      if (next.has(a)) return false;
      next.set(a, { to: b, face, at });
    }
  }
  const start = next.keys().next().value;
  if (start === undefined) return false;
  const ring: { face: Face; at: number }[] = [];
  let at = start;
  do {
    const step = next.get(at);
    if (!step) return false;
    ring.push(step);
    at = step.to;
  } while (at !== start && ring.length <= next.size);
  if (ring.length !== next.size) return false;
  const [first] = ring;
  const corners = ring.map((r) => r.face.corners[r.at]);
  // Pictures only carry on where every face has them.
  const carried = (["uv", "over", "glow"] as const).map((name) => [
    name, ring.every((r) => r.face[name] && r.face.look === first.face.look) ? ring.flatMap((r) => r.face[name]!.slice(r.at * PER_CORNER[name], (r.at + 1) * PER_CORNER[name])) : null,
  ]);
  mesh.setFace(list[0], { ...first.face, corners, ...(Object.fromEntries(carried) as Lists) });
  for (const i of list.slice(1)) mesh.setFace(i, null);
  return true;
}

/** The order in which to go around points so that they make a face, seen from `eye`. */
export function ringOf(mesh: Mesh, points: Iterable<number>, eye: Vec3): number[] {
  const list = [...points];
  const [cx, cy, cz] = centre(list.map((p) => mesh.at(p)));
  const away = { x: eye.x - cx, y: eye.y - cy, z: eye.z - cz };
  // The plane they lie in, from the pair of ways out from the middle that is most at right angles.
  let n = away;
  let most = 0;
  const out = list.map((p) => mesh.at(p)).map(([x, y, z]) => ({ x: x - cx, y: y - cy, z: z - cz }));
  for (const a of out) {
    for (const b of out) {
      const c = cross(a, b);
      if (dot(c, c) > most) [n, most] = [c, dot(c, c)];
    }
  }
  if (dot(n, away) < 0) n = { x: -n.x, y: -n.y, z: -n.z };
  const u = out.reduce((a, b) => (dot(b, b) > dot(a, a) ? b : a));
  const v = cross(n, u);
  const long = Math.sqrt(dot(n, n)) || 1;
  return out.map((o, i) => ({ p: list[i], turn: Math.atan2(dot(o, v) / long, dot(o, u)) })).sort((a, b) => a.turn - b.turn).map((o) => o.p);
}

/** Faces next to these that lie in the same plane and look the same, and so on from there. */
export function flatNeighbours(mesh: Mesh, faces: Iterable<number>): Set<number> {
  const found = new Set(faces);
  const open = [...found];
  for (let i = open.pop(); i !== undefined; i = open.pop()) {
    const face = mesh.face(i);
    const n = normalOf(mesh.points, face.corners);
    for (const [a, b] of sidesOf(face)) {
      for (const o of mesh.along(a, b)) {
        if (found.has(o) || mesh.face(o).look !== face.look || dot(normalOf(mesh.points, mesh.face(o).corners), n) < 0.999) continue;
        found.add(o);
        open.push(o);
      }
    }
  }
  return found;
}

/** Everything that hangs together with these faces. */
export function connected(mesh: Mesh, faces: Iterable<number>): Set<number> {
  const found = new Set(faces);
  const open = [...found];
  for (let i = open.pop(); i !== undefined; i = open.pop()) {
    for (const c of mesh.face(i).corners) {
      for (const o of mesh.facesAt(c)) {
        if (found.has(o)) continue;
        found.add(o);
        open.push(o);
      }
    }
  }
  return found;
}

/** Join pairs of triangles into four-sided faces where that changes nothing about how they look. */
export function joinPairs(points: readonly number[], faces: readonly Face[]): Face[] {
  const out: (Face | null)[] = [...faces];
  const normals = faces.map((f) => normalOf(points, f.corners));
  const bySide = new Map<string, number[]>();
  faces.forEach((f, i) => {
    if (f.corners.length === 3) for (const s of sidesOf(f)) bySide.set(sideKey(...s), [...(bySide.get(sideKey(...s)) ?? []), i]);
  });
  const long = (a: number, b: number) => Math.hypot(...[0, 1, 2].map((k) => points[a * 3 + k] - points[b * 3 + k]));
  const pairs = [...bySide].filter(([, l]) => l.length === 2).map(([key, l]) => ({ l, side: key.split(",").map(Number) as [number, number] }));
  const lengths = new Map(pairs.map((p) => [p, long(...p.side)]));
  pairs.sort((a, b) => lengths.get(b)! - lengths.get(a)!);
  for (const { l: [i, j], side: [a, b] } of pairs) {
    const [f, g] = [faces[i], faces[j]];
    if (out[i] !== f || out[j] !== g) continue;
    if (f.look !== g.look || f.part !== g.part || f.surface !== g.surface || f.tile !== g.tile || dot(normals[i], normals[j]) < 0.99999) continue;
    // The third corner of the other one goes between the two that they share.
    const at = f.corners.findIndex((c, k) => (c === a || c === b) && [a, b].includes(f.corners[(k + 1) % 3]));
    const third = g.corners.findIndex((c) => c !== a && c !== b);
    if (third < 0 || g.corners[(third + 1) % 3] !== f.corners[(at + 1) % 3]) continue;
    const same = (["uv", "over", "glow"] as const).every((name) => {
      const [p, q, size] = [f[name], g[name], PER_CORNER[name]];
      if (!p || !q) return p === q;
      return [a, b].every((c) => {
        const [x, y] = [f.corners.indexOf(c) * size, g.corners.indexOf(c) * size];
        return Array.from({ length: size }, (_, k) => Math.abs(p[x + k] - q[y + k]) < 1e-3).every(Boolean);
      });
    });
    if (!same) continue;
    const joined: Face = {
      ...f, corners: f.corners.toSpliced(at + 1, 0, g.corners[third]),
      ...relist(f, (list, size) => {
        const other = (size === 3 ? g.glow : list === f.uv ? g.uv : g.over)!;
        return list.toSpliced((at + 1) * size, 0, ...other.slice(third * size, (third + 1) * size));
      }),
    };
    if (!isRound(points, joined.corners, normals[i])) continue;
    out[i] = joined;
    out[j] = null;
  }
  return out.filter((f) => f !== null);
}

/** Whether every corner turns the same way. */
function isRound(points: readonly number[], corners: readonly number[], n: Vec3): boolean {
  return corners.every((c, k) => {
    const turn = facing(points, [corners[(k + corners.length - 1) % corners.length], c, corners[(k + 1) % corners.length]]);
    return dot(turn, n) > 1e-4;
  });
}

/** Whether a face has a surface at all. */
export const hasArea = (points: readonly number[], corners: readonly number[]) => Math.hypot(...Object.values(facing(points, corners))) > 1e-6;

export const centre = (places: readonly (readonly number[])[]): [number, number, number] =>
  [0, 1, 2].map((k) => places.reduce((sum, p) => sum + p[k], 0) / places.length) as [number, number, number];
export const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
export const cross = (a: Vec3, b: Vec3): Vec3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
