/** Turns files from your own copy of Ghost Recon (2001) into ones this game can load. See README.md. */
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { CARDS, SOLDIERS, TREES, WEAPONS } from "../../client/model-list.ts";
import { MOTION_NAMES } from "../../client/motion-list.ts";
import { type Character, parseCharacter, parseModel, type Shape } from "./model.ts";
import { packLevel } from "../../shared/level.ts";
import { convertLevel } from "./levels.ts";
import { parseMap } from "./map.ts";
import { parseMission, parseSurroundings } from "./mission.ts";
import { type Motion, parseMotion } from "./motion.ts";
import { packLevelModel } from "./pack-level.ts";
import { packCharacters, packShapes } from "./pack-models.ts";
import { packMotions } from "./pack-motions.ts";
import { bleach, parseTexture, type Picture, toPng, trim } from "./texture.ts";

const root = path.join(import.meta.dirname, "../..");
const given = process.argv.slice(2);
const sources = (given.length > 0 ? given : ["TEMP_DATA", "TEMP_MODS"]).map((s) => path.resolve(root, s));
const target = path.join(root, ".local/assets/ghost-recon");

/** Every file by its name in lower case. Some names are used twice, for files that are the same. */
const files = new Map<string, string>();
for (const source of sources) {
  const entries = await readdir(source, { recursive: true, withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    const name = e.name.toLowerCase();
    if (e.isFile() && !files.has(name)) files.set(name, path.join(e.parentPath, e.name));
  }
}

async function read(name: string): Promise<Uint8Array> {
  const file = files.get(name.toLowerCase());
  if (!file) throw new Error(`${name} was not found in ${sources.join(" or ")}`);
  return readFile(file);
}

/** Models may still name the drawing a texture was made from. */
const textureName = (name: string) => `${name.toLowerCase().replace(/\.\w+$/, "")}.rsb`;
const pictures = new Map<string, Picture>();
/** Stands in for pictures that the original names but lacks. */
const PLAIN: Picture = { width: 1, height: 1, pixels: Uint8Array.of(128, 128, 128, 255) };
async function loadPicture(name: string, spare = false): Promise<Picture> {
  const file = textureName(name);
  const picture = pictures.get(file) ?? (spare && !files.has(file) ? PLAIN : parseTexture(await read(file)));
  pictures.set(file, picture);
  return picture;
}
const picture = (name: string) => pictures.get(textureName(name))!;
async function loadPictures(shapes: Iterable<Shape>, spare = false): Promise<void> {
  for (const { parts } of shapes) {
    for (const { texture, over } of parts) for (const name of [texture, over?.texture]) if (name) await loadPicture(name, spare);
  }
}

async function save(name: string, bytes: Uint8Array): Promise<void> {
  await writeFile(path.join(target, name), bytes);
  console.log(`${name}: ${(bytes.length / 1e6).toFixed(1)} MB`);
}

await mkdir(target, { recursive: true });

// Offsets between bones are only stored with the characters, so their skeleton carries the motions.
const characters = new Map<string, Character>();
for (const [name, { body, face }] of Object.entries(SOLDIERS)) {
  const character = parseCharacter(await read(`${body}.chr`));
  for (const part of character.parts) if (part.texture && textureName(part.texture) === "head.rsb") part.texture = face;
  characters.set(name, character);
}
await loadPictures(characters.values());
await save("soldiers.glb", packCharacters(characters, picture));

const motions = new Map<string, Motion>();
for (const name of MOTION_NAMES) motions.set(name, parseMotion(await read(`${name}.bmf`)));
await save("motions.glb", packMotions(motions, characters.values().next().value!.bones));

const weapons = new Map<string, Shape>();
for (const [name, file] of Object.entries(WEAPONS)) weapons.set(name, parseModel(await read(`${file}.qob`))[0]);
await loadPictures(weapons.values());
await save("weapons.glb", packShapes(weapons, picture));

const maps = new Map<string, Shape[]>();
const trees = new Map<string, Shape>();
for (const [kind, list] of Object.entries(TREES)) {
  for (const [i, [level, name]] of list.entries()) {
    const shapes = maps.get(level) ?? parseModel(await read(`${level}.map`));
    maps.set(level, shapes);
    const shape = shapes.find((s) => s.name.replace(/\d+$/, "") === name);
    if (!shape) throw new Error(`${level}.map has no ${name}`);
    trees.set(`${kind}:${i}`, shape);
  }
}
await loadPictures(trees.values());
await save("trees.glb", packShapes(trees, picture));

for (const [name, file] of Object.entries(CARDS)) await save(`${name}.png`, toPng(bleach(trim(await loadPicture(file)))));

/** Missions of the campaign and the multiplayer levels. The training ground is left out. */
const missions = [...files.keys()].filter((name) => /^mp?\d\d_.*\.mis$/.test(name)).sort();
await mkdir(path.join(target, "levels"), { recursive: true });
const found: { id: string; name: string }[] = [];
const text = async (name: string) => new TextDecoder("latin1").decode(await read(name));
for (const file of missions) {
  const id = `gr-${path.basename(file, ".mis").replace(/[^a-z0-9]+/g, "-")}`;
  try {
    const mission = parseMission(await text(file));
    const around = parseSurroundings(await text(mission.environment));
    const source = parseMap(await read(around.map));
    const converted = convertLevel(source, mission, around);
    const sky = around.sky ? parseModel(await read(around.sky)) : [];
    pictures.clear();
    await loadPictures([...source.rooms, ...source.props.values(), ...sky], true);
    await save(`levels/${id}.bin`, packLevel(converted.level));
    await save(`levels/${id}.glb`, packLevelModel(converted, source, sky, picture));
    found.push({ id, name: mission.name });
  } catch (error) {
    // One broken level shouldn't keep the others from being played.
    console.error(`${file} can't be converted:`, error);
    process.exitCode = 1;
  }
}
await save("levels/index.json", new TextEncoder().encode(JSON.stringify(found)));
