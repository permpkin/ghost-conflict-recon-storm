import { isLevelId, type Level, parseLevel } from "../shared/level";
import type { Env } from "./index";

/** A level that was converted on this computer. Deployed games have none. */
export async function loadLevel(env: Env, id: string): Promise<Level | null> {
  if (!isLevelId(id)) return null;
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
