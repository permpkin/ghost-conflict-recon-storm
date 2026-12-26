import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { Theme } from "../shared/level";
import type { CamoId } from "../shared/loadout";
import type { Biome, GameMap, TreeKind } from "../shared/map";
import { VEHICLE_KINDS, type VehicleKind, VEHICLES } from "../shared/vehicle";
import { loadLocalModel, loadLocalPicture } from "./local-files";
import { CARDS, type Cover, COVERS, LOOKS, type SoldierModel, SOLDIERS, type TreeModel, type WeaponModel } from "./model-list";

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

export interface OriginalPiece {
  geometry: THREE.BufferGeometry;
  materials: THREE.Material[];
  /** Where its middle goes. */
  at: THREE.Vector3;
}

/** In vehicle space, but for the wheels, whose height is above the ground. */
export interface OriginalVehicle {
  body: OriginalPiece;
  /** Axle by axle from the front, left then right. */
  wheels: OriginalPiece[];
  turret?: OriginalPiece;
  gun?: OriginalPiece;
}

class Collection {
  readonly soldiers = new Map<string, OriginalSoldier>();
  readonly weapons = new Map<string, OriginalWeapon>();
  readonly vehicles = new Map<string, OriginalVehicle>();
  readonly trees = new Map<string, OriginalTree[]>();
  readonly cards = new Map<string, THREE.Texture>();
}
const usual = new Collection();
const themed: Record<Theme, Collection> = { desert: new Collection(), island: new Collection() };
let theme: Theme | null = null;
let land: Biome = "forest";
const covers = new Map<string, ImageBitmap>();

/** Choose the look for everything made from now on. */
export function dressFor({ level, biome }: GameMap): void {
  theme = level?.info.theme ?? (biome === "desert" ? "desert" : null);
  land = theme === "desert" ? "desert" : biome;
}

/** The look and the land that were chosen last. */
export const landscape = () => ({ theme, land });

const pick = <T>(from: (c: Collection) => T | undefined): T | undefined => (theme && from(themed[theme])) ?? from(usual);

/** Which uniforms are the ones to wear for each camouflage. The rest are dyed. */
const WORN: Partial<Record<CamoId, Collection>> = { woodland: usual, desert: themed.desert, jungle: themed.island };
/** Light and dark ends of a dye, as shares of red, green and blue. */
const DYES: Partial<Record<CamoId, readonly [number, number, number]>> = { urban: [0.95, 1, 1.08], snow: [2.3, 2.35, 2.45], black: [0.36, 0.37, 0.4] };

export function originalSoldier(name: SoldierModel, camo: CamoId): OriginalSoldier | undefined {
  const dye = DYES[camo];
  // The expansions have paler uniforms, which would wash out.
  const from = dye ? usual : WORN[camo];
  const found = from ? (from.soldiers.get(name) ?? usual.soldiers.get(name)) : pick((c) => c.soldiers.get(name));
  return found && dye ? { ...found, materials: found.materials.map((m) => dyed(m, camo, dye)) } : found;
}

/** The first of these that was converted. */
export function originalWeapon(names: readonly WeaponModel[]): OriginalWeapon | undefined {
  for (const name of names) {
    const found = pick((c) => c.weapons.get(name));
    if (found) return found;
  }
}

export const originalVehicle = (kind: VehicleKind) => pick((c) => c.vehicles.get(kind));

const FACES = new Set([SOLDIERS, ...Object.values(LOOKS).map((l) => l.soldiers)].flatMap((list) => Object.values(list).map((s) => s.face as string)));
const dyes = new Map<string, THREE.Material>();
/** The same cloth in another colour. Faces stay as they are. */
function dyed(material: THREE.Material, camo: CamoId, [r, g, b]: readonly [number, number, number]): THREE.Material {
  const { map } = material as THREE.MeshLambertMaterial;
  if (!map || FACES.has(material.name)) return material;
  const key = `${camo}:${material.uuid}`;
  const known = dyes.get(key);
  if (known) return known;
  const image = map.image as ImageBitmap;
  const canvas = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height });
  const paint = canvas.getContext("2d")!;
  paint.drawImage(image, 0, 0);
  const pixels = paint.getImageData(0, 0, canvas.width, canvas.height);
  const { data } = pixels;
  for (let i = 0; i < data.length; i += 4) {
    const grey = data[i] * 0.3 + data[i + 1] * 0.59 + data[i + 2] * 0.11;
    [data[i], data[i + 1], data[i + 2]] = [grey * r, grey * g, grey * b];
  }
  paint.putImageData(pixels, 0, 0);
  const cloth = new THREE.CanvasTexture(canvas);
  Object.assign(cloth, { flipY: map.flipY, colorSpace: map.colorSpace, wrapS: map.wrapS, wrapT: map.wrapT });
  const made = (material as THREE.MeshLambertMaterial).clone();
  made.map = cloth;
  dyes.set(key, made);
  return made;
}
/** The kinds of tree to pick from, or none. */
export const originalTrees = (kind: TreeModel | TreeKind): readonly OriginalTree[] => pick((c) => c.trees.get(kind)) ?? [];
export const originalCard = (name: Card) => pick((c) => c.cards.get(name));
export interface OriginalCover {
  picture: ImageBitmap;
  /** Width and height it had in the original, when it isn't stretched to the size of ours. */
  metres?: readonly [number, number];
}

/** What covers this on the kind of land being drawn, or on another. */
export function originalCover(name: Cover, biome: Biome = land): OriginalCover | undefined {
  for (const from of [biome, "any"] as const) {
    const picture = covers.get(`${from}:${name}`);
    const source = COVERS[from][name];
    if (picture && source) return { picture, metres: typeof source === "object" && "metres" in source ? source.metres : undefined };
  }
}

/** The original drew its pictures brighter than they are stored. */
const BRIGHT = 2.2;

const materials = new Map<THREE.Material, THREE.MeshLambertMaterial>();
/** The plain kind of material everything else in the game has. */
function plain(m: THREE.Material): THREE.MeshLambertMaterial {
  const { map, alphaTest, side } = m as THREE.MeshStandardMaterial;
  const made = materials.get(m) ?? new THREE.MeshLambertMaterial({ map, alphaTest, side });
  made.color.setScalar(BRIGHT);
  made.name = m.name;
  materials.set(m, made);
  return made;
}

/** The parts of a model joined into one, with a group for each material. */
export function joinModel(o: THREE.Object3D): { geometry: THREE.BufferGeometry; materials: THREE.Material[]; meshes: THREE.Mesh[] } {
  const meshes: THREE.Mesh[] = [];
  o.traverse((c) => c instanceof THREE.Mesh && meshes.push(c));
  const geometries = meshes.map((m) => m.geometry as THREE.BufferGeometry);
  // Parts lit in different ways don't have the same attributes, but have to be joined all the same.
  for (const [name, { itemSize }] of geometries.flatMap((g) => Object.entries(g.attributes))) {
    for (const g of geometries) if (!g.hasAttribute(name)) g.setAttribute(name, new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * itemSize), itemSize));
  }
  return { geometry: mergeGeometries(geometries, true), materials: meshes.map((m) => plain(m.material as THREE.Material)), meshes };
}

/** Seen from both sides and lit from above, like the other plants. */
function leafy(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const index = Array.from(g.index!.array);
  g.setIndex([...index, ...index.toReversed()]);
  const { normal } = g.attributes;
  for (let i = 0; i < normal.count; i++) normal.setXYZ(i, 0, 1, 0);
  return g;
}

async function loadSoldiers({ soldiers }: Collection, folder: string): Promise<void> {
  const file = await loadLocalModel(`${folder}soldiers`);
  for (const root of file?.scene.children ?? []) {
    const { geometry, materials, meshes } = joinModel(root);
    const { bones, boneInverses } = (meshes[0] as THREE.SkinnedMesh).skeleton;
    const name = root.userData.name as string;
    soldiers.set(name, { geometry, materials, bones: bones.map((b, i) => ({ name: (b.userData.name as string).slice(name.length + 1), inverse: boneInverses[i] })) });
  }
}

async function loadWeapons({ weapons }: Collection, folder: string): Promise<void> {
  const file = await loadLocalModel(`${folder}weapons`);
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

async function loadVehicles({ vehicles }: Collection, folder: string): Promise<void> {
  const file = await loadLocalModel(`${folder}vehicles`);
  const pieces = new Map<string, OriginalPiece>();
  for (const root of file?.scene.children ?? []) {
    const { geometry, materials } = joinModel(root);
    pieces.set(root.userData.name as string, { geometry, materials, at: root.children.find((c) => !(c instanceof THREE.Mesh))!.position.clone() });
  }
  for (const kind of VEHICLE_KINDS) {
    const [body, turret, gun] = ["body", "turret", "gun"].map((part) => pieces.get(`${kind}:${part}`));
    if (!body) continue;
    const { ride, axles, type } = VEHICLES[kind];
    body.geometry.translate(body.at.x, body.at.y - ride, body.at.z);
    for (const part of [turret, gun]) if (part) part.at.y -= ride;
    const wheels = type === "tracks" ? [] : Array.from({ length: axles.length * 2 }, (_, i) => pieces.get(`${kind}:wheel${i}`)!);
    if (wheels.some((w) => !w)) throw new Error(`${kind} lacks a wheel`);
    vehicles.set(kind, { body, wheels, turret, gun });
  }
}

async function loadTrees({ trees }: Collection, folder: string): Promise<void> {
  const file = await loadLocalModel(`${folder}trees`);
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

async function loadCards({ cards }: Collection, folder: string, names: string[]): Promise<void> {
  await Promise.all(names.map(async (name) => {
    const picture = await loadLocalPicture(`${folder}${name}`);
    if (!picture) return;
    const texture = new THREE.CanvasTexture(picture);
    // Bitmaps are already turned the right way up.
    texture.flipY = false;
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 4;
    cards.set(name, texture);
  }));
}

async function loadCovers(of: Biome | "any"): Promise<void> {
  await Promise.all(Object.keys(COVERS[of]).map(async (name) => {
    const picture = await loadLocalPicture(`${of === "any" ? "" : `${of}/`}covers/${name}`);
    if (picture) covers.set(`${of}:${name}`, picture);
  }));
}

/** Load whatever was converted. Anything missing or broken keeps its usual look. */
export async function loadOriginals(): Promise<void> {
  const looks = Object.entries(LOOKS).map(([name, look]) => ({ into: themed[name as Theme], folder: `${name}/`, look }));
  const results = await Promise.allSettled([
    ...[{ into: usual, folder: "", look: { cards: CARDS } }, ...looks].flatMap(({ into, folder, look }) => [
      loadSoldiers(into, folder),
      loadWeapons(into, folder),
      loadVehicles(into, folder),
      loadCards(into, folder, Object.keys(look.cards)),
      loadTrees(into, folder),
    ]),
    ...(Object.keys(COVERS) as (keyof typeof COVERS)[]).map(loadCovers),
  ]);
  for (const r of results) if (r.status === "rejected") console.error("Converted files didn't load", r.reason);
}
