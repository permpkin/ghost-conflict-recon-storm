import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { Role } from "../shared/soldier";
import type { CamoName } from "./textures";
import { camoTexture } from "./textures";

/** Parents always come before their children. Bones point down -Y and face -Z at rest. */
const BONES = {
  hips: { parent: null, at: [0, 0.93, 0] },
  belly: { parent: "hips", at: [0, 0.12, 0] },
  chest: { parent: "belly", at: [0, 0.18, 0] },
  head: { parent: "chest", at: [0, 0.31, 0] },
  armR: { parent: "chest", at: [0.2, 0.27, 0] },
  foreR: { parent: "armR", at: [0, -0.29, 0] },
  handR: { parent: "foreR", at: [0, -0.26, 0] },
  armL: { parent: "chest", at: [-0.2, 0.27, 0] },
  foreL: { parent: "armL", at: [0, -0.29, 0] },
  handL: { parent: "foreL", at: [0, -0.26, 0] },
  legR: { parent: "hips", at: [0.1, -0.02, 0] },
  shinR: { parent: "legR", at: [0, -0.44, 0] },
  footR: { parent: "shinR", at: [0, -0.43, 0] },
  legL: { parent: "hips", at: [-0.1, -0.02, 0] },
  shinL: { parent: "legL", at: [0, -0.44, 0] },
  footL: { parent: "shinL", at: [0, -0.43, 0] },
} as const satisfies Record<string, { parent: string | null; at: readonly [number, number, number] }>;

export type BoneName = keyof typeof BONES;
export const BONE_NAMES = Object.keys(BONES) as BoneName[];
export const ARM = { upper: 0.29, lower: 0.26 };
export const LEG = { upper: 0.44, lower: 0.43, ankle: 0.08 };

export interface Joint {
  p: THREE.Vector3;
  q: THREE.Quaternion;
}
export type Pose = Record<BoneName, Joint>;

export const createPose = (): Pose =>
  Object.fromEntries(
    BONE_NAMES.map((n) => [n, { p: new THREE.Vector3(), q: new THREE.Quaternion() }]),
  ) as Pose;

export const boneOffset = (name: BoneName) => new THREE.Vector3(...BONES[name].at);

// -- Body parts ---------------------------------------------------------------

type Size = [number, number, number];
const CAMO = 0;
const PLAIN = 1;

interface Kit {
  camo: CamoName;
  skin: number;
  gear: number;
  hostile: boolean;
  role: Role;
  radio: boolean;
}

class BodyBuilder {
  readonly parts: [THREE.BufferGeometry[], THREE.BufferGeometry[]] = [[], []];
  private readonly rest = restPositions();

  /** Rounded tube along Y, tapering from top to bottom. */
  tube(bone: BoneName, at: Size, size: Size, taper: number, color: number, slot = CAMO): void {
    const g = new THREE.CylinderGeometry(0.5, 0.5 * taper, 1, 8, 1);
    this.push(g, bone, at, size, color, slot);
  }

  box(bone: BoneName, at: Size, size: Size, color: number, slot = CAMO): void {
    this.push(new THREE.BoxGeometry(1, 1, 1), bone, at, size, color, slot);
  }

  dome(bone: BoneName, at: Size, size: Size, color: number, slot = CAMO, cut = 0.55): void {
    this.push(new THREE.SphereGeometry(0.5, 10, 6, 0, Math.PI * 2, 0, Math.PI * cut), bone, at, size, color, slot);
  }

  private push(g: THREE.BufferGeometry, bone: BoneName, at: Size, size: Size, color: number, slot: number): void {
    const root = this.rest[bone];
    g.scale(...size);
    g.translate(at[0] + root.x, at[1] + root.y, at[2] + root.z);
    const n = g.attributes.position.count;
    const c = new THREE.Color(color);
    const colors = new Float32Array(n * 3);
    const skin = new Uint16Array(n * 4);
    const weight = new Float32Array(n * 4);
    const uv = g.attributes.uv;
    for (let i = 0; i < n; i++) {
      c.toArray(colors, i * 3);
      skin[i * 4] = BONE_NAMES.indexOf(bone);
      weight[i * 4] = 1;
      uv.setXY(i, uv.getX(i) * 0.7 + at[0] * 2 + root.x, uv.getY(i) * 0.6 * Math.min(1, size[1] * 2) + root.y);
    }
    g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    g.setAttribute("skinIndex", new THREE.BufferAttribute(skin, 4));
    g.setAttribute("skinWeight", new THREE.BufferAttribute(weight, 4));
    this.parts[slot].push(g);
  }
}

function restPositions(): Record<BoneName, THREE.Vector3> {
  const out = {} as Record<BoneName, THREE.Vector3>;
  for (const n of BONE_NAMES) {
    const parent = BONES[n].parent;
    out[n] = boneOffset(n).add(parent ? out[parent] : new THREE.Vector3());
  }
  return out;
}

function bodyGeometry(kit: Kit): THREE.BufferGeometry {
  const b = new BodyBuilder();
  const cloth = 0xffffff;
  const boots = kit.hostile ? 0x2b2521 : 0x8c7350;

  b.tube("hips", [0, 0, 0], [0.34, 0.24, 0.24], 0.95, cloth);
  b.tube("belly", [0, 0.09, 0], [0.33, 0.22, 0.22], 1, cloth);
  b.tube("chest", [0, 0.15, 0], [0.42, 0.34, 0.26], 0.82, cloth);
  b.tube("head", [0, 0.02, 0], [0.12, 0.12, 0.12], 1, kit.skin, PLAIN);
  b.tube("head", [0, 0.14, -0.015], [0.165, 0.22, 0.19], 0.78, kit.skin, PLAIN);
  b.box("head", [0, 0.115, -0.115], [0.03, 0.045, 0.03], kit.skin, PLAIN);

  for (const s of ["R", "L"] as const) {
    b.dome(`arm${s}`, [0, -0.02, 0], [0.16, 0.16, 0.16], cloth, CAMO, 1);
    b.tube(`arm${s}`, [0, -0.15, 0], [0.135, 0.3, 0.135], 0.8, cloth);
    b.tube(`fore${s}`, [0, -0.13, 0], [0.11, 0.28, 0.11], 0.75, cloth);
    b.box(`hand${s}`, [0, -0.045, 0], [0.075, 0.11, 0.05], kit.hostile ? kit.skin : 0x59513c, PLAIN);
    b.tube(`leg${s}`, [0, -0.2, 0], [0.19, 0.48, 0.2], 0.7, cloth);
    b.tube(`shin${s}`, [0, -0.17, 0.01], [0.145, 0.38, 0.155], 0.75, cloth);
    b.tube(`shin${s}`, [0, -0.36, 0.005], [0.115, 0.16, 0.13], 0.95, boots, PLAIN);
    b.box(`foot${s}`, [0, -0.035, -0.055], [0.1, 0.09, 0.27], boots, PLAIN);
  }

  if (kit.hostile) hostileKit(b, kit);
  else squadKit(b, kit);
  if (kit.radio) radioPack(b);

  const slots = b.parts.map((list) => mergeGeometries(list));
  return mergeGeometries(slots, true);
}

function hostileKit(b: BodyBuilder, kit: Kit): void {
  const web = 0x4a3f2c;
  b.box("chest", [0, 0.06, -0.135], [0.3, 0.17, 0.06], web, PLAIN);
  b.tube("hips", [0, 0.09, 0], [0.36, 0.06, 0.27], 1, web, PLAIN);
  if (kit.role === "assault") {
    b.dome("head", [0, 0.17, 0.005], [0.225, 0.2, 0.25], 0x6b1f1a, PLAIN);
  } else {
    b.dome("head", [0, 0.14, 0.01], [0.24, 0.28, 0.26], 0xa3987a, PLAIN, 0.5);
    b.tube("head", [0, 0.02, 0.01], [0.23, 0.12, 0.22], 0.8, 0xa3987a, PLAIN);
  }
}

/** Pack with a tall whip antenna and a flag, which shows over low cover and from a distance. */
function radioPack(b: BodyBuilder): void {
  b.box("chest", [0, 0.12, 0.23], [0.34, 0.42, 0.18], 0x4f5b3a, PLAIN);
  b.box("chest", [0, 0.36, 0.23], [0.3, 0.06, 0.15], 0x23262a, PLAIN);
  b.box("chest", [0.19, 0.16, 0.22], [0.05, 0.2, 0.07], 0x23262a, PLAIN);
  b.tube("chest", [-0.13, 0.82, 0.27], [0.022, 0.95, 0.022], 1, 0x17191b, PLAIN);
  b.box("chest", [-0.13, 1.2, 0.35], [0.012, 0.11, 0.16], 0xd8642a, PLAIN);
}

function squadKit(b: BodyBuilder, kit: Kit): void {
  const gear = kit.gear;
  b.box("chest", [0, 0.13, -0.13], [0.33, 0.29, 0.08], 0xd8d2c4);
  b.box("chest", [0, 0.14, 0.14], [0.33, 0.31, 0.07], 0xd8d2c4);
  b.tube("hips", [0, 0.1, 0], [0.37, 0.07, 0.28], 1, gear, PLAIN);
  b.box("hips", [0.19, 0, 0.02], [0.07, 0.16, 0.13], gear, PLAIN);
  for (const x of [-0.1, 0, 0.1]) b.box("belly", [x, 0.09, -0.14], [0.085, 0.16, 0.06], gear, PLAIN);
  for (const s of ["R", "L"] as const) b.box(`shin${s}`, [0, -0.02, -0.07], [0.11, 0.13, 0.05], 0x3c3930, PLAIN);

  if (kit.role === "sniper") {
    // Ragged cloak and hood break up the outline.
    b.dome("head", [0, 0.13, 0.02], [0.31, 0.34, 0.33], 0xc9bd96, CAMO, 0.62);
    b.tube("chest", [0, 0.17, 0.05], [0.54, 0.36, 0.4], 1.1, 0xc9bd96);
    for (let i = 0; i < 13; i++) {
      const a = (i / 13) * Math.PI + Math.PI;
      b.box(
        "chest",
        [Math.cos(a) * 0.25, -0.08 - (i % 3) * 0.05, 0.06 - Math.sin(a) * 0.17],
        [0.09, 0.3 + (i % 4) * 0.05, 0.03],
        i % 2 ? 0xb5a67c : 0x8b7c57,
      );
    }
    return;
  }
  b.dome("head", [0, 0.15, 0.015], [0.27, 0.27, 0.3], 0xffffff);
  b.tube("head", [0, 0.155, 0.015], [0.28, 0.03, 0.31], 1, 0xbdb299);
  if (kit.role === "gunner") {
    b.box("chest", [0, 0.1, 0.25], [0.38, 0.44, 0.2], 0xc4b795);
    b.box("chest", [0, 0.35, 0.25], [0.42, 0.13, 0.15], gear, PLAIN);
  } else if (kit.role === "medic") {
    b.box("chest", [0, 0.12, 0.24], [0.33, 0.36, 0.16], 0x7c8465, PLAIN);
    b.box("chest", [0, 0.14, 0.325], [0.13, 0.13, 0.015], 0xe4e0d0, PLAIN);
    b.box("chest", [0, 0.14, 0.334], [0.1, 0.034, 0.01], 0x3f7f4c, PLAIN);
    b.box("chest", [0, 0.14, 0.334], [0.034, 0.1, 0.01], 0x3f7f4c, PLAIN);
  } else {
    b.box("chest", [0, 0.16, 0.21], [0.28, 0.26, 0.11], 0xc4b795);
    b.box("head", [0, 0.2, -0.13], [0.2, 0.06, 0.05], 0x20242a, PLAIN);
  }
}

const camoMaterials = new Map<CamoName, THREE.Material>();
const plainMaterial = new THREE.MeshLambertMaterial({ vertexColors: true });
const geometries = new Map<string, THREE.BufferGeometry>();

export interface Rig {
  mesh: THREE.SkinnedMesh;
  apply(pose: Pose): void;
}

export function createRig(kit: Kit): Rig {
  const key = `${kit.camo}:${kit.role}:${kit.radio}`;
  let geometry = geometries.get(key);
  if (!geometry) geometries.set(key, (geometry = bodyGeometry(kit)));
  let camo = camoMaterials.get(kit.camo);
  if (!camo) {
    camo = new THREE.MeshLambertMaterial({ map: camoTexture(kit.camo), vertexColors: true });
    camoMaterials.set(kit.camo, camo);
  }

  const bones = {} as Record<BoneName, THREE.Bone>;
  for (const n of BONE_NAMES) {
    const bone = new THREE.Bone();
    bone.name = n;
    bone.position.copy(boneOffset(n));
    bones[n] = bone;
    const parent = BONES[n].parent;
    if (parent) bones[parent].add(bone);
  }
  const mesh = new THREE.SkinnedMesh(geometry, [camo, plainMaterial]);
  mesh.add(bones.hips);
  mesh.updateMatrixWorld(true);
  mesh.bind(new THREE.Skeleton(BONE_NAMES.map((n) => bones[n])));
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.frustumCulled = false;

  const inverse = new THREE.Quaternion();
  return {
    mesh,
    apply(pose) {
      for (const n of BONE_NAMES) {
        const parent = BONES[n].parent;
        const { p, q } = pose[n];
        if (!parent) {
          bones[n].position.copy(p);
          bones[n].quaternion.copy(q);
          continue;
        }
        inverse.copy(pose[parent].q).invert();
        bones[n].position.copy(p).sub(pose[parent].p).applyQuaternion(inverse);
        bones[n].quaternion.copy(inverse).multiply(q);
      }
    },
  };
}

// -- Weapons ------------------------------------------------------------------

const steel = new THREE.MeshLambertMaterial({ color: 0x25272a });
const furniture = new THREE.MeshLambertMaterial({ color: 0x4d4634 });
const wood = new THREE.MeshLambertMaterial({ color: 0x6b3d1e });

export interface GunModel {
  model: THREE.Group;
  /** Distances along the barrel from the grip: its end, the support hand and the magazine. */
  muzzle: number;
  fore: number;
  feed: number;
  /** How far in front of the face it is held while aiming. */
  reach: number;
}

/** Weapon model with its origin at the trigger grip and barrel along -Z. */
export function createWeapon(kind: Role | "pistol", hostile: boolean): GunModel {
  const model = new THREE.Group();
  const grip = hostile ? wood : furniture;
  const add = (m: THREE.Material, x: number, y: number, z: number, w: number, h: number, d: number, tilt = 0) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
    mesh.position.set(x, y, z);
    mesh.rotation.x = tilt;
    mesh.castShadow = true;
    model.add(mesh);
  };
  if (kind === "pistol") {
    add(steel, 0, 0.062, -0.07, 0.034, 0.04, 0.21);
    add(steel, 0, 0.032, -0.05, 0.028, 0.025, 0.14);
    add(grip, 0, -0.02, 0.01, 0.034, 0.11, 0.05, 0.22);
    return { model, muzzle: -0.18, fore: 0, feed: 0.03, reach: -0.45 };
  }
  const barrel = kind === "sniper" ? 0.86 : kind === "gunner" ? 0.74 : kind === "medic" ? 0.5 : 0.62;
  add(steel, 0, 0.055, -0.1, 0.05, 0.08, 0.34);
  add(steel, 0, 0.065, -barrel / 2 - 0.1, 0.022, 0.022, barrel);
  add(grip, 0, 0.055, -0.36, 0.052, 0.06, 0.24);
  add(grip, 0, -0.02, 0.01, 0.036, 0.11, 0.045, 0.3);
  add(grip, 0, 0.03, 0.2, 0.042, 0.075, 0.26, -0.08);
  add(steel, 0, 0.12, -0.02, 0.02, 0.03, 0.12);
  if (kind === "sniper") {
    add(steel, 0, 0.14, -0.06, 0.045, 0.045, 0.28);
    add(steel, 0, -0.01, -0.12, 0.035, 0.07, 0.08);
  } else if (kind === "gunner") {
    add(furniture, 0, -0.05, -0.15, 0.13, 0.14, 0.14);
    add(steel, 0.03, 0.0, -0.66, 0.014, 0.17, 0.014, 0.25);
    add(steel, -0.03, 0.0, -0.66, 0.014, 0.17, 0.014, 0.25);
  } else {
    add(steel, 0, -0.06, -0.15, 0.03, 0.17, 0.065, hostile ? 0.4 : 0.15);
    if (kind === "assault" && !hostile) add(steel, 0, 0.005, -0.38, 0.042, 0.042, 0.26);
  }
  return { model, muzzle: -barrel - 0.1, fore: -0.3, feed: -0.15, reach: -0.27 };
}
