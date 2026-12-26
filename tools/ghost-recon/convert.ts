/** Turns files from your own copy of Ghost Recon (2001) into ones this game can load. See README.md. */
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { CARDS, COVERS, LOOKS, SOLDIERS, TREES, VEHICLE_MODELS, WEAPONS } from "../../client/model-list.ts";
import { MOTION_NAMES } from "../../client/motion-list.ts";
import { SOUND_LOOKS, SOUNDS } from "../../client/sound-list.ts";
import { type Character, parseCharacter, parseModel, parseVehicle, type Shape } from "./model.ts";
import { packLevel, type Theme } from "../../shared/level.ts";
import { convertLevel } from "./levels.ts";
import { Library } from "./library.ts";
import { parseMap } from "./map.ts";
import { parseMission, parseSurroundings } from "./mission.ts";
import { type Motion, parseMotion } from "./motion.ts";
import { packLevelModel } from "./pack-level.ts";
import { packCharacters, packShapes, VEHICLE } from "./pack-models.ts";
import { packMotions } from "./pack-motions.ts";
import { convertSounds } from "./sound.ts";
import { vehicleParts } from "./vehicle.ts";
import { bleach, crop, parseTexture, type Picture, toPng, trim } from "./texture.ts";

const root = path.join(import.meta.dirname, "../..");
const given = process.argv.slice(2);
const sources = (given.length > 0 ? given : ["TEMP_DATA_AND_MODS", "TEMP_DATA", "TEMP_MODS"]).map((s) => path.resolve(root, s));
const target = path.join(root, ".local/assets/ghost-recon");

const found: string[] = [];
for (const source of sources) {
  const entries = await readdir(source, { recursive: true, withFileTypes: true }).catch(() => []);
  found.push(...entries.filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)));
}
const library = new Library(found);

/** Where a file is that another one names. */
function find(name: string, near?: string): string {
  const file = library.find(name, near);
  if (!file) throw new Error(`${name} was not found in ${sources.join(" or ")}`);
  return file;
}
const read = (name: string, near?: string): Promise<Uint8Array> => readFile(find(name, near));

/** Models may still name the drawing a texture was made from, and where its artist kept it. */
const textureName = (name: string) => `${name.toLowerCase().replace(/^.*[\\/]/, "").replace(/\.\w+$/, "")}.rsb`;
const pictures = new Map<string, Picture>();
/** Stands in for pictures that the original names but lacks. */
const PLAIN: Picture = { width: 1, height: 1, pixels: Uint8Array.of(128, 128, 128, 255) };
/** With `near`, the file that names the picture, a missing one is replaced by a plain one. */
async function loadPicture(name: string, near?: string): Promise<Picture> {
  const file = textureName(name);
  const picture = pictures.get(file) ?? (near && !library.find(file) ? PLAIN : parseTexture(await read(file, near)));
  pictures.set(file, picture);
  return picture;
}
const picture = (name: string) => pictures.get(textureName(name))!;
async function loadPictures(shapes: Iterable<Shape>, near?: string): Promise<void> {
  for (const { parts } of shapes) {
    for (const { texture, over } of parts) for (const name of [texture, over?.texture]) if (name) await loadPicture(name, near);
  }
}

async function save(name: string, bytes: Uint8Array): Promise<void> {
  await writeFile(path.join(target, name), bytes);
  console.log(`${name}: ${(bytes.length / 1e6).toFixed(1)} MB`);
}

await mkdir(target, { recursive: true });

/** Some files are only in an expansion, or in a form that can't be read. The game has something to show in their place. */
async function attempt<T>(name: string, load: () => Promise<T>): Promise<T | null> {
  try {
    return await load();
  } catch (error) {
    console.log(`${name} is left out: ${error instanceof Error ? error.message : error}`);
    return null;
  }
}

type Named = readonly [name: string, file: string];

/** The people, with the faces that were chosen for them. */
async function loadCharacters(list: typeof SOLDIERS | (typeof LOOKS)[Theme]["soldiers"], near?: string): Promise<Map<string, Character>> {
  const characters = new Map<string, Character>();
  for (const [name, { body, face }] of Object.entries(list)) {
    const character = await attempt(name, async () => parseCharacter(await read(`${body}.chr`, near)));
    if (!character) continue;
    for (const part of character.parts) if (part.texture && textureName(part.texture) === "head.rsb") part.texture = face;
    characters.set(name, character);
  }
  await loadPictures(characters.values(), near);
  return characters;
}

async function loadWeapons(list: readonly Named[], near?: string): Promise<Map<string, Shape>> {
  const weapons = new Map<string, Shape>();
  for (const [name, file] of list) {
    const weapon = await attempt(name, async () => parseModel(await read(`${file}.qob`, near))[0]);
    if (weapon) weapons.set(name, weapon);
  }
  await loadPictures(weapons.values(), near);
  return weapons;
}

/** Every part that moves by itself, such as "jeep:wheel0". */
async function loadVehicles(list: Partial<typeof VEHICLE_MODELS>, near?: string): Promise<Map<string, Shape>> {
  const vehicles = new Map<string, Shape>();
  for (const [kind, { file, scale, back }] of Object.entries(list)) {
    const parts = await attempt(kind, async () => vehicleParts(parseVehicle(await read(`${file}.pob`, near)), scale, back));
    for (const [part, shape] of parts ?? []) vehicles.set(`${kind}:${part}`, shape);
  }
  await loadPictures(vehicles.values(), near);
  return vehicles;
}

const maps = new Map<string, Shape[]>();
async function loadTrees(kinds: Record<string, readonly Named[]>, near?: string): Promise<Map<string, Shape>> {
  const trees = new Map<string, Shape>();
  for (const [kind, list] of Object.entries(kinds)) {
    for (const [i, [level, name]] of list.entries()) {
      const shapes = maps.get(level) ?? parseModel(await read(`${level}.map`, near));
      maps.set(level, shapes);
      const shape = shapes.find((s) => s.name.replace(/\d+$/, "").toLowerCase() === name.toLowerCase());
      if (!shape) throw new Error(`${level}.map has no ${name}`);
      trees.set(`${kind}:${i}`, shape);
    }
  }
  await loadPictures(trees.values(), near);
  return trees;
}

const characters = await loadCharacters(SOLDIERS);
await save("soldiers.glb", packCharacters(characters, picture));

// Offsets between bones are only stored with the characters, so their skeleton carries the motions.
const motions = new Map<string, Motion>();
for (const name of MOTION_NAMES) motions.set(name, parseMotion(await read(`${name}.bmf`)));
await save("motions.glb", packMotions(motions, characters.values().next().value!.bones));

await save("weapons.glb", packShapes(await loadWeapons(Object.entries(WEAPONS)), picture));
await save("vehicles.glb", packShapes(await loadVehicles(VEHICLE_MODELS), picture, VEHICLE));
await save("trees.glb", packShapes(await loadTrees(TREES), picture));
for (const [name, file] of Object.entries(CARDS)) await save(`${name}.png`, toPng(bleach(trim(await loadPicture(file)))));

/** The rings of the sniper rifles' sight, in the top left of a picture with other marks. */
const SIGHT = 112 / 128;
const sight = await attempt("scope", async () => crop(await loadPicture("reticle_sr"), [0, 0, SIGHT, SIGHT]));
if (sight) await save("scope.png", toPng(sight));

await save("sounds.bin", await convertSounds(SOUNDS, library, readFile));

/** A picture, or the part of it that was chosen. */
const part = async (from: string | readonly [string, Parameters<typeof crop>[1]], near?: string) =>
  typeof from === "string" ? loadPicture(from, near) : crop(await loadPicture(from[0], near), from[1]);

for (const [theme, look] of Object.entries(LOOKS)) {
  const [game, level] = look.from;
  const near = library.find(level);
  if (!near) {
    console.log(`${game} was not found, so its looks are left out`);
    continue;
  }
  pictures.clear();
  await mkdir(path.join(target, theme), { recursive: true });
  await save(`${theme}/soldiers.glb`, packCharacters(await loadCharacters(look.soldiers, near), picture));
  await save(`${theme}/weapons.glb`, packShapes(await loadWeapons(Object.entries(look.weapons), near), picture));
  await save(`${theme}/vehicles.glb`, packShapes(await loadVehicles(look.vehicles, near), picture, VEHICLE));
  await save(`${theme}/sounds.bin`, await convertSounds(SOUND_LOOKS[theme as Theme], library, readFile, near));
  if (Object.keys(look.trees).length > 0) await save(`${theme}/trees.glb`, packShapes(await loadTrees(look.trees, near), picture));
  for (const [name, from] of Object.entries(look.cards)) await save(`${theme}/${name}.png`, toPng(bleach(trim(await part(from, near)))));
}

for (const [biome, covers] of Object.entries(COVERS)) {
  const near = biome === "desert" ? library.find(LOOKS.desert.from[1]) : undefined;
  if (biome === "desert" && !near) continue;
  pictures.clear();
  const folder = path.join(biome === "any" ? "" : biome, "covers");
  await mkdir(path.join(target, folder), { recursive: true });
  for (const [name, from] of Object.entries(covers)) {
    const cover = await attempt(name, () => part(typeof from === "object" && "picture" in from ? from.picture : from, near));
    if (cover) await save(`${folder}/${name}.png`, toPng(cover));
  }
}

/** Missions and multiplayer levels, by how their files are named. The training ground is left out. */
const GAMES: { game: string; files: RegExp; theme?: Theme }[] = [
  { game: "Ghost Recon", files: /^mp?\d\d_.*\.mis$/ },
  { game: "Desert Siege", files: /^dp?\d\d_.*\.mis$/, theme: "desert" },
  { game: "Island Thunder", files: /^cp?\d\d_.*\.mis$/, theme: "island" },
];
await mkdir(path.join(target, "levels"), { recursive: true });
const levels: { id: string; name: string; game: string }[] = [];
const text = async (file: string) => new TextDecoder("latin1").decode(await readFile(file));
for (const { game, files, theme } of GAMES) {
  for (const name of library.names.filter((n) => files.test(n)).sort()) {
    const id = `gr-${path.basename(name, ".mis").replace(/[^a-z0-9]+/g, "-")}`;
    try {
      const at = find(name);
      const mission = parseMission(await text(at));
      const environment = find(mission.environment, at);
      const around = parseSurroundings(await text(environment));
      const map = find(around.map, environment);
      const source = parseMap(await readFile(map));
      const converted = convertLevel(source, mission, around, theme);
      const sky = around.sky ? parseModel(await read(around.sky, map)) : [];
      pictures.clear();
      await loadPictures([...source.rooms, ...source.props.values(), ...sky], map);
      await save(`levels/${id}.bin`, packLevel(converted.level));
      await save(`levels/${id}.glb`, packLevelModel(converted, source, sky, picture));
      levels.push({ id, name: mission.name, game });
    } catch (error) {
      // One broken level shouldn't keep the others from being played.
      console.error(`${name} can't be converted:`, error);
      process.exitCode = 1;
    }
  }
}
await save("levels/index.json", new TextEncoder().encode(JSON.stringify(levels)));
