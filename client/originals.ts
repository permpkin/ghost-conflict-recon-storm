import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { TreeKind } from "../shared/map";
import { loadLocalModel, loadLocalPicture } from "./local-files";
import { CARDS, type SoldierModel, type TreeModel, type WeaponModel } from "./model-list";

/** Models of the original Ghost Recon, for people who converted their own copy with `npm run convert`. */

type Card = keyof typeof CARDS;

export interface OriginalSoldier {
  geometry: THREE.BufferGeometry;
  materials: THREE.Material[];
  /** For each bone of the original skeleton, its name and the way from the model into it. */
  bones: { name: string; inverse: THREE.Matrix4 }[];
}

export interface OriginalWeapon {
  model: THREE.Object3D;
  /** The end of the barrel and the place of the support hand, from the trigger hand. */
  muzzle: THREE.Vector3;
  support: { p: THREE.Vector3; q: THREE.Quaternion };
}

export interface OriginalTree {
  /** Standing on the origin. The ones that stand in for our own trees are a metre tall. */
  geometry: THREE.BufferGeometry;
  material: THREE.Material | THREE.Material[];
}

const soldiers = new Map<string, OriginalSoldier>();
const weapons = new Map<string, OriginalWeapon>();
const trees = new Map<string, OriginalTree[]>();
const cards = new Map<string, THREE.Texture>();

export const originalSoldier = (name: SoldierModel) => soldiers.get(name);
export const originalWeapon = (name: WeaponModel) => weapons.get(name);
/** The kinds of tree to pick from, or none. */
export const originalTrees = (kind: TreeModel | TreeKind): readonly OriginalTree[] => trees.get(kind) ?? [];
export const originalCard = (name: Card) => cards.get(name);

/** The original drew its pictures brighter than they are stored. */
const BRIGHT = 2.2;

const materials = new Map<THREE.Material, THREE.MeshLambertMaterial>();
/** The plain kind of material everything else in the game has. */
function plain(m: THREE.Material): THREE.MeshLambertMaterial {
  const { map, alphaTest, side } = m as THREE.MeshStandardMaterial;
  const made = materials.get(m) ?? new THREE.MeshLambertMaterial({ map, alphaTest, side });
  made.color.setScalar(BRIGHT);
  materials.set(m, made);
  return made;
}

/** The parts of a model joined into one, with a group for each material. */
export function joinModel(o: THREE.Object3D): { geometry: THREE.BufferGeometry; materials: THREE.Material[]; meshes: THREE.Mesh[] } {
  const meshes: THREE.Mesh[] = [];
  o.traverse((c) => c instanceof THREE.Mesh && meshes.push(c));
  return { geometry: mergeGeometries(meshes.map((m) => m.geometry as THREE.BufferGeometry), true), materials: meshes.map((m) => plain(m.material as THREE.Material)), meshes };
}

/** Seen from both sides and lit from above, like the other plants. */
function leafy(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const index = Array.from(g.index!.array);
  g.setIndex([...index, ...index.toReversed()]);
  const { normal } = g.attributes;
  for (let i = 0; i < normal.count; i++) normal.setXYZ(i, 0, 1, 0);
  return g;
}

async function loadSoldiers(): Promise<void> {
  const file = await loadLocalModel("soldiers");
  for (const root of file?.scene.children ?? []) {
    const { geometry, materials, meshes } = joinModel(root);
    const { bones, boneInverses } = (meshes[0] as THREE.SkinnedMesh).skeleton;
    const name = root.userData.name as string;
    soldiers.set(name, { geometry, materials, bones: bones.map((b, i) => ({ name: (b.userData.name as string).slice(name.length + 1), inverse: boneInverses[i] })) });
  }
}

async function loadWeapons(): Promise<void> {
  const file = await loadLocalModel("weapons");
  for (const root of file?.scene.children ?? []) {
    const name = root.userData.name as string;
    const joint = (n: string) => {
      const found = root.children.find((c) => c.userData.name === `${name}:${n}`);
      if (!found) throw new Error(`${name} has no ${n}`);
      return found;
    };
    const [end, hand] = [joint("MuzzleFlashPoint"), joint("LeftHandPoint")];
    const { geometry, materials } = joinModel(root);
    const model = new THREE.Mesh(geometry, materials);
    model.castShadow = true;
    weapons.set(name, { model, muzzle: end.position, support: { p: hand.position, q: hand.quaternion } });
  }
}

async function loadTrees(): Promise<void> {
  const file = await loadLocalModel("trees");
  for (const root of file?.scene.children ?? []) {
    const [kind] = (root.userData.name as string).split(":");
    const { geometry, materials } = joinModel(root);
    geometry.computeBoundingBox();
    geometry.scale(...(new THREE.Vector3().setScalar(1 / geometry.boundingBox!.max.y).toArray()));
    geometry.clearGroups();
    const material = materials[0] as THREE.MeshLambertMaterial;
    material.side = THREE.FrontSide;
    // Bare trees have pale bark already.
    if (kind === "dead") material.color.setScalar(1);
    trees.set(kind, [...(trees.get(kind) ?? []), { geometry: leafy(geometry), material }]);
  }
}

async function loadCards(): Promise<void> {
  await Promise.all(Object.keys(CARDS).map(async (name) => {
    const picture = await loadLocalPicture(name);
    if (!picture) return;
    const texture = new THREE.CanvasTexture(picture);
    // Bitmaps are already turned the right way up.
    texture.flipY = false;
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 4;
    cards.set(name, texture);
  }));
}

/** Load whatever was converted. Anything missing or broken keeps its usual look. */
export async function loadOriginals(): Promise<void> {
  const results = await Promise.allSettled([loadSoldiers(), loadWeapons(), loadTrees(), loadCards()]);
  for (const r of results) if (r.status === "rejected") console.error("Converted files didn't load", r.reason);
}
