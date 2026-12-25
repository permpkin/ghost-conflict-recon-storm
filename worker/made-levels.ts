import { isMadeId, type Level, parseLevel } from "../shared/level";
import { levelInside, type MadeEntry } from "../shared/level-source";
import { fail, json } from "./http";
import type { Env } from "./index";

/**
 * Levels from the 3D level editor. They can hold shapes and light of the original Ghost Recon, which aren't ours to
 * publish, so a deployed game neither takes nor gives them.
 */

const FOLDER = "levels/";
const keyFor = (id: string) => `${FOLDER}${id}.bin`;
const MAX_BYTES = 96 * 1024 * 1024;

/** Only `npm start` and `npm run dev:server` set this. */
const isAtHome = (env: Env) => env.TEST_ACCOUNTS === "true";
const isThisComputer = (url: URL) => url.hostname === "localhost" || url.hostname === "127.0.0.1";

export async function loadMade(env: Env, id: string): Promise<Level | null> {
  if (!isAtHome(env)) return null;
  const stored = await env.MAPS.get(keyFor(id));
  if (!stored) return null;
  try {
    return readLevel(id, await stored.arrayBuffer());
  } catch (error) {
    console.error("Made level doesn't load", id, error);
    return null;
  }
}

function readLevel(id: string, bytes: ArrayBuffer): Level {
  const { stamp, level } = levelInside(bytes);
  return Object.assign(parseLevel(id, level), { stamp });
}

/** `/api/levels` and `/api/levels/:id`. Writes must already have passed the same-origin check. */
export async function handleLevels(request: Request, env: Env, url: URL, id: string | undefined): Promise<Response> {
  const { method } = request;
  if (!isAtHome(env)) return fail(404, "Not found");
  if (id === undefined) return method === "GET" ? json(await listMade(env)) : fail(405, "Method not allowed");
  if (!isMadeId(id)) return fail(404, "Level not found");
  if (method === "GET") {
    const stored = await env.MAPS.get(keyFor(id));
    if (!stored) return fail(404, "Level not found");
    return new Response(stored.body, { headers: { "Content-Type": "application/octet-stream", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
  }
  if (method !== "PUT" && method !== "DELETE") return fail(405, "Method not allowed");
  // Friends who play along on this network can open levels, not change them.
  if (!isThisComputer(url)) return fail(403, "Levels can only be changed on the computer that runs the game");
  if (method === "DELETE") {
    await env.MAPS.delete(keyFor(id));
    return json({ id });
  }
  if (!(Number(request.headers.get("Content-Length")) <= MAX_BYTES)) return fail(413, "This level is too large");
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength > MAX_BYTES) return fail(413, "This level is too large");
  let name: string;
  try {
    ({ name } = readLevel(id, bytes).info);
  } catch (error) {
    return fail(400, error instanceof Error ? error.message : "Not a level");
  }
  // Metadata only takes plain letters.
  await env.MAPS.put(keyFor(id), bytes, { customMetadata: { name: encodeURIComponent(String(name).slice(0, 60)) } });
  return json({ id });
}

async function listMade(env: Env): Promise<MadeEntry[]> {
  const out: MadeEntry[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.MAPS.list({ prefix: FOLDER, include: ["customMetadata"], cursor });
    for (const o of page.objects) {
      out.push({ id: o.key.slice(FOLDER.length, -4), name: decodeURIComponent(o.customMetadata?.name ?? "Level"), updated: o.uploaded.getTime() });
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return out.filter((e) => isMadeId(e.id)).sort((a, b) => b.updated - a.updated);
}
