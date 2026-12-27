import { difficultyOf } from "../shared/difficulty";
import { isLevelId } from "../shared/level";
import { BUILT_IN_IDS, isBuiltIn, isSavedId, SANDBOX_ID } from "../shared/maps";
import { packOutfits, parseOutfits } from "../shared/loadout";
import { ALONE, cleanName, isRoomCode, matchSize, MODES, type Mode, squadCount, squadRoles, VISITS, type Visit } from "../shared/protocol";
import { conditionsIn } from "../shared/conditions";
import { windChoice } from "../shared/wind";
import { accountOf, handleAuth, handleMe, handleSignOut } from "./accounts";
import { addressOf, fail, fromElsewhere, json } from "./http";
import { handleLevels } from "./made-levels";
import { handleMaps } from "./maps";
import type { Match } from "./match";
import type { SignInSettings } from "./providers";
import { listMatches, listRooms } from "./records";

export { Match } from "./match";

export interface Env extends SignInSettings {
  MATCH: DurableObjectNamespace<Match>;
  MAPS: R2Bucket;
  DB: D1Database;
  ASSETS: Fetcher;
  /** Saves and reports, per address. */
  MAP_WRITES: RateLimit;
  /** Joining matches and signing in, per address. */
  JOINS: RateLimit;
  /** "true" only in local development. See `allowsTestAccounts`. */
  TEST_ACCOUNTS?: string;
}

function sandboxed(asked: URLSearchParams): URLSearchParams {
  const kept = [...asked].filter(([key]) => ["name", "difficulty", "outfits", "wind", "windway", "time", "weather"].includes(key));
  return new URLSearchParams([...kept, ["mode", "coop"], ["size", String(ALONE)]]);
}

async function joinMatch(request: Request, env: Env, url: URL, room: string): Promise<Response> {
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
    return new Response("Expected a WebSocket upgrade", { status: 426 });
  }
  if (!isRoomCode(room)) return new Response("Bad room code", { status: 400 });
  const map = url.searchParams.get("map") || BUILT_IN_IDS[0];
  if (map !== SANDBOX_ID && !isBuiltIn(map) && !isSavedId(map) && !isLevelId(map)) return new Response("Bad map", { status: 400 });

  // The debug map is for one player in one mode, whatever else the link says.
  const asked = map === SANDBOX_ID ? sandboxed(url.searchParams) : url.searchParams;
  const visit = VISITS.find((v) => v === asked.get("visit")) ?? ("private" satisfies Visit);
  const team = asked.get("team");
  const mode = MODES.find((m) => m === asked.get("mode")) ?? ("coop" satisfies Mode);
  const outfits = parseOutfits(asked.get("outfits"));
  const wind = windChoice(asked);
  const { time, weather } = conditionsIn(asked);
  const account = await accountOf(request, env);
  // Built from scratch, so nothing the visitor sends can pose as an account.
  const target = new URL(url.origin);
  target.search = new URLSearchParams({
    room,
    mode,
    size: String(matchSize(mode, asked.get("size"))),
    difficulty: difficultyOf(asked.get("difficulty")),
    name: cleanName(asked.get("name")),
    map,
    ...(wind.speed !== null && { wind: String(wind.speed) }),
    ...(wind.toward !== null && { windway: String(wind.toward) }),
    ...(time && { time }),
    ...(weather && { weather }),
    visit,
    invite: asked.get("invite") ?? "",
    address: addressOf(request),
    ...(asked.has("roles") && { roles: squadRoles(matchSize(mode, asked.get("size")), asked.get("roles")).join() }),
    ...(asked.has("squads") && { squads: String(squadCount(matchSize(mode, asked.get("size")), asked.get("squads"))) }),
    ...(asked.get("squad") === "own" && { squad: "own" }),
    ...(asked.get("commanders") === "off" && { commanders: "off" }),
    ...(asked.get("command") === "1" && { command: "1" }),
    ...(outfits && { outfits: packOutfits(outfits) }),
    ...((team === "0" || team === "1") && { team }),
    ...(account && { account: account.id }),
    ...(account?.banned && { banned: "1" }),
  }).toString();
  return env.MATCH.getByName(room).fetch(new Request(target, request));
}

async function route(request: Request, env: Env, url: URL): Promise<Response> {
  const [, area, first, second, ...rest] = url.pathname.split("/");
  if (rest.length > 0) return new Response("Not found", { status: 404 });
  const joining = area === "ws" || area === "auth";
  if (joining && !(await env.JOINS.limit({ key: addressOf(request) })).success) {
    return new Response("Too many tries. Wait a minute", { status: 429 });
  }
  if (area === "ws" && first && second === undefined) return joinMatch(request, env, url, first);
  if (area === "auth" && first && (second === "start" || second === "callback")) {
    return handleAuth(request, env, url, first, second);
  }
  if (area !== "api") return new Response("Not found", { status: 404 });
  if (first === "maps") return handleMaps(request, env, url, second);
  if (first === "levels") return handleLevels(request, env, url, second);
  if (second !== undefined) return fail(404, "Not found");
  if (first === "sign-out") return handleSignOut(request, env, url);
  if (request.method !== "GET") return fail(405, "Method not allowed");
  switch (first) {
    case "me":
      return handleMe(request, env, url);
    case "rooms":
      return json(await listRooms(env));
    case "matches": {
      const account = await accountOf(request, env);
      return account ? json(await listMatches(env, account.id)) : fail(401, "Sign in to see your matches");
    }
    default:
      return fail(404, "Not found");
  }
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    const socket = request.headers.has("Upgrade");
    if ((request.method !== "GET" || socket) && fromElsewhere(request, url)) {
      return new Response("Forbidden", { status: 403 });
    }
    return route(request, env, url);
  },
} satisfies ExportedHandler<Env>;
