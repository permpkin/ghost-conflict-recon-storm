import type { GLTF } from "three/addons/loaders/GLTFLoader.js";
import { isMadeId, type Level, parseLevel } from "../shared/level";
import { readMade } from "../shared/level-source";
import { fetchMade, listMade } from "./made-levels";

/** Whether files converted from Ghost Recon came with this build. */
export const CONVERTED = import.meta.env.DEV || import.meta.env.VITE_CONVERTED === true;
/** Whether the server runs on the player's own computer, which is the only kind that keeps levels from the 3D level editor. */
export const AT_HOME = import.meta.env.DEV || import.meta.env.MODE === "home";

const FOLDER = "/local/ghost-recon";

/** The file, or null when it was never converted. */
export async function fetchLocal(name: string, magic: string): Promise<ArrayBuffer | null> {
  if (!CONVERTED) return null;
  const response = await fetch(`${FOLDER}/${name}`);
  if (!response.ok) return null;
  const bytes = await response.arrayBuffer();
  // For files it lacks, the server answers with the page itself.
  return new TextDecoder("latin1").decode(bytes.slice(0, 4)).includes(magic) ? bytes : null;
}

export async function loadLocalModel(name: string): Promise<GLTF | null> {
  const bytes = await fetchLocal(`${name}.glb`, "glTF");
  if (!bytes) return null;
  const { GLTFLoader } = await import("three/addons/loaders/GLTFLoader.js");
  return new GLTFLoader().parseAsync(bytes, "");
}

export interface LevelEntry {
  id: string;
  name: string;
  /** Which game or expansion it is from. */
  game?: string;
}

/** Levels converted from the original, and those from the 3D level editor. They only play on a server that has their files too. */
export async function listLevels(): Promise<LevelEntry[]> {
  const [converted, made] = await Promise.all([listConverted(), AT_HOME ? listMade() : []]);
  return [...converted, ...made.map(({ id, name }) => ({ id, name, game: "My levels" }))];
}

export async function listConverted(): Promise<LevelEntry[]> {
  // In development the game server may not have their files.
  if (import.meta.env.DEV) return [];
  const bytes = await fetchLocal("levels/index.json", "[");
  return bytes ? (JSON.parse(new TextDecoder().decode(bytes)) as LevelEntry[]) : [];
}

export const MISSING = "This level isn't in this copy of the game";

/** The level itself, without anything to draw. */
export async function fetchLevel(id: string): Promise<Level> {
  if (isMadeId(id)) return readMade(id, await fetchMade(id));
  const bytes = await fetchLocal(`levels/${id}.bin`, "GRLV");
  if (!bytes) throw new Error(MISSING);
  return parseLevel(id, bytes);
}

export async function loadLocalPicture(name: string): Promise<ImageBitmap | null> {
  const bytes = await fetchLocal(`${name}.png`, "PNG");
  return bytes && createImageBitmap(new Blob([bytes], { type: "image/png" }), { imageOrientation: "flipY" });
}
