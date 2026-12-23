import { type MapFile, LIMITS, parseMapFile } from "../shared/map-file";
import { mapProblems } from "../shared/map-build";
import { BUILT_IN, isBuiltIn, isSavedId } from "../shared/maps";
import type { MapInfo, SavedMap } from "../shared/protocol";
import type { Env } from "./index";

const LIST_LIMIT = 100;
const keyFor = (id: string) => `maps/${id}.json`;

/** A built-in or saved map, or null when there is none by that id. */
export async function loadMap(env: Env, id: string): Promise<MapFile | null> {
  if (isBuiltIn(id)) return BUILT_IN[id]();
  if (!isSavedId(id)) return null;
  const stored = await env.MAPS.get(keyFor(id));
  if (!stored) return null;
  // Checked again on the way out, because the rules may be stricter than when it was saved.
  const result = parseMapFile(await stored.json());
  if ("error" in result) {
    console.error("Stored map is no longer valid", id, result.error);
    return null;
  }
  return result.file;
}

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
const fail = (status: number, ...problems: string[]) => json({ problems }, status);

/** `/api/maps` and `/api/maps/:id`. Writes must already have passed the same-origin check. */
export async function handleMaps(request: Request, env: Env, id: string | undefined): Promise<Response> {
  const { method } = request;
  if (method === "GET") return id === undefined ? json(await listMaps(env)) : readMap(env, id);
  if (id === undefined ? method !== "POST" : method !== "PUT" && method !== "DELETE") {
    return fail(405, "Method not allowed");
  }

  const from = request.headers.get("CF-Connecting-IP") ?? "local";
  if (!(await env.MAP_WRITES.limit({ key: from })).success) return fail(429, "Too many saves. Wait a minute and try again");
  if (id === undefined) return saveMap(request, env, null);

  if (!isSavedId(id)) return fail(404, "Map not found");
  const row = await env.DB.prepare("SELECT key_hash FROM maps WHERE id = ?").bind(id).first<{ key_hash: string }>();
  if (!row) return fail(404, "Map not found");
  const key = request.headers.get("X-Map-Key") ?? "";
  if (!sameText(await hash(key), row.key_hash)) return fail(403, "Only the browser that made this map can change it");
  if (method === "PUT") return saveMap(request, env, { id, key });
  await env.DB.prepare("DELETE FROM maps WHERE id = ?").bind(id).run();
  await env.MAPS.delete(keyFor(id));
  return json({ id });
}

async function listMaps(env: Env): Promise<MapInfo[]> {
  const { results } = await env.DB.prepare(
    "SELECT id, name, biome, hour, size, enemies, updated_at AS updated FROM maps ORDER BY updated_at DESC LIMIT ?",
  )
    .bind(LIST_LIMIT)
    .all<MapInfo>();
  return results;
}

async function readMap(env: Env, id: string): Promise<Response> {
  const file = await loadMap(env, id);
  return file ? json(file) : fail(404, "Map not found");
}

async function saveMap(request: Request, env: Env, existing: SavedMap | null): Promise<Response> {
  const text = await readLimited(request, LIMITS.bytes);
  if (text === null) return fail(413, "This map is too large");
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return fail(400, "Not a map");
  }
  const result = parseMapFile(raw);
  if ("error" in result) return fail(400, result.error);
  const { file } = result;
  const problems = mapProblems(file);
  if (problems.length > 0) return fail(422, ...problems);

  const saved = existing ?? { id: crypto.randomUUID(), key: newKey() };
  const enemies = file.zones.reduce((sum, z) => sum + z.count, file.guards.length);
  // The file goes first, so the list never shows a map that can't be loaded.
  await env.MAPS.put(keyFor(saved.id), JSON.stringify(file), { httpMetadata: { contentType: "application/json" } });
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO maps (id, name, biome, hour, size, enemies, key_hash, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)
     ON CONFLICT (id) DO UPDATE SET name = ?2, biome = ?3, hour = ?4, size = ?5, enemies = ?6, updated_at = ?8`,
  )
    .bind(saved.id, file.name, file.biome, file.hour, file.size, enemies, await hash(saved.key), now)
    .run();
  return json(saved, existing ? 200 : 201);
}

/** The body as text, or null as soon as it passes `limit` bytes. */
async function readLimited(request: Request, limit: number): Promise<string | null> {
  if (!request.body) return "";
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for await (const chunk of request.body as ReadableStream<Uint8Array>) {
    size += chunk.byteLength;
    if (size > limit) return null;
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
const newKey = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const hash = async (text: string) =>
  hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))));

/** Compares in constant time. Both sides are hashes of the same length. */
function sameText(a: string, b: string): boolean {
  const [x, y] = [a, b].map((t) => new TextEncoder().encode(t));
  return x.byteLength === y.byteLength && crypto.subtle.timingSafeEqual(x, y);
}
