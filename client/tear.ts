import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { Tear } from "./wounds";

/**
 * A copy of a skinned model in which nothing stretches from one piece to another.
 * `pieceOf` says which piece each bone belongs to, or null when that piece is gone.
 */
export function tearGeometry(source: THREE.BufferGeometry, pieceOf: readonly (number | null)[]): THREE.BufferGeometry {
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
      if (piece !== null) index.push(...triangle.map((v) => vertex(v, piece, strongest)));
    }
    out.addGroup(first, index.length - first, materialIndex);
  }

  for (const [name, a] of Object.entries(source.attributes)) {
    if (name === "skinIndex" || name === "skinWeight") continue;
    const values = new Float32Array(from.length * a.itemSize);
    from.forEach((v, i) => {
      for (let k = 0; k < a.itemSize; k++) values[i * a.itemSize + k] = a.getComponent(v, k);
    });
    out.setAttribute(name, new THREE.BufferAttribute(values, a.itemSize));
  }
  out.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(bones, 4));
  out.setAttribute("skinWeight", new THREE.Float32BufferAttribute(weights, 4));
  out.setIndex(index);
  return out;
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
