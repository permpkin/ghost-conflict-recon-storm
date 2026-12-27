import { type Conditions, under, windIn } from "../shared/conditions";
import { isLevelId, levelMap } from "../shared/level";
import { levelProblems } from "../shared/level-edit";
import type { GameMap } from "../shared/map";
import { buildMap, mapProblems } from "../shared/map-build";
import { countEnemies, isLevelEdit, type LevelEdit, LIMITS, type MapFile, parseSaved, type SavedFile } from "../shared/map-file";
import { BUILT_IN, isBuiltIn, isSavedId, SANDBOX_ID, sandboxMap } from "../shared/maps";
import type { LevelRef, MapInfo, SavedMap } from "../shared/protocol";
import { type Account, accountOf } from "./accounts";
import { addressOf, fail, hash, json, newKey, sameText } from "./http";
import type { Env } from "./index";
import { loadLevel } from "./levels";
import { saveReport } from "./records";

const LIST_LIMIT = 100;
/** A map leaves the public list once this many accounts report it. Its link keeps working. */
const REPORTS_TO_HIDE = 3;
const keyFor = (id: string) => `maps/${id}.json`;

/** A built-in or saved map, or null when there is none by that id. */
async function loadMap(env: Env, id: string): Promise<SavedFile | null> {
  if (id === SANDBOX_ID) return sandboxMap();
  if (isBuiltIn(id)) return BUILT_IN[id]();
  if (!isSavedId(id)) return null;
  const stored = await env.MAPS.get(keyFor(id));
  if (!stored) return null;
  // Checked again on the way out, because the rules may be stricter than when it was saved.
  const result = parseSaved(await stored.json());
  if ("error" in result) {
    console.error("Stored map is no longer valid", id, result.error);
    return null;
  }
  return result.file;
}

export interface OpenedMap {
  map: GameMap;
  /** What players are told to open. */
  sent: MapFile | LevelRef;
}

/** Any map that can be played, at the time and in the weather asked for, or null when there is none by that id. */
export async function openMap(env: Env, id: string, conditions: Conditions): Promise<OpenedMap | null> {
  if (isLevelId(id)) return openLevel(env, id, conditions);
  const file = await loadMap(env, id);
  if (file && isLevelEdit(file)) return openLevel(env, file.level, conditions, file);
  if (!file) return null;
  const sent = under(file, conditions);
  return { map: windIn(buildMap(sent)), sent };
}

async function openLevel(env: Env, id: string, conditions: Conditions, edit?: LevelEdit): Promise<OpenedMap | null> {
  const level = await loadLevel(env, id);
  if (!level) return null;
  const sent = under<LevelRef>({ name: edit?.name ?? level.info.name, level: id, edit, ...(level.stamp > 0 && { stamp: level.stamp }) }, conditions);
  return { map: windIn(levelMap(level, edit, sent)), sent };
}

/**
 * `/api/maps` and `/api/maps/:id`. Writes must already have passed the same-origin check.
 *
 * A map saved while signed in belongs to that account and is listed for everyone. A map saved by a guest is
 * unlisted, and belongs to the browser that holds its key until someone signs in there and saves it again.
 */
export async function handleMaps(request: Request, env: Env, url: URL, id: string | undefined): Promise<Response> {
  const { method } = request;
  if (method === "GET") {
    if (id !== undefined) return readMap(env, id);
    const known = (url.searchParams.get("ids") ?? "").split(",").filter(isSavedId).slice(0, LIST_LIMIT);
    return json(await listMaps(env, await accountOf(request, env), known));
  }
  if (id === undefined ? method !== "POST" : !["PUT", "DELETE", "POST"].includes(method)) {
    return fail(405, "Method not allowed");
  }

  if (!(await env.MAP_WRITES.limit({ key: addressOf(request) })).success) {
    return fail(429, "Too many saves. Wait a minute and try again");
  }
  const account = await accountOf(request, env);
  if (account?.banned) return fail(403, "This account can't change maps");
  if (id === undefined) return saveMap(request, env, account, null);

  if (!isSavedId(id)) return fail(404, "Map not found");
  const row = await env.DB.prepare("SELECT name, owner, key_hash FROM maps WHERE id = ?")
    .bind(id)
    .first<{ name: string; owner: string | null; key_hash: string }>();
  if (!row) return fail(404, "Map not found");
  if (method === "POST") {
    if (!account) return fail(401, "Sign in to report a map");
    await saveReport(env, { kind: "map", target: id, reporter: account.id, name: row.name, room: null });
    return json({ id });
  }
  const key = request.headers.get("X-Map-Key") ?? "";
  if (row.owner !== null) {
    if (!account) return fail(401, "Sign in to change this map");
    if (account.id !== row.owner) return fail(403, "This map belongs to someone else");
  } else if (!sameText(await hash(key), row.key_hash)) {
    return fail(403, "Only the browser that made this map can change it");
  }
  if (method === "PUT") return saveMap(request, env, account, { id, key });
  await env.DB.prepare("DELETE FROM maps WHERE id = ?").bind(id).run();
  await env.MAPS.delete(keyFor(id));
  return json({ id });
}

/** The reader's own maps, any others they already know the id of, and the public ones. */
async function listMaps(env: Env, account: Account | null, known: string[]): Promise<MapInfo[]> {
  const { results } = await env.DB.prepare(
    `SELECT id, name, biome, hour, size, enemies, level, updated_at AS updated, owner IS NOT NULL AS owned,
            owner IS NOT NULL AND owner = ?1 AS mine
     FROM maps
     WHERE owner = ?1 OR id IN (SELECT value FROM json_each(?2)) OR (
       owner IS NOT NULL AND
       (SELECT COUNT(*) FROM reports WHERE kind = 'map' AND target = maps.id) < ?3
     )
     ORDER BY mine DESC, updated_at DESC LIMIT ?4`,
  )
    .bind(account?.id ?? null, JSON.stringify(known), REPORTS_TO_HIDE, LIST_LIMIT + known.length)
    .all<Omit<MapInfo, "mine" | "owned"> & { mine: number; owned: number }>();
  return results.map((m) => ({ ...m, mine: m.mine === 1, owned: m.owned === 1 }));
}

async function readMap(env: Env, id: string): Promise<Response> {
  const file = await loadMap(env, id);
  return file ? json(file) : fail(404, "Map not found");
}

async function saveMap(
  request: Request,
  env: Env,
  account: Account | null,
  existing: Omit<SavedMap, "listed"> | null,
): Promise<Response> {
  const text = await readLimited(request, LIMITS.bytes);
  if (text === null) return fail(413, "This map is too large");
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return fail(400, "Not a map");
  }
  const result = parseSaved(raw);
  if ("error" in result) return fail(400, result.error);
  const { file } = result;
  const found = await inspect(env, file);
  if (!found) return fail(422, "This level isn't on this server");
  if (found.problems.length > 0) return fail(422, ...found.problems);

  const saved = existing ?? { id: crypto.randomUUID(), key: newKey() };
  // Changing a map that has an owner takes that owner's account, so an account here always ends up owning it.
  const listed = account !== null;
  // The file goes first, so the list never shows a map that can't be loaded.
  await env.MAPS.put(keyFor(saved.id), JSON.stringify(file), { httpMetadata: { contentType: "application/json" } });
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO maps (id, name, biome, hour, size, enemies, key_hash, created_at, updated_at, owner, level)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8, ?9, ?10)
     ON CONFLICT (id) DO UPDATE SET name = ?2, biome = ?3, hour = ?4, size = ?5, enemies = ?6, level = ?10, updated_at = ?8,
       owner = COALESCE(owner, ?9)`,
  )
    .bind(
      saved.id, file.name, found.map.biome, found.map.hour, found.map.size, countEnemies(file), await hash(saved.key), now, account?.id ?? null,
      isLevelEdit(file) ? file.level : null,
    )
    .run();
  return json({ ...saved, listed } satisfies SavedMap, existing ? 200 : 201);
}

/** What the map list says about a file, and what keeps it from being played. Null when it needs a level that isn't here. */
async function inspect(env: Env, file: SavedFile): Promise<{ map: Pick<GameMap, "biome" | "hour" | "size">; problems: string[] } | null> {
  if (!isLevelEdit(file)) return { map: file, problems: mapProblems(file) };
  const level = await loadLevel(env, file.level);
  return level && { map: levelMap(level, file), problems: levelProblems(level, file) };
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
