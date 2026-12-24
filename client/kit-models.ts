import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { type KitKind, KITS } from "../shared/kits";
import { stencilTexture } from "./textures";

const metal = new THREE.MeshLambertMaterial({ vertexColors: true });

const OLIVE = 0x4c5638;
const DARK = 0x25272a;
const STEEL = 0x55575a;
const BRASS = 0xb08a3a;

type Point = readonly [number, number, number];

/** Collects simple shapes into one mesh. */
class Shapes {
  private readonly parts: THREE.BufferGeometry[] = [];

  private add(g: THREE.BufferGeometry, color: number): this {
    const c = new THREE.Color(color).toArray();
    g.setAttribute("color", new THREE.BufferAttribute(Float32Array.from({ length: g.attributes.position.count * 3 }, (_, i) => c[i % 3]), 3));
    this.parts.push(g);
    return this;
  }

  box([x, y, z]: Point, [w, h, d]: Point, color: number, tilt = 0): this {
    return this.add(new THREE.BoxGeometry(w, h, d).rotateX(tilt).translate(x, y, z), color);
  }

  /** A round bar between two points. */
  bar(from: Point, to: Point, radius: number, color: number, end = radius): this {
    const [a, b] = [new THREE.Vector3(...from), new THREE.Vector3(...to)];
    const g = new THREE.CylinderGeometry(end, radius, a.distanceTo(b), 8);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize()));
    return this.add(g.translate(...a.add(b).multiplyScalar(0.5).toArray()), color);
  }

  mesh(): THREE.Mesh {
    const mesh = new THREE.Mesh(mergeGeometries(this.parts), metal);
    mesh.castShadow = mesh.receiveShadow = true;
    return mesh;
  }
}

/** A gun that has been set up. Turn `yaw` about y and `pitch` about x. */
export interface GunModel {
  root: THREE.Group;
  yaw: THREE.Group;
  pitch: THREE.Group;
  /** Where the right and left hands go, inside `pitch`. */
  grips: readonly [THREE.Vector3, THREE.Vector3];
}

function assemble(kind: KitKind, base: Shapes, turning: Shapes, barrel: Shapes, grips: GunModel["grips"]): GunModel {
  const [root, yaw, pitch] = [new THREE.Group(), new THREE.Group(), new THREE.Group()];
  root.rotation.order = "YXZ";
  pitch.position.y = KITS[kind].pivot;
  yaw.add(turning.mesh(), pitch);
  pitch.add(barrel.mesh());
  root.add(base.mesh(), yaw);
  return { root, yaw, pitch, grips };
}

const GUNS: Record<KitKind, () => GunModel> = {
  turret() {
    const { pivot, barrel, shield } = KITS.turret;
    const base = new Shapes().bar([0, 0.55, 0], [0, pivot - 0.12, 0], 0.045, OLIVE);
    for (const [x, z] of [[0, -0.62], [-0.48, 0.38], [0.48, 0.38]]) {
      base.bar([x, 0, z], [0, 0.75, 0], 0.026, OLIVE).box([x, 0.02, z], [0.14, 0.04, 0.14], DARK);
    }
    const { half, from, to } = shield!;
    const turning = new Shapes().box([0, pivot - 0.1, 0], [0.14, 0.1, 0.2], DARK);
    // Two plates with a slot for the barrel and the sights.
    for (const side of [-1, 1]) turning.box([side * (half / 2 + 0.04), (from + to) / 2, -0.2], [half - 0.04, to - from, 0.022], OLIVE);
    turning.box([0, (from + pivot) / 2 - 0.07, -0.2], [0.12, pivot - from - 0.12, 0.022], OLIVE);
    turning.box([-0.24, pivot - 0.06, 0.06], [0.2, 0.2, 0.3], OLIVE);
    const gun = new Shapes()
      .box([0, 0, 0.02], [0.1, 0.13, 0.52], DARK)
      .bar([0, 0.01, -0.24], [0, 0.01, -barrel], 0.02, DARK)
      .bar([0, 0.01, -0.24], [0, 0.01, -0.6], 0.036, STEEL)
      .bar([0, 0.01, -barrel + 0.1], [0, 0.01, -barrel], 0.03, DARK)
      .box([0, 0.1, 0.04], [0.02, 0.07, 0.02], DARK)
      .box([-0.1, 0.03, 0.04], [0.12, 0.03, 0.09], BRASS)
      .box([0, 0, 0.31], [0.24, 0.03, 0.03], DARK);
    for (const side of [-1, 1]) gun.box([side * 0.11, 0.02, 0.35], [0.03, 0.14, 0.035], DARK);
    return assemble("turret", base, turning, gun, [new THREE.Vector3(0.11, 0.02, 0.36), new THREE.Vector3(-0.11, 0.02, 0.36)]);
  },
  mortar() {
    const { barrel } = KITS.mortar;
    const base = new Shapes().bar([0, 0, 0.12], [0, 0.05, 0.12], 0.27, OLIVE, 0.22);
    const turning = new Shapes()
      .bar([-0.3, 0, -0.42], [-0.03, 0.72, -0.12], 0.018, STEEL)
      .bar([0.3, 0, -0.42], [0.03, 0.72, -0.12], 0.018, STEEL)
      .bar([-0.2, 0.26, -0.31], [0.2, 0.26, -0.31], 0.012, STEEL)
      .bar([-0.3, 0.6, -0.12], [0.02, 0.62, -0.12], 0.014, DARK);
    // Points along -Z like every barrel, so tilting it up raises the muzzle.
    const tube = new Shapes()
      .bar([0, 0, 0.32], [0, 0, -barrel], 0.055, DARK)
      .bar([0, 0, -barrel + 0.04], [0, 0, -barrel], 0.068, STEEL)
      .bar([0, 0, -0.3], [0, 0, -0.36], 0.07, OLIVE);
    return assemble("mortar", base, turning, tube, [new THREE.Vector3(0.09, 0.02, -0.12), new THREE.Vector3(-0.3, -0.1, -0.3)]);
  },
};
export const gunModel = (kind: KitKind): GunModel => GUNS[kind]();

/** The kit folded up on somebody's back. The origin is between the shoulder blades and +Z points away from the body. */
const PACKS: Record<KitKind, () => Shapes> = {
  turret: () =>
    new Shapes()
      .box([0, -0.05, 0.1], [0.34, 0.42, 0.16], OLIVE)
      .bar([-0.12, -0.45, 0.22], [0.16, 0.55, 0.22], 0.026, DARK)
      .bar([0.14, -0.42, 0.2], [0.06, 0.4, 0.2], 0.024, STEEL)
      .bar([0.2, -0.42, 0.18], [0.12, 0.4, 0.18], 0.024, STEEL),
  mortar: () =>
    new Shapes()
      .bar([-0.13, -0.42, 0.17], [0.13, 0.5, 0.17], 0.06, DARK)
      .bar([0, -0.12, 0.05], [0, -0.12, 0.1], 0.25, OLIVE)
      .bar([0.17, -0.4, 0.14], [0.17, 0.25, 0.14], 0.022, STEEL),
};
const packs = new Map<KitKind, THREE.Mesh>();
export function packModel(kind: KitKind): THREE.Object3D {
  let mesh = packs.get(kind);
  if (!mesh) packs.set(kind, (mesh = PACKS[kind]().mesh()));
  return mesh.clone();
}

const MARKS: Record<KitKind, string> = { turret: "MG", mortar: "81" };
let shells: Record<KitKind, THREE.Material[]> | null = null;
function crateMaterials(kind: KitKind): THREE.Material[] {
  if (!shells) {
    const side = (text: string) => new THREE.MeshLambertMaterial({ map: stencilTexture(text) });
    const plain = side("");
    const all = (text: string) => {
      const marked = side(text);
      return [plain, plain, marked, plain, marked, marked];
    };
    shells = { turret: all(MARKS.turret), mortar: all(MARKS.mortar) };
  }
  return shells[kind];
}

/** Military green with yellow bands, so nobody takes it for a wooden crate. Stands on the ground at the origin. */
export function crateModel(kind: KitKind, w: number, h: number, d: number): THREE.Group {
  const body = new THREE.Mesh(new THREE.BoxGeometry(w - 0.08, h - 0.08, d - 0.08).translate(0, h / 2, 0), crateMaterials(kind));
  body.castShadow = body.receiveShadow = true;
  const trim = new Shapes();
  for (const x of [-1, 1]) {
    trim.box([(x * w) / 2.9, h / 2, 0], [0.09, h - 0.05, d - 0.04], DARK);
    trim.box([(x * (w - 0.02)) / 2, h * 0.62, 0], [0.05, 0.05, d * 0.5], STEEL);
    trim.box([x * w * 0.18, h * 0.76, (d - 0.05) / 2], [0.1, 0.12, 0.05], STEEL);
  }
  trim.box([0, h * 0.8, 0], [w - 0.03, 0.035, d - 0.03], DARK);
  return new THREE.Group().add(body, trim.mesh());
}
