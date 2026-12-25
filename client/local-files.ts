import type { GLTF } from "three/addons/loaders/GLTFLoader.js";
import { type Level, parseLevel } from "../shared/level";

/**
 * Whether this build may look for files converted from the player's own copy of Ghost Recon.
 * Those made by `npm run build` and `npm run deploy` never do.
 */
export const AT_HOME = import.meta.env.DEV || import.meta.env.MODE === "home";

const FOLDER = "/local/ghost-recon";

/** The file, or null when it was never converted. */
export async function fetchLocal(name: string, magic: string): Promise<ArrayBuffer | null> {
  if (!AT_HOME) return null;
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

/** Levels converted from the original, if any. They only play on a server that has their files too. */
export async function listLevels(): Promise<LevelEntry[]> {
  if (import.meta.env.MODE !== "home") return [];
  const bytes = await fetchLocal("levels/index.json", "[");
  return bytes ? (JSON.parse(new TextDecoder().decode(bytes)) as LevelEntry[]) : [];
}

/** The level itself, without anything to draw. */
export async function fetchLevel(id: string): Promise<Level> {
  const bytes = await fetchLocal(`levels/${id}.bin`, "GRLV");
  if (!bytes) throw new Error("This level is only in games started at home, after npm run convert");
  return parseLevel(id, bytes);
}

export async function loadLocalPicture(name: string): Promise<ImageBitmap | null> {
  const bytes = await fetchLocal(`${name}.png`, "PNG");
  return bytes && createImageBitmap(new Blob([bytes], { type: "image/png" }), { imageOrientation: "flipY" });
}
