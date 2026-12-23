import { cleanName, isRoomCode } from "../shared/protocol";
import type { Match } from "./match";

export { Match } from "./match";

export interface Env {
  MATCH: DurableObjectNamespace<Match>;
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    const room = url.pathname.match(/^\/ws\/([^/]+)$/)?.[1];
    if (!room) return new Response("Not found", { status: 404 });
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected a WebSocket upgrade", { status: 426 });
    }
    // Browsers always send Origin, so this stops other sites from opening sockets for a visitor.
    const origin = request.headers.get("Origin");
    if (origin !== null && (!URL.canParse(origin) || new URL(origin).host !== url.host)) {
      return new Response("Forbidden", { status: 403 });
    }
    if (!isRoomCode(room)) return new Response("Bad room code", { status: 400 });

    const target = new URL(url.origin);
    target.searchParams.set("room", room);
    target.searchParams.set("mode", url.searchParams.get("mode") === "versus" ? "versus" : "coop");
    target.searchParams.set("name", cleanName(url.searchParams.get("name")));
    return env.MATCH.getByName(room).fetch(new Request(target, request));
  },
} satisfies ExportedHandler<Env>;
