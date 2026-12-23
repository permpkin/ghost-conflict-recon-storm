import { DurableObject } from "cloudflare:workers";
import { buildMap } from "../shared/map-build";
import type { MapFile } from "../shared/map-file";
import {
  MAX_MESSAGE_BYTES,
  type Mode,
  parseClientMessage,
  type ServerMessage,
  SNAPSHOT_EVERY,
} from "../shared/protocol";
import { TICK_RATE } from "../shared/soldier";
import { World } from "../shared/world";
import type { Env } from "./index";
import { loadMap } from "./maps";

const TICK_MS = 1000 / TICK_RATE;
/** Inputs (30/s) plus AI (10/s) with headroom for jitter. */
const MAX_MESSAGES_PER_SECOND = 90;
/** A ticking match is billed while it runs, so drop players who walked away. */
const IDLE_LIMIT_MS = 5 * 60_000;

type Snapshot = Extract<ServerMessage, { t: "snap" }>;
type Personal = Pick<Snapshot, "me" | "car" | "orders" | "marks">;

interface Connection {
  id: number;
  windowStart: number;
  messages: number;
  activeAt: number;
  lastIntent: string;
}

/** One match per room code. State lives in memory; when the last player leaves, the match ends. */
export class Match extends DurableObject<Env> {
  private world: World | null = null;
  /** Sent to every player, so a map edited meanwhile can't differ between them. */
  private map: MapFile | null = null;
  private room = "";
  private connections = new Map<WebSocket, Connection>();
  private nextId = 1;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastTime = 0;
  private owed = 0;
  private sentRound = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // After a restart the old match is gone. Closing leftover sockets makes clients rejoin.
    for (const ws of ctx.getWebSockets()) ws.close(1012, "Match restarted");
  }

  override async fetch(request: Request): Promise<Response> {
    const params = new URL(request.url).searchParams;
    const { 0: client, 1: server } = new WebSocketPair();

    if (!this.world) {
      const file = await loadMap(this.env, params.get("map") ?? "");
      // Someone else may have opened the match during the wait. Then theirs counts.
      if (!this.world && !file) return this.refuse(client, server, 4004, "That map no longer exists");
      if (!this.world && file) this.open(file, params);
    }
    return this.admit(client, server, params.get("name") ?? "Soldier");
  }

  private refuse(client: WebSocket, server: WebSocket, code: number, reason: string): Response {
    server.accept();
    // Close after the upgrade response is out. Closing earlier leaves the client's socket half open.
    setTimeout(() => server.close(code, reason), 50);
    return new Response(null, { status: 101, webSocket: client });
  }

  /** The first player in a room picks its mode and map. */
  private open(file: MapFile, params: URLSearchParams): void {
    this.world = new World((params.get("mode") ?? "coop") as Mode, Math.random, buildMap(file));
    this.map = file;
    this.room = params.get("room") ?? "";
    this.sentRound = this.world.round;
  }

  private admit(client: WebSocket, server: WebSocket, name: string): Response {
    const { world, map } = this;
    if (!world || !map) throw new Error("Match isn't open");
    const id = this.nextId++;
    if (!world.addPlayer(id, name)) return this.refuse(client, server, 4001, "This match is full");
    this.ctx.acceptWebSocket(server);
    const now = Date.now();
    this.connections.set(server, { id, windowStart: now, messages: 0, activeAt: now, lastIntent: "" });
    this.send(server, { t: "welcome", you: id, room: this.room, mode: world.mode, tick: world.tick, map });
    this.send(server, { t: "roster", round: world.round, soldiers: world.roster() });
    this.send(server, { t: "scenery", rows: world.scenery.state() });
    this.broadcast({ t: "players", players: world.playerList() });
    this.start();
    return new Response(null, { status: 101, webSocket: client });
  }

  override webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): void {
    const c = this.connections.get(ws);
    if (!c || !this.world) return;
    const now = Date.now();
    if (now - c.windowStart >= 1000) {
      c.windowStart = now;
      c.messages = 0;
    }
    if (++c.messages > MAX_MESSAGES_PER_SECOND) return this.drop(ws, 1008, "Too many messages");
    if (typeof raw !== "string" || raw.length > MAX_MESSAGE_BYTES) {
      return this.drop(ws, 1008, "Bad message");
    }
    const m = parseClientMessage(raw);
    if (!m) return this.drop(ws, 1008, "Bad message");

    switch (m.t) {
      case "in": {
        const { mx, mz, yaw, pitch, buttons, stance } = m.input;
        const intent = `${mx},${mz},${yaw},${pitch},${buttons},${stance}`;
        if (intent !== c.lastIntent) {
          c.lastIntent = intent;
          c.activeAt = now;
        }
        this.world.queueInput(c.id, m.input, m.view);
        break;
      }
      case "ai":
        this.world.setAiInputs(c.id, m.inputs);
        break;
      case "switch":
        this.world.switchSoldier(c.id, m.id);
        break;
      case "order":
        this.world.setOrder(c.id, m.order, m.to);
        break;
      case "mark":
        this.world.placeMark(c.id, m, m.to);
        break;
    }
  }

  override webSocketClose(ws: WebSocket): void {
    this.leave(ws);
  }

  override webSocketError(ws: WebSocket, error: unknown): void {
    console.error("Match socket error", error);
    this.leave(ws);
  }

  private start(): void {
    if (this.timer !== null) return;
    this.lastTime = Date.now();
    this.owed = 0;
    this.timer = setInterval(() => this.run(), TICK_MS);
  }

  private run(): void {
    const world = this.world;
    if (!world) return;
    const now = Date.now();
    // Catch up after a stall, but never try to replay more than a quarter second.
    this.owed = Math.min(this.owed + (now - this.lastTime) / TICK_MS, 8);
    this.lastTime = now;
    while (this.owed >= 1) {
      this.owed--;
      world.step();
      if (world.round !== this.sentRound) {
        this.sentRound = world.round;
        this.broadcast({ t: "roster", round: world.round, soldiers: world.roster() });
        this.broadcast({ t: "scenery", rows: world.scenery.state() });
      }
      if (world.tick % SNAPSHOT_EVERY === 0) this.sendSnapshot(world);
    }
    for (const [ws, c] of this.connections) {
      if (now - c.activeAt > IDLE_LIMIT_MS) this.drop(ws, 4002, "Disconnected for inactivity");
    }
  }

  private sendSnapshot(world: World): void {
    const shared = JSON.stringify({
      t: "snap",
      tick: world.tick,
      host: world.host,
      phase: world.phase,
      s: world.rows(),
      g: world.grenadeRows(),
      e: world.takeEvents(),
      v: world.fleet.rows(),
    } satisfies Omit<Snapshot, keyof Personal>);
    const head = shared.slice(0, -1);
    // Most of the snapshot is identical for everyone, so encode that part once.
    for (const [ws, c] of this.connections) {
      const personal: Personal = {
        me: world.ownState(c.id),
        car: world.carState(c.id),
        orders: world.orderRows(c.id),
        marks: world.marksFor(c.id),
      };
      this.sendRaw(ws, `${head},${JSON.stringify(personal).slice(1)}`);
    }
  }

  private broadcast(m: ServerMessage): void {
    const text = JSON.stringify(m);
    for (const ws of this.connections.keys()) this.sendRaw(ws, text);
  }

  private send(ws: WebSocket, m: ServerMessage): void {
    this.sendRaw(ws, JSON.stringify(m));
  }

  private sendRaw(ws: WebSocket, text: string): void {
    // A socket can close between ticks; its close event does the cleanup.
    if (ws.readyState === WebSocket.OPEN) ws.send(text);
  }

  private drop(ws: WebSocket, code: number, reason: string): void {
    ws.close(code, reason);
    this.leave(ws);
  }

  private leave(ws: WebSocket): void {
    const c = this.connections.get(ws);
    if (!c || !this.world) return;
    this.connections.delete(ws);
    this.world.removePlayer(c.id);
    if (this.connections.size > 0) {
      this.broadcast({ t: "players", players: this.world.playerList() });
      return;
    }
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.world = null;
    this.map = null;
  }
}
