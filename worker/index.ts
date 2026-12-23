import { BUILT_IN_IDS, isBuiltIn, isSavedId } from "../shared/maps";
import { cleanName, isRoomCode } from "../shared/protocol";
import { handleMaps } from "./maps";
import type { Match } from "./match";

export { Match } from "./match";

export interface Env {
  MATCH: DurableObjectNamespace<Match>;
  MAPS: R2Bucket;
  DB: D1Database;
  MAP_WRITES: RateLimit;
}

/** Browsers always send Origin with sockets and writes, so this stops other sites from acting for a visitor. */
function fromElsewhere(request: Request, url: URL): boolean {
  const origin = request.headers.get("Origin");
  return origin !== null && (!URL.canParse(origin) || new URL(origin).host !== url.host);
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    const maps = url.pathname.match(/^\/api\/maps(?:\/([^/]+))?$/);
    if (maps) {
      if (request.method !== "GET" && fromElsewhere(request, url)) return new Response("Forbidden", { status: 403 });
      return handleMaps(request, env, maps[1]);
    }

    const room = url.pathname.match(/^\/ws\/([^/]+)$/)?.[1];
    if (!room) return new Response("Not found", { status: 404 });
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected a WebSocket upgrade", { status: 426 });
    }
    if (fromElsewhere(request, url)) return new Response("Forbidden", { status: 403 });
    if (!isRoomCode(room)) return new Response("Bad room code", { status: 400 });
    const map = url.searchParams.get("map") || BUILT_IN_IDS[0];
    if (!isBuiltIn(map) && !isSavedId(map)) return new Response("Bad map", { status: 400 });

    const target = new URL(url.origin);
    target.searchParams.set("room", room);
    target.searchParams.set("mode", url.searchParams.get("mode") === "versus" ? "versus" : "coop");
    target.searchParams.set("name", cleanName(url.searchParams.get("name")));
    target.searchParams.set("map", map);
    return env.MATCH.getByName(room).fetch(new Request(target, request));
  },
} satisfies ExportedHandler<Env>;
