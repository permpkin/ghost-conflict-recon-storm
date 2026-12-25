import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { Role } from "../shared/soldier";
import { type OriginalSoldier, originalSoldier, originalWeapon } from "./originals";
import type { CamoName } from "./textures";
import { camoTexture } from "./textures";
import { LIMB_REACH, makeStump, tearGeometry, WAIST_REACH, woundMaterial } from "./tear";
import type { Tear } from "./wounds";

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

export const parentBone = (name: BoneName): BoneName | null => BONES[name].parent;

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

// -- Original models -------------------------------------------------------------

const basis = (x: number[], y: number[], z: number[]) => new THREE.Matrix4().makeBasis(new THREE.Vector3(...x), new THREE.Vector3(...y), new THREE.Vector3(...z));
/** How the original foot, which runs from the ankle down to the ball, sits in ours. */
export const FOOT = new THREE.Matrix4().makeRotationZ(-0.57).multiply(basis([0, 0, -1], [1, 0, 0], [0, -1, 0]));
/** Height of the original ankle over flat ground. */
export const ANKLE = 0.12;
/** Original limbs point along Y. Ours hang down it, and are a little longer. */
const leg = (length: number) => basis([1, 0, 0], [0, -length, 0], [0, 0, -1]);
const arm = (length: number) => basis([-1, 0, 0], [0, -length, 0], [0, 0, 1]);
const foot = FOOT.clone().invert().setPosition(0, ANKLE - LEG.ankle, 0);
/** From a weapon held in the original hand to a weapon of ours, and on to our hand. */
export const HAND_ON_GUN = new THREE.Quaternion().setFromRotationMatrix(basis([1, 0, 0], [0, 0, -1], [0, 1, 0]).multiply(arm(1).invert()));
/** From the original hand to ours. */
export const HAND_IN_HAND = new THREE.Quaternion().setFromRotationMatrix(arm(1).invert());

/** Which of our bones carries each original one, and how the original lies in it. Torsos stand alike in both. */
function carrier(name: string): { bone: BoneName; way: THREE.Matrix4 | null } {
  const torso: Record<string, BoneName> = {
    SpineRoot01: "hips", SpineLow: "hips", SpineMid: "belly", SpineTop: "chest", Neck2: "chest", Neck: "head", Head: "head",
  };
  if (name in torso) return { bone: torso[name], way: null };
  const [side, part] = [name[0] as "R" | "L", name.slice(1)];
  switch (part) {
    case "Thigh": return { bone: `leg${side}`, way: leg(LEG.upper / 0.423) };
    // The ankle is higher up in the original.
    case "Calf": return { bone: `shin${side}`, way: leg((LEG.lower - ANKLE + LEG.ankle) / 0.415) };
    case "Foot": case "Toe": return { bone: `foot${side}`, way: foot };
    case "Bicep": return { bone: `arm${side}`, way: arm(ARM.upper / 0.247) };
    case "Forearm": return { bone: `fore${side}`, way: arm(ARM.lower / 0.248) };
    case "Hand": return { bone: `hand${side}`, way: arm(1) };
  }
  throw new Error(`Unknown bone ${name}`);
}

function originalSkeleton({ bones: list }: OriginalSoldier, bones: Record<BoneName, THREE.Bone>): THREE.Skeleton {
  const rest = restPositions();
  const inverses = list.map(({ name, inverse }) => {
    const { bone, way } = carrier(name);
    if (!way) return new THREE.Matrix4().setPosition(rest.hips.clone().sub(rest[bone]));
    // Toes stay in line with the foot.
    const from = name.endsWith("Toe") ? list.find((b) => b.name === `${name[0]}Foot`)!.inverse : inverse;
    return way.clone().multiply(from);
  });
  return new THREE.Skeleton(list.map(({ name }) => bones[carrier(name).bone]), inverses);
}

export interface Rig {
  mesh: THREE.SkinnedMesh;
  apply(pose: Pose): void;
  /** Take the model apart at these joints, and leave out what is gone. */
  tear(off: readonly Tear[], gone: readonly Tear[]): void;
  /** Whole again. */
  mend(): void;
}

function placeholder(kit: Kit): THREE.SkinnedMesh {
  const key = `${kit.camo}:${kit.role}:${kit.radio}`;
  let geometry = geometries.get(key);
  if (!geometry) geometries.set(key, (geometry = bodyGeometry(kit)));
  let camo = camoMaterials.get(kit.camo);
  if (!camo) {
    camo = new THREE.MeshLambertMaterial({ map: camoTexture(kit.camo), vertexColors: true });
    camoMaterials.set(kit.camo, camo);
  }
  return new THREE.SkinnedMesh(geometry, [camo, plainMaterial]);
}

/** The radio alone, for originals to carry. */
function radioGeometry(): THREE.BufferGeometry {
  let geometry = geometries.get("radio");
  if (!geometry) {
    const b = new BodyBuilder();
    radioPack(b);
    geometries.set("radio", (geometry = mergeGeometries(b.parts[PLAIN])));
  }
  return geometry;
}

export function createRig(kit: Kit): Rig {
  const bones = {} as Record<BoneName, THREE.Bone>;
  for (const n of BONE_NAMES) {
    const bone = new THREE.Bone();
    bone.name = n;
    bone.position.copy(boneOffset(n));
    bones[n] = bone;
    const parent = BONES[n].parent;
    if (parent) bones[parent].add(bone);
  }
  const original = originalSoldier(`${kit.camo}:${kit.role}`);
  const mesh = original ? new THREE.SkinnedMesh(original.geometry, original.materials) : placeholder(kit);
  mesh.add(bones.hips);
  mesh.updateMatrixWorld(true);
  const plain = () => new THREE.Skeleton(BONE_NAMES.map((n) => bones[n]));
  mesh.bind(original ? originalSkeleton(original, bones) : plain(), new THREE.Matrix4());
  if (original && kit.radio) {
    const pack = new THREE.SkinnedMesh(radioGeometry(), plainMaterial);
    pack.bind(plain(), new THREE.Matrix4());
    mesh.add(pack);
  }
  mesh.traverse((o) => {
    if (o instanceof THREE.Mesh) o.castShadow = o.receiveShadow = true;
    o.frustumCulled = false;
  });

  const whole = mesh.geometry;
  const skins = mesh.material as THREE.Material[];
  const stumps: THREE.Mesh[] = [];
  const mend = () => {
    if (mesh.geometry !== whole) mesh.geometry.dispose();
    mesh.geometry = whole;
    mesh.material = skins;
    for (const s of stumps.splice(0)) s.removeFromParent();
  };
  const inverse = new THREE.Quaternion();
  return {
    mesh,
    mend,
    tear(off, gone) {
      mend();
      const joints: readonly BoneName[] = [...off, ...gone];
      /** The joint that a bone hangs from after the tearing, or null for the hips. */
      const top = (n: BoneName): BoneName | null => (joints.includes(n) ? n : BONES[n].parent && top(BONES[n].parent));
      const lost = (n: BoneName | null) => (gone as readonly (BoneName | null)[]).includes(n);
      // Pieces go by the number of the bone they start with, and the hips are the first.
      const pieceOf = (n: BoneName | null) => BONE_NAMES.indexOf((n && top(n)) ?? "hips");
      const { bones: carriers, boneInverses } = mesh.skeleton;
      const { geometry, cuts } = tearGeometry(
        whole,
        carriers.map((b) => pieceOf(b.name as BoneName)),
        new Map(joints.map((n) => [pieceOf(n), pieceOf(BONES[n].parent)])),
        new Set(gone.map((n) => pieceOf(n))),
        (joint) => (BONE_NAMES[joint] === "belly" ? WAIST_REACH : LIMB_REACH),
      );
      mesh.geometry = geometry;
      mesh.material = [...skins, woundMaterial];
      const add = (joint: Tear, bone: BoneName, limb: boolean) => {
        if (lost(top(bone))) return;
        const stump = makeStump(joint, limb);
        if (!limb) stump.position.copy(boneOffset(joint));
        // Models that bend smoothly are cut a little beside the joint, and wider than ours.
        const cut = cuts.find((c) => c.joint === pieceOf(joint) && c.piece === pieceOf(bone));
        if (cut) {
          const carrier = carriers[cut.bone];
          stump.position.copy(cut.centre).applyMatrix4(boneInverses[cut.bone]);
          stump.scale.setScalar(cut.radius * 0.8);
          if (carrier !== bones[bone]) bone = carrier.name as BoneName;
        }
        bones[bone].add(stump);
        stumps.push(stump);
      };
      for (const joint of [...off, ...gone]) {
        add(joint, BONES[joint].parent, false);
        add(joint, joint, true);
      }
    },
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
  /** Height of the barrel over the grip. */
  rise: number;
  /** Where the support hand goes on an original weapon, and how it turns. */
  support?: { p: THREE.Vector3; q: THREE.Quaternion };
  /** How far in front of the face it is held while aiming. */
  reach: number;
}

/** Weapon model with its origin at the trigger grip and barrel along -Z. */
export function createWeapon(kind: Role | "pistol", hostile: boolean): GunModel {
  const original = originalWeapon(`${hostile ? "hostile" : "squad"}:${kind}`);
  if (original) {
    const { model, muzzle, support } = original;
    const reach = kind === "pistol" ? -0.45 : -0.27;
    return { model: new THREE.Group().add(model.clone()), muzzle: muzzle.z, fore: support.p.z, feed: -0.12, rise: muzzle.y, support, reach };
  }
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
    return { model, muzzle: -0.18, fore: 0, feed: 0.03, rise: 0.065, reach: -0.45 };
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
  return { model, muzzle: -barrel - 0.1, fore: -0.3, feed: -0.15, rise: 0.065, reach: -0.27 };
}
