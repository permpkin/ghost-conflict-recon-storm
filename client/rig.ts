import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { type CamoId, type GunId, type ModelId, type PrimaryId, type Role, SECONDARIES, type SecondaryId, type ToneId } from "../shared/loadout";
import type { Biome } from "../shared/map";
import type { RosterEntry } from "../shared/protocol";
import { BODY_MODELS, ENEMY_GUN_MODELS, GUN_MODELS } from "./model-list";
import { type OriginalSoldier, originalSoldier, originalWeapon } from "./originals";
import type { CamoName } from "./textures";
import { camoTexture } from "./textures";
import { LIMB_REACH, makeStump, tearGeometry, WAIST_REACH, woundMaterial } from "./tear";
import type { Tear } from "./wounds";

/** Parents always come before their children. Bones point down -Y and face -Z at rest. */
const BONES = {
  hips: { parent: null, at: [0, 0.97, 0] },
  belly: { parent: "hips", at: [0, 0.12, 0] },
  chest: { parent: "belly", at: [0, 0.18, 0] },
  head: { parent: "chest", at: [0, 0.27, 0] },
  armR: { parent: "chest", at: [0.165, 0.2, 0] },
  foreR: { parent: "armR", at: [0, -0.28, 0] },
  handR: { parent: "foreR", at: [0, -0.26, 0] },
  armL: { parent: "chest", at: [-0.165, 0.2, 0] },
  foreL: { parent: "armL", at: [0, -0.28, 0] },
  handL: { parent: "foreL", at: [0, -0.26, 0] },
  legR: { parent: "hips", at: [0.1, -0.055, 0] },
  shinR: { parent: "legR", at: [0, -0.44, 0] },
  footR: { parent: "shinR", at: [0, -0.43, 0] },
  legL: { parent: "hips", at: [-0.1, -0.055, 0] },
  shinL: { parent: "legL", at: [0, -0.44, 0] },
  footL: { parent: "shinL", at: [0, -0.43, 0] },
} as const satisfies Record<string, { parent: string | null; at: readonly [number, number, number] }>;

export type BoneName = keyof typeof BONES;
export const BONE_NAMES = Object.keys(BONES) as BoneName[];
export const ARM = { upper: 0.28, lower: 0.26 };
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
  side: "squad" | "red" | "hostile";
  role: Role;
  model: ModelId;
  /** What the player picked, and what that is on this map. */
  camo: CamoId;
  cloth: CamoName;
  tone: ToneId;
  radio: boolean;
  /** Colour of the bands that tell the sides of a versus match apart. */
  band: number | null;
}

const TONE: Record<ToneId, number> = { light: 0xd3a586, tan: 0xb98a68, brown: 0x8a5d40, dark: 0x55382a };
const HOSTILE_SKIN = 0x9b6f4c;
/** Webbing and boots that go with each camouflage. */
const GEAR: Record<CamoName, { web: number; boots: number }> = {
  desert: { web: 0x74684c, boots: 0x8c7350 },
  woodland: { web: 0x474830, boots: 0x2b2521 },
  jungle: { web: 0x3f452e, boots: 0x2b2521 },
  urban: { web: 0x3c4045, boots: 0x26272a },
  snow: { web: 0x9a9d9b, boots: 0x5c5d5c },
  black: { web: 0x1d1f21, boots: 0x161718 },
  red: { web: 0x3b3226, boots: 0x8c7350 },
  hostile: { web: 0x4a3f2c, boots: 0x2b2521 },
};
/** What blends in where nobody picked anything. */
const CLOTH: Record<Biome, CamoName> = { desert: "desert", forest: "woodland", swamp: "jungle", city: "urban" };

/** Armbands of the two sides in versus. */
const BANDS = [0x2f7fe0, 0xd23c28] as const;

/** What a soldier wears. */
export function kitOf({ team, role, outfit, radio = false }: Pick<RosterEntry, "team" | "role" | "outfit" | "radio">, biome: Biome, versus: boolean): Kit {
  const { model, camo, tone } = outfit;
  const hostile = team === 1 && !versus;
  return {
    side: hostile ? "hostile" : team === 1 ? "red" : "squad",
    role,
    model,
    camo,
    cloth: hostile ? "hostile" : camo !== "auto" ? camo : team === 1 ? "red" : CLOTH[biome],
    tone,
    radio,
    band: versus ? BANDS[team] : null,
  };
}

class BodyBuilder {
  readonly parts: [THREE.BufferGeometry[], THREE.BufferGeometry[]] = [[], []];
  private readonly rest = restPositions();

  /** `shift` moves what the chest carries. */
  constructor(private readonly shift: Size = [0, 0, 0]) {}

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
    const [x, y, z] = bone === "chest" ? this.shift : [0, 0, 0];
    g.translate(at[0] + root.x + x, at[1] + root.y + y, at[2] + root.z + z);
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
  const hostile = kit.side === "hostile";
  const { boots } = GEAR[kit.cloth];
  const skin = hostile ? HOSTILE_SKIN : TONE[kit.tone];

  b.tube("hips", [0, 0, 0], [0.34, 0.24, 0.24], 0.95, cloth);
  b.tube("belly", [0, 0.09, 0], [0.33, 0.22, 0.22], 1, cloth);
  b.tube("chest", [0, 0.115, 0], [0.38, 0.3, 0.25], 0.88, cloth);
  b.tube("head", [0, 0.02, 0], [0.12, 0.12, 0.12], 1, skin, PLAIN);
  b.tube("head", [0, 0.12, -0.015], [0.165, 0.18, 0.19], 0.78, skin, PLAIN);
  b.box("head", [0, 0.115, -0.115], [0.03, 0.045, 0.03], skin, PLAIN);

  for (const s of ["R", "L"] as const) {
    b.dome(`arm${s}`, [0, -0.02, 0], [0.16, 0.16, 0.16], cloth, CAMO, 1);
    b.tube(`arm${s}`, [0, -0.15, 0], [0.135, 0.3, 0.135], 0.8, cloth);
    b.tube(`fore${s}`, [0, -0.13, 0], [0.11, 0.28, 0.11], 0.75, cloth);
    b.box(`hand${s}`, [0, -0.045, 0], [0.075, 0.11, 0.05], hostile ? skin : 0x59513c, PLAIN);
    b.tube(`leg${s}`, [0, -0.2, 0], [0.19, 0.48, 0.2], 0.7, cloth);
    b.tube(`shin${s}`, [0, -0.17, 0.01], [0.145, 0.38, 0.155], 0.75, cloth);
    b.tube(`shin${s}`, [0, -0.36, 0.005], [0.115, 0.16, 0.13], 0.95, boots, PLAIN);
    b.box(`foot${s}`, [0, -0.035, -0.055], [0.1, 0.09, 0.27], boots, PLAIN);
  }

  if (hostile) hostileKit(b, kit);
  else squadKit(b, kit);
  if (kit.radio) radioPack(b);

  const slots = b.parts.map((list) => mergeGeometries(list));
  return mergeGeometries(slots, true);
}

function hostileKit(b: BodyBuilder, kit: Kit): void {
  const { web } = GEAR.hostile;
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
  const gear = GEAR[kit.cloth].web;
  b.box("chest", [0, 0.13, -0.13], [0.33, 0.29, 0.08], 0xd8d2c4);
  b.box("chest", [0, 0.14, 0.14], [0.33, 0.31, 0.07], 0xd8d2c4);
  b.tube("hips", [0, 0.1, 0], [0.37, 0.07, 0.28], 1, gear, PLAIN);
  b.box("hips", [0.19, 0, 0.02], [0.07, 0.16, 0.13], gear, PLAIN);
  for (const x of [-0.1, 0, 0.1]) b.box("belly", [x, 0.09, -0.14], [0.085, 0.16, 0.06], gear, PLAIN);
  for (const s of ["R", "L"] as const) b.box(`shin${s}`, [0, -0.02, -0.07], [0.11, 0.13, 0.05], 0x3c3930, PLAIN);

  if (kit.model === "recon") {
    reconKit(b, gear);
    return;
  }
  if (kit.model === "scout") {
    // Ragged cloak and hood break up the outline.
    const [cloak, light, dark] = kit.cloth === "desert" || kit.cloth === "red" ? [0xc9bd96, 0xb5a67c, 0x8b7c57] : [0xd6d6d0, 0xbcbcb6, 0x92928c];
    b.dome("head", [0, 0.13, 0.02], [0.31, 0.34, 0.33], cloak, CAMO, 0.62);
    // The face in the shade of the hood.
    b.box("head", [0, 0.105, -0.115], [0.19, 0.12, 0.08], 0x1b1a17, PLAIN);
    b.box("head", [0, 0.11, -0.13], [0.14, 0.07, 0.06], TONE[kit.tone], PLAIN);
    b.box("head", [0, 0.1, -0.155], [0.03, 0.04, 0.03], TONE[kit.tone], PLAIN);
    b.tube("chest", [0, 0.17, 0.05], [0.54, 0.36, 0.4], 1.1, cloak);
    for (let i = 0; i < 13; i++) {
      const a = (i / 13) * Math.PI + Math.PI;
      b.box(
        "chest",
        [Math.cos(a) * 0.25, -0.08 - (i % 3) * 0.05, 0.06 - Math.sin(a) * 0.17],
        [0.09, 0.3 + (i % 4) * 0.05, 0.03],
        i % 2 ? light : dark,
      );
    }
    return;
  }
  b.dome("head", [0, 0.15, 0.015], [0.27, 0.27, 0.3], 0xffffff);
  b.tube("head", [0, 0.155, 0.015], [0.28, 0.03, 0.31], 1, 0xbdb299);
  if (kit.model === "breacher") {
    breacherKit(b, gear);
  } else if (kit.model === "support") {
    b.box("chest", [0, 0.1, 0.25], [0.38, 0.44, 0.2], 0xc4b795);
    b.box("chest", [0, 0.35, 0.25], [0.42, 0.13, 0.15], gear, PLAIN);
  } else if (kit.model === "medic") {
    b.box("chest", [0, 0.12, 0.24], [0.33, 0.36, 0.16], 0x7c8465, PLAIN);
    b.box("chest", [0, 0.14, 0.325], [0.13, 0.13, 0.015], 0xe4e0d0, PLAIN);
    b.box("chest", [0, 0.14, 0.334], [0.1, 0.034, 0.01], 0x3f7f4c, PLAIN);
    b.box("chest", [0, 0.14, 0.334], [0.034, 0.1, 0.01], 0x3f7f4c, PLAIN);
  } else {
    b.box("chest", [0, 0.16, 0.21], [0.28, 0.26, 0.11], 0xc4b795);
    b.box("head", [0, 0.2, -0.13], [0.2, 0.06, 0.05], 0x20242a, PLAIN);
  }
}

/** Travels light: a soft hat with a brim, a scarf, and a small pouch in place of the pack. */
function reconKit(b: BodyBuilder, gear: number): void {
  b.tube("head", [0, 0.235, 0.01], [0.2, 0.11, 0.23], 1.12, 0xffffff);
  b.tube("head", [0, 0.185, 0.01], [0.36, 0.016, 0.39], 1.03, 0xe6e0d0);
  b.tube("head", [0, 0.2, 0.01], [0.226, 0.022, 0.254], 1, gear, PLAIN);
  b.tube("chest", [0, 0.31, -0.01], [0.2, 0.08, 0.2], 1.25, 0xb5a67c);
  b.box("chest", [0, 0.06, 0.2], [0.24, 0.13, 0.07], gear, PLAIN);
}

/** Armour all round: a collar, plates on shoulders and thighs, and a helmet with a visor and a mask. */
function breacherKit(b: BodyBuilder, gear: number): void {
  const plate = 0x2a2d31;
  b.box("head", [0, 0.155, -0.125], [0.2, 0.075, 0.05], 0x14171b, PLAIN);
  b.box("head", [0, 0.07, -0.085], [0.15, 0.1, 0.1], plate, PLAIN);
  b.tube("chest", [0, 0.31, 0.005], [0.27, 0.1, 0.27], 1.2, 0xbdb299);
  b.box("chest", [0, 0.12, -0.165], [0.31, 0.3, 0.05], 0xb8b09c);
  b.box("chest", [0, 0.12, 0.2], [0.31, 0.32, 0.07], 0xb8b09c);
  b.box("hips", [0, -0.04, -0.13], [0.2, 0.17, 0.035], 0xb8b09c);
  for (const x of [-0.1, 0, 0.1]) b.box("chest", [x, 0.03, -0.205], [0.075, 0.13, 0.045], gear, PLAIN);
  for (const s of ["R", "L"] as const) {
    const out = s === "R" ? 1 : -1;
    b.box(`arm${s}`, [out * 0.045, -0.06, 0], [0.1, 0.19, 0.17], 0xb8b09c);
    b.box(`leg${s}`, [0, -0.2, -0.085], [0.15, 0.24, 0.045], plate, PLAIN);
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

/** Ours is a little taller from the hips to the neck, and its hips, shoulders and neck are in one line. In the original they are this far ahead. */
const AHEAD = 0.045;
const TORSO = new THREE.Matrix4().makeScale(1, 0.57 / 0.533, 1).setPosition(0, 0, AHEAD);
/** Gear on the chest of an original body follows from that. */
const ON_ORIGINAL: Size = [0, 0.03, AHEAD];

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
    if (!way) return new THREE.Matrix4().setPosition(rest.hips.clone().sub(rest[bone])).multiply(TORSO);
    // Toes stay in line with the foot.
    const from = name.endsWith("Toe") ? list.find((b) => b.name === `${name[0]}Foot`)!.inverse : inverse;
    return way.clone().multiply(from);
  });
  return new THREE.Skeleton(list.map(({ name }) => bones[carrier(name).bone]), inverses);
}

/** A plane that things hang on: how far behind the chest it is, and how it leans. */
export interface Back {
  z: number;
  tilt: number;
}

interface Hangs {
  back: Back;
  holster: number;
  seat: number;
}

/** Room for half the width of a gun. */
const HALF_GUN = 0.03;
const measured = new Map<string, Hangs>();

/** Where things can hang on an original body without sinking in or floating behind it. */
function measure({ geometry, bones: list }: OriginalSoldier, gear: THREE.BufferGeometry | null): Hangs {
  const key = `${geometry.uuid}:${gear?.uuid}`;
  const known = measured.get(key);
  if (known) return known;
  const rest = restPositions();
  const back: THREE.Vector3[] = [];
  let side = 0;
  let seat = 0;
  const look = (g: THREE.BufferGeometry, boneOf: (i: number) => BoneName, place: (p: THREE.Vector3) => THREE.Vector3) => {
    const { position, skinIndex, skinWeight } = g.attributes;
    for (let i = 0; i < position.count; i++) {
      const heaviest = [0, 1, 2, 3].reduce((a, b) => (skinWeight.getComponent(i, b) > skinWeight.getComponent(i, a) ? b : a));
      const bone = boneOf(skinIndex.getComponent(i, heaviest));
      if (bone !== "chest" && bone !== "belly" && bone !== "hips") continue;
      const p = place(new THREE.Vector3().fromBufferAttribute(position, i));
      const y = p.y - rest.chest.y;
      if (y > -0.2 && y < 0.24 && Math.abs(p.x) < 0.22) back.push(new THREE.Vector3(p.x, y, p.z));
      if (bone === "hips" && Math.abs(p.y - rest.hips.y) < 0.1 && Math.abs(p.z) < 0.1) side = Math.max(side, p.x);
      if (bone === "hips" && Math.abs(p.y - rest.hips.y) < 0.06 && Math.abs(p.x) < 0.15) seat = Math.max(seat, p.z);
    }
  };
  look(geometry, (i) => carrier(list[i].name).bone, (p) => p.applyMatrix4(TORSO).add(rest.hips));
  if (gear) look(gear, (i) => BONE_NAMES[i], (p) => p);
  // Of all planes that touch the back, take the one that is closest at the middle.
  let best: Back = { z: Infinity, tilt: 0 };
  for (let tilt = -0.5; tilt <= 0.5; tilt += 0.02) {
    const z = back.reduce((most, p) => Math.max(most, p.z - p.y * Math.tan(tilt)), 0);
    if (z < best.z) best = { z, tilt };
  }
  const found = { back: { ...best, z: best.z + HALF_GUN }, holster: (side || 0.2) - 0.005, seat: (seat || 0.12) + 0.03 };
  measured.set(key, found);
  return found;
}

/** A place on the drawn skin, in the world. */
export interface Skin {
  at: THREE.Vector3;
  normal: THREE.Vector3;
  bone: THREE.Object3D;
}

/** Bodies are never further than this from their middle, however they lie. For ray tests only. */
const REACH = new THREE.Sphere(new THREE.Vector3(0, 0.9, 0), 6);
const ray = new THREE.Raycaster();

export interface Rig {
  mesh: THREE.SkinnedMesh;
  /** The back of an original body, or null for our own, whose packs are known. */
  back: Back | null;
  /** How far to the side the pistol hangs. */
  holster: number;
  /** How far behind the hips their grenades hang. */
  seat: number;
  apply(pose: Pose): void;
  /** Take the model apart at these joints, and leave out what is gone. */
  tear(off: readonly Tear[], gone: readonly Tear[]): void;
  /** Whole again. */
  mend(): void;
  /** Where a ray enters the body or what is worn over it. */
  skinAlong(from: THREE.Vector3, dir: THREE.Vector3): Skin | null;
  isGone(bone: THREE.Object3D): boolean;
}

function placeholder(kit: Kit): THREE.SkinnedMesh {
  const key = [kit.side, kit.side === "hostile" ? kit.role : kit.model, kit.cloth, kit.tone, kit.radio].join();
  let geometry = geometries.get(key);
  if (!geometry) geometries.set(key, (geometry = bodyGeometry(kit)));
  let camo = camoMaterials.get(kit.cloth);
  if (!camo) {
    camo = new THREE.MeshLambertMaterial({ map: camoTexture(kit.cloth), vertexColors: true });
    camoMaterials.set(kit.cloth, camo);
  }
  return new THREE.SkinnedMesh(geometry, [camo, plainMaterial]);
}

/** The radio alone, for originals to carry. */
function radioGeometry(): THREE.BufferGeometry {
  let geometry = geometries.get("radio");
  if (!geometry) {
    const b = new BodyBuilder(ON_ORIGINAL);
    radioPack(b);
    geometries.set("radio", (geometry = mergeGeometries(b.parts[PLAIN])));
  }
  return geometry;
}

/** What tells apart the models that share an original body. */
function extras(kit: Kit): THREE.SkinnedMesh | null {
  if (kit.model !== "recon" && kit.model !== "breacher") return null;
  const key = `extras:${kit.model}:${kit.cloth}`;
  let geometry = geometries.get(key);
  if (!geometry) {
    const b = new BodyBuilder(ON_ORIGINAL);
    const { web } = GEAR[kit.cloth];
    if (kit.model === "recon") lightGear(b, web);
    else armour(b, web);
    geometries.set(key, (geometry = mergeGeometries(b.parts[PLAIN])));
  }
  return new THREE.SkinnedMesh(geometry, plainMaterial);
}

// Sized to fit the original bodies: their necks are further forward than ours, and their backs flatter.

/** A scarf, a bedroll across the shoulders and a pouch on the thigh. */
function lightGear(b: BodyBuilder, web: number): void {
  const scarf = 0x8d8262;
  b.tube("chest", [0, 0.28, -0.04], [0.23, 0.09, 0.25], 1.2, scarf, PLAIN);
  b.box("chest", [0.05, 0.17, -0.16], [0.09, 0.17, 0.06], scarf, PLAIN);
  b.box("chest", [0, 0.21, 0.135], [0.42, 0.13, 0.13], 0x5d5a45, PLAIN);
  for (const x of [-0.13, 0.13]) b.box("chest", [x, 0.21, 0.135], [0.03, 0.14, 0.14], web, PLAIN);
  b.box("legR", [0.13, -0.2, 0], [0.06, 0.17, 0.14], web, PLAIN);
}

/** Plates in front, behind, and on the upper arms and thighs, held by straps, and a collar. */
function armour(b: BodyBuilder, web: number): void {
  const plate = 0x2a2d31;
  b.tube("chest", [0, 0.28, -0.04], [0.24, 0.08, 0.25], 1.2, plate, PLAIN);
  b.box("chest", [0, 0.1, -0.17], [0.31, 0.24, 0.08], plate, PLAIN);
  b.box("chest", [0, 0.12, 0.125], [0.31, 0.28, 0.09], plate, PLAIN);
  for (const x of [-0.12, 0.12]) b.box("chest", [x, 0.25, -0.02], [0.05, 0.08, 0.28], web, PLAIN);
  for (const x of [-0.1, 0, 0.1]) b.box("chest", [x, 0.03, -0.235], [0.075, 0.13, 0.06], web, PLAIN);
  for (const s of ["R", "L"] as const) {
    const out = s === "R" ? 1 : -1;
    b.box(`arm${s}`, [out * 0.05, -0.1, 0], [0.11, 0.19, 0.19], plate, PLAIN);
    b.box(`leg${s}`, [out * 0.01, -0.22, -0.125], [0.17, 0.24, 0.05], plate, PLAIN);
  }
}

const bandMaterials = new Map<number, THREE.Material>();
/** A band around each upper arm. */
function armbands(color: number): THREE.SkinnedMesh {
  let geometry = geometries.get("bands");
  if (!geometry) {
    const b = new BodyBuilder();
    for (const s of ["R", "L"] as const) b.tube(`arm${s}`, [0, -0.17, 0], [0.165, 0.075, 0.165], 0.94, 0xffffff, PLAIN);
    geometries.set("bands", (geometry = mergeGeometries(b.parts[PLAIN])));
  }
  let material = bandMaterials.get(color);
  if (!material) bandMaterials.set(color, (material = new THREE.MeshLambertMaterial({ color })));
  return new THREE.SkinnedMesh(geometry, material);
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
  const original = originalSoldier(`${kit.side}:${kit.side === "hostile" ? kit.role : BODY_MODELS[kit.model]}`, kit.camo);
  const mesh = original ? new THREE.SkinnedMesh(original.geometry, original.materials) : placeholder(kit);
  mesh.add(bones.hips);
  mesh.updateMatrixWorld(true);
  const plain = () => new THREE.Skeleton(BONE_NAMES.map((n) => bones[n]));
  mesh.bind(original ? originalSkeleton(original, bones) : plain(), new THREE.Matrix4());
  const gear = original && kit.side !== "hostile" ? extras(kit) : null;
  const hangs = original ? measure(original, gear?.geometry ?? null) : null;
  /** Things worn over the body, and their geometry when it is whole. */
  const worn = [
    original && kit.radio ? new THREE.SkinnedMesh(radioGeometry(), plainMaterial) : null,
    gear,
    kit.band === null ? null : armbands(kit.band),
  ].filter((m) => m !== null).map((m) => ({ mesh: m, whole: m.geometry }));
  for (const { mesh: m } of worn) {
    m.bind(plain(), new THREE.Matrix4());
    mesh.add(m);
  }
  mesh.traverse((o) => {
    if (o instanceof THREE.Mesh) o.castShadow = o.receiveShadow = true;
    o.frustumCulled = false;
  });

  const whole = mesh.geometry;
  const skins = mesh.material as THREE.Material[];
  const stumps: THREE.Mesh[] = [];
  /** Bones whose piece is gone. */
  let missing: ReadonlySet<BoneName> = new Set();
  const mend = () => {
    if (mesh.geometry !== whole) mesh.geometry.dispose();
    mesh.geometry = whole;
    mesh.material = skins;
    for (const w of worn) {
      if (w.mesh.geometry !== w.whole) w.mesh.geometry.dispose();
      w.mesh.geometry = w.whole;
    }
    for (const s of stumps.splice(0)) s.removeFromParent();
    missing = new Set();
  };
  // Else it would be measured once, in whichever pose comes first.
  for (const m of [mesh, ...worn.map((w) => w.mesh)]) m.boundingSphere = REACH.clone();
  const inverse = new THREE.Quaternion();
  return {
    mesh,
    skinAlong(from, dir) {
      ray.set(from, dir);
      ray.far = 1.2;
      const [hit] = ray.intersectObjects([mesh, ...worn.map((w) => w.mesh)], false);
      if (!hit?.face) return null;
      const skin = hit.object as THREE.SkinnedMesh;
      const { a, b, c } = hit.face;
      const [p, q, r] = [a, b, c].map((v) => skin.getVertexPosition(v, new THREE.Vector3()).applyMatrix4(skin.matrixWorld));
      const normal = q.sub(p).cross(r.sub(p)).normalize();
      if (normal.dot(dir) > 0) normal.negate();
      const { skinIndex, skinWeight } = skin.geometry.attributes;
      const k = [0, 1, 2, 3].reduce((most, i) => (skinWeight.getComponent(a, i) > skinWeight.getComponent(a, most) ? i : most), 0);
      return { at: hit.point, normal, bone: skin.skeleton.bones[skinIndex.getComponent(a, k)] };
    },
    isGone: (bone) => missing.has(bone.name as BoneName),
    back: hangs && (kit.radio ? { z: 0.36 + AHEAD, tilt: 0 } : hangs.back),
    holster: hangs?.holster ?? (kit.side === "hostile" ? 0.195 : 0.24),
    // Ragged cloaks reach down over the hips.
    seat: hangs?.seat ?? (kit.side !== "hostile" && kit.model === "scout" ? 0.25 : 0.15),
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
      missing = new Set(BONE_NAMES.filter((n) => lost(top(n))));
      const lostPieces = new Set(gone.map((n) => pieceOf(n)));
      const { geometry, cuts } = tearGeometry(
        whole,
        carriers.map((b) => pieceOf(b.name as BoneName)),
        new Map(joints.map((n) => [pieceOf(n), pieceOf(BONES[n].parent)])),
        lostPieces,
        (joint) => (BONE_NAMES[joint] === "belly" ? WAIST_REACH : LIMB_REACH),
      );
      mesh.geometry = geometry;
      mesh.material = [...skins, woundMaterial];
      for (const w of worn) {
        // Gear has no wound to close, so no piece hangs from another.
        const pieces = w.mesh.skeleton.bones.map((b) => pieceOf(b.name as BoneName));
        w.mesh.geometry = tearGeometry(w.whole, pieces, new Map(), lostPieces).geometry;
      }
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

const armsOf = new WeakMap<THREE.BufferGeometry, THREE.BufferGeometry>();
/** Only what hangs from the bones of the arms. Shares everything but the list of corners. */
function onlyArms(whole: THREE.BufferGeometry, { bones }: THREE.Skeleton): THREE.BufferGeometry {
  const known = armsOf.get(whole);
  if (known) return known;
  const { position, skinIndex, skinWeight } = whole.attributes;
  const onArm = Array.from({ length: position.count }, (_, i) => {
    const heaviest = [0, 1, 2, 3].reduce((a, b) => (skinWeight.getComponent(i, b) > skinWeight.getComponent(i, a) ? b : a));
    return /^(arm|fore|hand)/.test(bones[skinIndex.getComponent(i, heaviest)].name);
  });
  const corners = whole.index ? Array.from(whole.index.array) : onArm.map((_, i) => i);
  const out = new THREE.BufferGeometry();
  for (const [name, attribute] of Object.entries(whole.attributes)) out.setAttribute(name, attribute);
  const kept: number[] = [];
  const groups = whole.groups.length > 0 ? whole.groups : [{ start: 0, count: corners.length, materialIndex: 0 }];
  for (const { start, count, materialIndex } of groups) {
    const from = kept.length;
    for (let i = start; i < start + count; i += 3) {
      const three = corners.slice(i, i + 3);
      if (three.every((v) => onArm[v])) kept.push(...three);
    }
    if (whole.groups.length > 0) out.addGroup(from, kept.length - from, materialIndex);
  }
  out.setIndex(kept);
  armsOf.set(whole, out);
  return out;
}

/** The arms alone, for the player who looks out of this soldier's eyes. */
export function createArms(kit: Kit): Rig {
  const rig = createRig(kit);
  rig.mesh.traverse((o) => {
    if (!(o instanceof THREE.SkinnedMesh)) return;
    o.geometry = onlyArms(o.geometry, o.skeleton);
    o.castShadow = false;
  });
  return rig;
}

// -- Weapons ------------------------------------------------------------------

const steel = new THREE.MeshLambertMaterial({ color: 0x25272a });
const blackened = new THREE.MeshLambertMaterial({ color: 0x17181a });
const furniture = new THREE.MeshLambertMaterial({ color: 0x4d4634 });
const wood = new THREE.MeshLambertMaterial({ color: 0x6b3d1e });

export interface GunModel {
  model: THREE.Group;
  /** Screwed to the end of the barrel, and hidden while there is none. */
  silencer: THREE.Mesh;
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

/** How the game's own guns are built. */
interface Build {
  barrel: number;
  /** Length of the stock behind the grip, or 0 for none. */
  stock: number;
  /** A curved or straight magazine and how long it is, or a box of belted rounds. */
  feed: { length: number; tilt: number } | "belt" | "drum";
  scope?: true;
  bipod?: true;
  launcher?: true;
  wood?: true;
}

const BUILDS: Record<PrimaryId, Build> = {
  rifle: { barrel: 0.62, stock: 0.26, feed: { length: 0.17, tilt: 0.15 }, launcher: true },
  carbine: { barrel: 0.5, stock: 0.26, feed: { length: 0.17, tilt: 0.15 } },
  battle: { barrel: 0.72, stock: 0.29, feed: { length: 0.14, tilt: 0.05 }, wood: true },
  smg: { barrel: 0.3, stock: 0.17, feed: { length: 0.21, tilt: 0.1 } },
  machinegun: { barrel: 0.74, stock: 0.26, feed: "belt", bipod: true },
  lightgun: { barrel: 0.7, stock: 0.26, feed: "drum", bipod: true, wood: true },
  sniper: { barrel: 0.86, stock: 0.26, feed: { length: 0.07, tilt: 0 }, scope: true },
  marksman: { barrel: 0.78, stock: 0.28, feed: { length: 0.12, tilt: 0.2 }, scope: true, wood: true },
};
/** Length of the slide and the magazine under the grip. */
const SIDEARMS: Record<SecondaryId, { slide: number; magazine: number }> = {
  pistol: { slide: 0.21, magazine: 0 },
  heavypistol: { slide: 0.25, magazine: 0 },
  machinepistol: { slide: 0.24, magazine: 0.12 },
};

/** Length and thickness, by whether it is for a sidearm. */
const SILENCER_SIZE = { short: [0.14, 0.017], long: [0.19, 0.021] } as const;

/** Screw a silencer on or off, which moves the end of the barrel. */
export function fitSilencer(gun: GunModel, on: boolean): void {
  if (gun.silencer.visible === on) return;
  gun.silencer.visible = on;
  gun.muzzle += (gun.silencer.geometry as THREE.CylinderGeometry).parameters.height * (on ? -1 : 1);
}

/** Weapon model with its origin at the trigger grip and barrel along -Z. */
export function createWeapon(gun: GunId, hostile: boolean, silenced: boolean): GunModel {
  const bare = createGun(gun, hostile);
  const [length, radius] = SILENCER_SIZE[isSidearm(gun) ? "short" : "long"];
  const silencer = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, length, 10), blackened);
  silencer.rotation.x = Math.PI / 2;
  silencer.position.set(0, bare.rise, bare.muzzle - length / 2);
  silencer.castShadow = true;
  silencer.visible = false;
  bare.model.add(silencer);
  const made = { ...bare, silencer };
  fitSilencer(made, silenced);
  return made;
}

function createGun(gun: GunId, hostile: boolean): Omit<GunModel, "silencer"> {
  const sidearm = isSidearm(gun);
  const original = originalWeapon((hostile && ENEMY_GUN_MODELS[gun]) || GUN_MODELS[gun]);
  if (original) {
    const { model, muzzle, support } = original;
    const reach = sidearm ? -0.39 : -0.22;
    return { model: new THREE.Group().add(model.clone()), muzzle: muzzle.z, fore: support.p.z, feed: -0.12, rise: muzzle.y, support, reach };
  }
  const model = new THREE.Group();
  const add = (m: THREE.Material, x: number, y: number, z: number, w: number, h: number, d: number, tilt = 0) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
    mesh.position.set(x, y, z);
    mesh.rotation.x = tilt;
    mesh.castShadow = true;
    model.add(mesh);
  };
  if (sidearm) {
    const { slide, magazine } = SIDEARMS[gun];
    const grip = hostile ? wood : furniture;
    add(steel, 0, 0.062, 0.035 - slide / 2, 0.034, 0.04, slide);
    add(steel, 0, 0.032, -0.05, 0.028, 0.025, 0.14);
    add(grip, 0, -0.02, 0.01, 0.034, 0.11, 0.05, 0.22);
    if (magazine > 0) add(steel, 0, -0.06 - magazine / 2, 0.025, 0.024, magazine, 0.036, 0.22);
    return { model, muzzle: 0.03 - slide, fore: 0, feed: 0.03, rise: 0.065, reach: -0.39 };
  }
  const { barrel, stock, feed, ...has } = BUILDS[gun];
  const grip = hostile || has.wood ? wood : furniture;
  // Short guns have a short handguard.
  const guard = Math.min(0.24, barrel * 0.6);
  add(steel, 0, 0.055, -0.1, 0.05, 0.08, 0.34);
  add(steel, 0, 0.065, -barrel / 2 - 0.1, 0.022, 0.022, barrel);
  add(grip, 0, 0.055, -0.24 - guard / 2, 0.052, 0.06, guard);
  add(grip, 0, -0.02, 0.01, 0.036, 0.11, 0.045, 0.3);
  add(grip, 0, 0.03, 0.07 + stock / 2, 0.042, 0.075, stock, -0.08);
  add(steel, 0, 0.12, -0.02, 0.02, 0.03, 0.12);
  if (has.scope) add(steel, 0, 0.14, -0.06, 0.045, 0.045, 0.28);
  if (has.bipod) for (const x of [0.03, -0.03]) add(steel, x, 0, -barrel + 0.08, 0.014, 0.17, 0.014, 0.25);
  if (has.launcher && !hostile) add(steel, 0, 0.005, -0.38, 0.042, 0.042, 0.26);
  if (feed === "belt") add(furniture, 0, -0.05, -0.15, 0.13, 0.14, 0.14);
  else if (feed === "drum") add(steel, 0, -0.05, -0.15, 0.07, 0.15, 0.15);
  else add(steel, 0, 0.025 - feed.length / 2, gun === "sniper" ? -0.12 : -0.15, 0.03, feed.length, 0.065, hostile ? 0.4 : feed.tilt);
  return { model, muzzle: -barrel - 0.1, fore: Math.max(-0.3, -0.24 - guard / 2), feed: -0.15, rise: 0.065, reach: -0.22 };
}

const isSidearm = (gun: GunId): gun is SecondaryId => gun in SECONDARIES;
