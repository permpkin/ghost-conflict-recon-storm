/** Turns files from your own copy of Ghost Recon (2001) into ones this game can load. See README.md. */
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { CARDS, SOLDIERS, TREES, WEAPONS } from "../../client/model-list.ts";
import { MOTION_NAMES } from "../../client/motion-list.ts";
import { type Character, parseCharacter, parseModel, type Shape } from "./model.ts";
import { type Motion, parseMotion } from "./motion.ts";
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
async function loadPicture(name: string): Promise<Picture> {
  const file = textureName(name);
  const picture = pictures.get(file) ?? parseTexture(await read(file));
  pictures.set(file, picture);
  return picture;
}
const picture = (name: string) => pictures.get(textureName(name))!;
async function loadPictures(shapes: Iterable<Shape>): Promise<void> {
  for (const { parts } of shapes) for (const { texture } of parts) if (texture) await loadPicture(texture);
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

const levels = new Map<string, Shape[]>();
const trees = new Map<string, Shape>();
for (const [kind, list] of Object.entries(TREES)) {
  for (const [i, [level, name]] of list.entries()) {
    const shapes = levels.get(level) ?? parseModel(await read(`${level}.map`));
    levels.set(level, shapes);
    const shape = shapes.find((s) => s.name.replace(/\d+$/, "") === name);
    if (!shape) throw new Error(`${level}.map has no ${name}`);
    trees.set(`${kind}:${i}`, shape);
  }
}
await loadPictures(trees.values());
await save("trees.glb", packShapes(trees, picture));

for (const [name, file] of Object.entries(CARDS)) await save(`${name}.png`, toPng(bleach(trim(await loadPicture(file)))));
