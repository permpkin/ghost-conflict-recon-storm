import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { Tear } from "./wounds";

/** Where a model was cut through, on one of the two sides. */
export interface Cut {
  /** The piece that came off here, and the one this side belongs to. */
  joint: number;
  piece: number;
  /** Middle of the wound in the resting model, how wide it is, and the bone that carries it. */
  centre: THREE.Vector3;
  radius: number;
  bone: number;
}

/** Cloth can hang far from the joint it moves with. It is cut there too, but there is no flesh to show. In metres. */
export const LIMB_REACH = 0.24;
/** A waist is wider than any limb. */
export const WAIST_REACH = 0.38;

interface Edge {
  a: number;
  b: number;
  piece: number;
  bone: number;
}

const middleOf = (list: number[]) => list.sort((a, b) => a - b)[Math.floor(list.length / 2)];

/**
 * A copy of a skinned model in which nothing stretches from one piece to another, closed where it was cut through.
 * `pieceOf` says which piece each bone belongs to, and `hungFrom` which piece each one was attached to. The faces
 * that close it are the last group.
 */
export function tearGeometry(
  source: THREE.BufferGeometry,
  pieceOf: readonly number[],
  hungFrom: ReadonlyMap<number, number>,
  gone: ReadonlySet<number>,
  /** How far from its middle a wound can reach, for each piece that came off. */
  reachOf: (joint: number) => number = () => LIMB_REACH,
): { geometry: THREE.BufferGeometry; cuts: Cut[] } {
  const { skinIndex, skinWeight, position } = source.attributes;
  const corners = source.index?.array ?? Array.from({ length: position.count }, (_, i) => i);
  const groups = source.groups.length > 0 ? source.groups : [{ start: 0, count: corners.length, materialIndex: 0 }];
  /** Vertices along a tear are needed once for each side. */
  const made = new Map<string, number>();
  const from: number[] = [];
  const bones: number[] = [];
  const weights: number[] = [];
  const index: number[] = [];
  const out = new THREE.BufferGeometry();
  const place = (v: number) => new THREE.Vector3().fromBufferAttribute(position, v);
  // By place, because the two sides of a seam in the texture have vertices of their own.
  const spot = (v: number) => place(v).toArray().map((n) => Math.round(n * 1e4)).join();
  const edges = new Map<string, Edge[]>();

  const vertex = (v: number, piece: number, fallback: number): number => {
    const key = `${v}:${piece}`;
    const old = made.get(key);
    if (old !== undefined) return old;
    const kept = [0, 1, 2, 3].map((k) => (pieceOf[skinIndex.getComponent(v, k)] === piece ? skinWeight.getComponent(v, k) : 0));
    const sum = kept.reduce((a, b) => a + b, 0);
    for (let k = 0; k < 4; k++) {
      bones.push(sum > 0 ? skinIndex.getComponent(v, k) : fallback);
      weights.push(sum > 0 ? kept[k] / sum : Number(k === 0));
    }
    made.set(key, from.length);
    return from.push(v) - 1;
  };

  for (const { start, count, materialIndex } of groups) {
    const first = index.length;
    for (let i = start; i < start + count; i += 3) {
      const triangle = [corners[i], corners[i + 1], corners[i + 2]];
      // Each triangle goes with the bone that holds most of it.
      const pull = new Map<number, number>();
      for (const v of triangle) {
        for (let k = 0; k < 4; k++) {
          const bone = skinIndex.getComponent(v, k);
          pull.set(bone, (pull.get(bone) ?? 0) + skinWeight.getComponent(v, k));
        }
      }
      const [strongest] = [...pull].reduce((a, b) => (b[1] > a[1] ? b : a));
      const piece = pieceOf[strongest];
      triangle.forEach((a, k) => {
        const b = triangle[(k + 1) % 3];
        const key = [spot(a), spot(b)].sort().join("|");
        const edge = { a, b, piece, bone: strongest };
        const there = edges.get(key);
        if (there) there.push(edge);
        else edges.set(key, [edge]);
      });
      if (!gone.has(piece)) index.push(...triangle.map((v) => vertex(v, piece, strongest)));
    }
    out.addGroup(first, index.length - first, materialIndex);
  }

  // Edges between two pieces run around a wound, once on each side.
  const rims = new Map<string, { joint: number; piece: number; edges: Edge[] }>();
  for (const sides of edges.values()) {
    for (const edge of sides) {
      const { piece } = edge;
      const other = sides.find((s) => s.piece !== piece)?.piece;
      if (other === undefined || gone.has(piece)) continue;
      const joint = hungFrom.get(piece) === other ? piece : hungFrom.get(other) === piece ? other : null;
      if (joint === null) continue;
      const key = `${joint}:${piece}`;
      const rim = rims.get(key) ?? { joint, piece, edges: [] };
      rim.edges.push(edge);
      rims.set(key, rim);
    }
  }
  const cuts: Cut[] = [];
  const lids = index.length;
  /** Middles of wounds, which are new points. Kept behind the copied vertices. */
  const middles: THREE.Vector3[] = [];
  for (const { joint, piece, edges: rim } of rims.values()) {
    const all = rim.map(({ a }) => place(a));
    const rough = new THREE.Vector3(...(["x", "y", "z"] as const).map((axis) => middleOf(all.map((p) => p[axis]))));
    const reach = reachOf(joint);
    const near = rim.filter(({ a, b }) => place(a).distanceTo(rough) < reach && place(b).distanceTo(rough) < reach);
    if (near.length < 3) continue;
    const centre = near.reduce((sum, { a }) => sum.add(place(a)), new THREE.Vector3()).divideScalar(near.length);
    const radius = near.reduce((sum, { a }) => sum + place(a).distanceTo(centre), 0) / near.length;
    const bone = middleOf(near.map((e) => e.bone));
    // Any vertex will do to copy the rest from: only its place and bone matter.
    const middle = from.push(near[0].a) - 1;
    middles[middle] = centre;
    bones.push(bone, bone, bone, bone);
    weights.push(1, 0, 0, 0);
    for (const e of near) index.push(vertex(e.b, piece, e.bone), vertex(e.a, piece, e.bone), middle);
    cuts.push({ joint, piece, centre, radius, bone });
  }
  if (cuts.length > 0) out.addGroup(lids, index.length - lids, Math.max(...groups.map((g) => g.materialIndex ?? 0)) + 1);

  for (const [name, a] of Object.entries(source.attributes)) {
    if (name === "skinIndex" || name === "skinWeight") continue;
    const values = new Float32Array(from.length * a.itemSize);
    from.forEach((v, i) => {
      for (let k = 0; k < a.itemSize; k++) values[i * a.itemSize + k] = a.getComponent(v, k);
    });
    if (name === "position") middles.forEach((p, i) => p.toArray(values, i * 3));
    out.setAttribute(name, new THREE.BufferAttribute(values, a.itemSize));
  }
  out.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(bones, 4));
  out.setAttribute("skinWeight", new THREE.Float32BufferAttribute(weights, 4));
  out.setIndex(index);
  return { geometry: out, cuts };
}

export const FLESH = 0x6e120e;
const BONE = 0xcfc2a4;

/** Width of the wound at each joint, and which way the limb pointed. */
const STUMPS: Record<Tear, { r: number; out: readonly [number, number, number] }> = {
  head: { r: 0.062, out: [0, 1, 0] },
  armR: { r: 0.08, out: [1, -0.3, 0] },
  armL: { r: 0.08, out: [-1, -0.3, 0] },
  foreR: { r: 0.056, out: [0, -1, 0] },
  foreL: { r: 0.056, out: [0, -1, 0] },
  legR: { r: 0.095, out: [0.25, -1, 0] },
  legL: { r: 0.095, out: [-0.25, -1, 0] },
  shinR: { r: 0.07, out: [0, -1, 0] },
  shinL: { r: 0.07, out: [0, -1, 0] },
  belly: { r: 0.15, out: [0, 1, 0] },
};

let stump: THREE.BufferGeometry | null = null;
const material = new THREE.MeshLambertMaterial({ vertexColors: true });
/** For the faces that close a cut. */
export const woundMaterial = new THREE.MeshLambertMaterial({ color: FLESH, flatShading: true, side: THREE.DoubleSide });

/** Ragged flesh around a broken bone, one across and pointing up. */
function stumpGeometry(): THREE.BufferGeometry {
  if (stump) return stump;
  const paint = (g: THREE.BufferGeometry, color: number) => {
    const c = new THREE.Color(color);
    const { count } = g.attributes.position;
    return g.setAttribute("color", new THREE.Float32BufferAttribute(Array.from({ length: count }, () => [c.r, c.g, c.b]).flat(), 3));
  };
  const flesh = new THREE.SphereGeometry(1, 9, 5);
  const p = flesh.attributes.position;
  for (let i = 0; i < p.count; i++) p.setY(i, p.getY(i) * (0.35 + 0.3 * Math.abs(Math.sin(p.getX(i) * 7 + p.getZ(i) * 11))));
  flesh.computeVertexNormals();
  return (stump = mergeGeometries([paint(flesh, FLESH), paint(new THREE.CylinderGeometry(0.2, 0.24, 0.8, 6).translate(0, 0.5, 0), BONE)]));
}

/** The wound on one side of a joint. */
export function makeStump(joint: Tear, limb: boolean): THREE.Mesh {
  const { r, out } = STUMPS[joint];
  const mesh = new THREE.Mesh(stumpGeometry(), material);
  mesh.scale.setScalar(r);
  const way = new THREE.Vector3(...out).normalize();
  // A limb hangs down its own axis, whichever way it left the body.
  if (limb) way.set(0, joint === "head" || joint === "belly" ? -1 : 1, 0);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), way);
  mesh.castShadow = true;
  mesh.frustumCulled = false;
  return mesh;
}
