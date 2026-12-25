import { isLevelId, isMadeId, type Level, levelMap, parseLevel } from "../shared/level";
import type { GameMap } from "../shared/map";
import { buildMap } from "../shared/map-build";
import type { MapFile } from "../shared/map-file";
import type { LevelRef } from "../shared/protocol";
import type { Env } from "./index";
import { loadMade } from "./made-levels";
import { loadMap } from "./maps";

export interface OpenedMap {
  map: GameMap;
  /** What players are told to open. */
  sent: MapFile | LevelRef;
}

/** Any map that can be played, or null when there is none by that id. */
export async function openMap(env: Env, id: string): Promise<OpenedMap | null> {
  if (isLevelId(id)) {
    const level = await loadLevel(env, id);
    return level && { map: levelMap(level), sent: { name: level.info.name, level: id, ...(level.stamp > 0 && { stamp: level.stamp }) } };
  }
  const file = await loadMap(env, id);
  return file && { map: buildMap(file), sent: file };
}

/** A level that was converted or made on this computer. Deployed games have none. */
async function loadLevel(env: Env, id: string): Promise<Level | null> {
  if (isMadeId(id)) return loadMade(env, id);
  const response = await env.ASSETS.fetch(`http://assets/local/ghost-recon/levels/${id}.bin`);
  // For files it lacks, the answer is the page itself.
  if (!response.ok || response.headers.get("Content-Type")?.startsWith("text/html")) return null;
  try {
    return parseLevel(id, await response.arrayBuffer());
  } catch (error) {
    console.error("Converted level doesn't load", id, error);
    return null;
  }
}
