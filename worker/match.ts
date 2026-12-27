import { DurableObject } from "cloudflare:workers";
import { difficultyOf } from "../shared/difficulty";
import { parseOutfits } from "../shared/loadout";
import type { MapFile } from "../shared/map-file";
import { SANDBOX_ID } from "../shared/maps";
import { concerns } from "../shared/interest";
import {
  type LevelRef,
  type MatchSummary,
  MAX_MESSAGE_BYTES,
  matchSize,
  type OrderMessage,
  squadCount,
  squadRoles,
  type Mode,
  parseClientMessage,
  type ServerMessage,
  type SnapMessage,
  SNAPSHOT_EVERY,
  type Team,
} from "../shared/protocol";
import { TICK_RATE } from "../shared/soldier";
import { windChoice, windOf } from "../shared/wind";
import { conditionsIn } from "../shared/conditions";
import { World } from "../shared/world";
import { newKey } from "./http";
import type { Env } from "./index";
import { type OpenedMap, openMap } from "./maps";
import { publishRoom, REFRESH_MS, saveMatch, saveReport, unpublishRoom } from "./records";

const TICK_MS = 1000 / TICK_RATE;
/** Inputs (30/s) plus AI (10/s) with headroom for jitter. */
const MAX_MESSAGES_PER_SECOND = 90;
/** A ticking match is billed while it runs, so drop players who walked away. */
const IDLE_LIMIT_MS = 5 * 60_000;
/** Shortest time between changes to the public list. */
const PUBLISH_GAP_MS = 2_000;
/** Shortest time between player lists that differ only in the score. */
const SCORES_GAP_MS = 1_000;

/** When soldiers in a fight get a new outfit. */
const LATER: Record<Mode, string> = { coop: "next mission", waves: "after this wave", versus: "next round" };

/** Snapshot fields that are sent when they changed. */
type Field = Exclude<keyof SnapMessage, "t" | "tick" | "s" | "v" | "e">;

interface Connection {
  id: number;
  account: string | null;
  /** Names this person again if they are removed and come back. */
  person: string;
  windowStart: number;
  messages: number;
  activeAt: number;
  lastIntent: string;
  /** Each snapshot field as this player last got it. */
  told: Map<Field, string>;
}

/** One match per room code. State lives in memory; when the last player leaves, the match ends. */
export class Match extends DurableObject<Env> {
  private world: World | null = null;
  /** Sent to every player, so a map edited meanwhile can't differ between them. */
  private map: MapFile | LevelRef | null = null;
  private room = "";
  private connections = new Map<WebSocket, Connection>();
  private nextId = 1;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastTime = 0;
  private owed = 0;
  private sentRound = 0;
  private sentScore = 0;
  private playersSentAt = 0;
  /** Listed for strangers, who need an account to join. */
  private open = false;
  /** In the link players pass on, so friends can join a public match without an account. */
  private invite = "";
  private accounts = new Map<number, string>();
  private readonly removed = new Set<string>();
  private resultSent = false;
  private listedAt = 0;
  private listingChanged = false;
  /** Runs list changes in order, so a late refresh can't bring back a match that ended. */
  private listing: Promise<void> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // After a restart the old match is gone. Closing leftover sockets makes clients rejoin.
    for (const ws of ctx.getWebSockets()) ws.close(1012, "Match restarted");
  }

  override async fetch(request: Request): Promise<Response> {
    const params = new URL(request.url).searchParams;
    const { 0: client, 1: server } = new WebSocketPair();

    const [visit, account] = [params.get("visit"), params.get("account")];
    const refuse = (code: number, reason: string) => this.refuse(client, server, code, reason);

    if (!this.world) {
      if (visit === "listed") return refuse(4005, "That match has ended");
      if (visit === "public" && !account) return refuse(4003, "Sign in to open a public match");
      if (visit === "public" && params.has("banned")) return refuse(4003, "This account can't join public matches");
      const opened = await openMap(this.env, params.get("map") ?? "", conditionsIn(params));
      // Someone else may have opened the match during the wait. Then theirs counts.
      if (!this.world && !opened) return refuse(4004, "That map no longer exists");
      if (!this.world && opened) this.begin(opened, params);
    }
    if (this.open) {
      if (params.has("banned")) return refuse(4003, "This account can't join public matches");
      if (!account && params.get("invite") !== this.invite) {
        return refuse(4003, "Sign in to join this public match, or ask a player for their invite link");
      }
    }
    if (this.removed.has(personIn(params))) return refuse(4006, "The other players removed you from this match");
    return this.admit(client, server, params);
  }

  private refuse(client: WebSocket, server: WebSocket, code: number, reason: string): Response {
    server.accept();
    // Close after the upgrade response is out. Closing earlier leaves the client's socket half open.
    setTimeout(() => server.close(code, reason), 50);
    return new Response(null, { status: 101, webSocket: client });
  }

  /** The first player in a room picks its mode, map, wind, difficulty, roles and squads, and whether strangers can join. */
  private begin({ map, sent }: OpenedMap, params: URLSearchParams): void {
    const wind = windOf(map.wind, windChoice(params));
    this.open = params.get("visit") === "public";
    const mode = (params.get("mode") ?? "coop") as Mode;
    const size = matchSize(mode, params.get("size"));
    const roles = squadRoles(size, params.get("roles"));
    this.world = new World(mode, Math.random, { ...map, wind }, this.open, size, difficultyOf(params.get("difficulty")), params.get("commanders") !== "off", roles, squadCount(size, params.get("squads")), params.get("map") === SANDBOX_ID);
    this.invite = newKey(12);
    this.accounts.clear();
    this.removed.clear();
    this.resultSent = false;
    this.listedAt = 0;
    this.map = { ...sent, wind };
    this.room = params.get("room") ?? "";
    this.sentRound = this.world.round;
  }

  private admit(client: WebSocket, server: WebSocket, params: URLSearchParams): Response {
    const { world, map } = this;
    if (!world || !map) throw new Error("Match isn't open");
    const id = this.nextId++;
    const account = params.get("account");
    const person = personIn(params);
    // One seat per account, so nobody fills a public match with their own windows.
    const leaveOthers = () => {
      if (!this.open || !account) return;
      for (const [ws, c] of this.connections) {
        if (c.account === account && c.id !== id) this.drop(ws, 4007, "You joined from another window");
      }
    };
    // Only when it is needed first, because the match ends when nobody is left.
    if (world.players.size >= world.size) leaveOthers();
    const team = params.has("team") ? (Number(params.get("team")) as Team) : null;
    const outfits = parseOutfits(params.get("outfits")) ?? undefined;
    if (!world.addPlayer(id, params.get("name") ?? "Soldier", team, params.get("squad") === "own", outfits)) return this.refuse(client, server, 4001, "This match is full");
    this.ctx.acceptWebSocket(server);
    const now = Date.now();
    this.connections.set(server, { id, account, person, windowStart: now, messages: 0, activeAt: now, lastIntent: "", told: new Map() });
    if (account) this.accounts.set(id, account);
    this.send(server, {
      t: "welcome",
      you: id,
      room: this.room,
      mode: world.mode,
      size: world.size,
      roles: world.roles,
      difficulty: world.difficulty,
      commanders: world.commanders,
      sandbox: world.sandbox,
      open: this.open,
      invite: this.invite,
      tick: world.tick,
      map,
    });
    this.send(server, { t: "roster", round: world.round, soldiers: world.roster() });
    this.send(server, { t: "scenery", rows: world.scenery.state(), ground: world.scenery.groundState() });
    leaveOthers();
    if (params.get("command") === "1" && !world.command(id, true)) this.send(server, { t: "notice", text: noCommand(world) });
    this.sendPlayers(world);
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
    // Commanders send no inputs, so their orders count. What comes by itself all the time says nothing.
    if (m.t !== "in" && m.t !== "ai" && m.t !== "look") c.activeAt = now;

    switch (m.t) {
      case "in": {
        const { mx, mz, yaw, pitch, buttons, stance } = m.inputs.at(-1)!;
        const intent = `${mx},${mz},${yaw},${pitch},${buttons},${stance}`;
        if (intent !== c.lastIntent) {
          c.lastIntent = intent;
          c.activeAt = now;
        }
        this.world.queueInputs(c.id, m.inputs, m.view);
        break;
      }
      case "ai":
        this.world.setAiInputs(c.id, m.inputs);
        break;
      case "switch":
        this.world.switchSoldier(c.id, m.id);
        break;
      case "orders":
        for (const order of m.list) obey(this.world, c.id, order);
        break;
      case "order":
      case "mark":
      case "path":
      case "face":
      case "target":
      case "go":
        obey(this.world, c.id, m);
        break;
      case "team":
        if (!this.world.chooseTeam(c.id, m.team)) {
          this.send(ws, { t: "notice", text: "That side has no room for you right now" });
        }
        break;
      case "squad":
        if (!this.world.chooseSquad(c.id, m.squad)) this.send(ws, { t: "notice", text: "No squad has room for that right now" });
        break;
      case "command":
        if (!this.world.command(c.id, m.on)) this.send(ws, { t: "notice", text: noCommand(this.world) });
        break;
      case "look": {
        const look = `${m.x},${m.z}`;
        if (look !== c.lastIntent) {
          c.lastIntent = look;
          c.activeAt = now;
        }
        this.world.setLook(c.id, m);
        break;
      }
      case "outfits":
        if (!this.world.chooseOutfits(c.id, m.outfits)) this.send(ws, { t: "notice", text: `Soldiers who are already fighting change ${LATER[this.world.mode]}` });
        break;
      case "spawn": {
        const problem = this.world.spawn(c.id, m.what, m);
        if (problem) this.send(ws, { t: "notice", text: problem });
        break;
      }
      case "unspawn":
        this.world.unspawn(m.kind, m.id);
        break;
      case "clear":
        this.world.clearSandbox();
        break;
      case "remove":
        if (this.world.voteRemove(c.id, m.id)) this.remove(m.id);
        break;
      case "report":
        this.report(ws, c, m.id);
        break;
    }
  }

  private remove(id: number): void {
    for (const [ws, c] of this.connections) {
      if (c.id !== id) continue;
      this.removed.add(c.person);
      this.drop(ws, 4006, "The other players removed you from this match");
      return;
    }
  }

  private report(ws: WebSocket, by: Connection, id: number): void {
    const target = this.accounts.get(id);
    const name = this.world?.playerList().find((p) => p.id === id)?.name;
    if (!by.account || !target || !name || target === by.account) {
      this.send(ws, { t: "notice", text: "Only players with accounts can report and be reported. You can vote to remove anyone" });
      return;
    }
    const saved = saveReport(this.env, { kind: "player", target, reporter: by.account, name, room: this.room });
    this.ctx.waitUntil(
      saved.then(
        () => this.send(ws, { t: "notice", text: `Reported ${name}` }),
        (error: unknown) => {
          console.error("Report wasn't saved", error);
          this.send(ws, { t: "notice", text: "The report couldn't be saved. Try again" });
        },
      ),
    );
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
      const props = world.takePropChanges();
      if (props.length > 0) this.broadcast({ t: "props", changes: props });
      if (world.round !== this.sentRound) {
        this.sentRound = world.round;
        for (const c of this.connections.values()) c.told.clear();
        this.broadcast({ t: "roster", round: world.round, soldiers: world.roster() });
        this.broadcast({ t: "scenery", rows: world.scenery.state(), ground: world.scenery.groundState() });
        this.listingChanged = true;
      }
      const recruits = world.takeRecruits();
      if (recruits.length > 0) this.broadcast({ t: "recruits", soldiers: recruits });
      // The public list shows which wave a match is in.
      if (world.score[0] !== this.sentScore) {
        this.sentScore = world.score[0];
        this.listingChanged = true;
      }
      if (world.over !== this.resultSent) {
        this.resultSent = world.over;
        this.finish(world);
      }
      if (world.playersChanged || (world.scoresChanged && now - this.playersSentAt >= SCORES_GAP_MS)) this.sendPlayers(world);
      if (world.tick % SNAPSHOT_EVERY === 0) this.sendSnapshot(world);
    }
    for (const [ws, c] of this.connections) {
      if (now - c.activeAt > IDLE_LIMIT_MS) this.drop(ws, 4002, "Disconnected for inactivity");
    }
    this.publish(now);
  }

  private sendPlayers(world: World): void {
    if (world.playersChanged) this.listingChanged = true;
    world.playersChanged = world.scoresChanged = false;
    this.playersSentAt = Date.now();
    this.broadcast({ t: "players", players: world.playerList() });
  }

  /** Tell everyone how the match went and add it to the history of players with accounts. */
  private finish(world: World): void {
    const result = world.result();
    if (!result || !this.map) return;
    const ids = [...result.tallies.keys()];
    const match = {
      id: crypto.randomUUID(),
      mode: world.mode,
      map: this.map.name,
      difficulty: world.difficulty,
      open: this.open,
      ended: Date.now(),
      seconds: result.seconds,
      winner: result.winner,
      score: result.score,
      players: [...result.tallies.values()].map((t) => ({ ...t })),
    } satisfies Omit<MatchSummary, "you">;
    for (const [ws, c] of this.connections) {
      const you = ids.indexOf(c.id);
      this.send(ws, { t: "result", match: { ...match, you: you < 0 ? null : you } });
    }
    const accounts = ids.map((id) => this.accounts.get(id) ?? null);
    this.ctx.waitUntil(
      saveMatch(this.env, this.room, match, accounts).catch((error: unknown) => console.error("Match wasn't saved", error)),
    );
  }

  /** Keep a public match's entry in the list fresh. */
  private publish(now: number): void {
    const { world, map } = this;
    if (!world || !map || !this.open) return;
    const wait = this.listingChanged ? PUBLISH_GAP_MS : REFRESH_MS;
    if (now - this.listedAt < wait) return;
    this.listedAt = now;
    this.listingChanged = false;
    const { mode, round, score, players, size, difficulty } = world;
    const entry = { room: this.room, mode, map: map.name, difficulty, players: players.size, max: size, round };
    this.changeListing(() => publishRoom(this.env, { ...entry, score: [...score] }));
  }

  private changeListing(change: () => Promise<void>): void {
    this.listing = this.listing.then(change).catch((error: unknown) => console.error("Public list wasn't updated", error));
    this.ctx.waitUntil(this.listing);
  }

  /** Everyone gets nearby rows often and distant ones seldom, and any other field only when it changed. */
  private sendSnapshot(world: World): void {
    const write = (fields: { [K in Field]?: SnapMessage[K] }) =>
      Object.entries(fields).map(([key, value]) => [key as Field, JSON.stringify(value)] as const);
    const shared = write({
      hosts: world.hosts,
      phase: world.phase,
      score: world.score,
      over: world.over,
      left: world.secondsLeft(),
      wave: world.waveRow(),
      g: world.grenadeRows(),
      a: world.awareness.rows(),
      j: world.jobRows(),
      w: world.postureRows(),
      alarm: world.alarmRow(),
      c: world.cargoRows(),
    });
    const events = world.takeEvents().map((event) => ({ event, text: JSON.stringify(event) }));
    const arms = new Map<Team | null, string>();
    for (const [ws, c] of this.connections) {
      const view = world.viewOf(c.id);
      if (!arms.has(view)) arms.set(view, JSON.stringify(world.arms(view)));
      const me = world.ownState(c.id);
      const eye = world.viewpoint(c.id);
      const { s, v } = world.rowsDue(c.id, eye);
      let text = `{"t":"snap","tick":${world.tick},"s":${s},"v":${v}`;
      const heard = events.filter(({ event }) => concerns(event, eye, me?.id ?? null));
      if (heard.length > 0) text += `,"e":[${heard.map((e) => e.text).join()}]`;
      const personal = write({
        me,
        car: world.carState(c.id),
        orders: world.orderRows(c.id),
        marks: world.marksFor(c.id),
        targets: world.targetRows(c.id),
        heard: world.heardBy(c.id),
      });
      for (const [key, value] of [...shared, ["k", arms.get(view)!] as const, ...personal]) {
        if (c.told.get(key) === value) continue;
        c.told.set(key, value);
        text += `,"${key}":${value}`;
      }
      this.sendRaw(ws, `${text}}`);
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
      this.sendPlayers(this.world);
      return;
    }
    if (this.open) {
      const room = this.room;
      this.changeListing(() => unpublishRoom(this.env, room));
    }
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.world = null;
    this.map = null;
  }
}

function obey(world: World, by: number, m: OrderMessage): void {
  switch (m.t) {
    case "order":
      return world.setOrder(by, m.order, m.to);
    case "mark":
      return world.placeMark(by, m, m.to, m.yaw, m.station, m.fast);
    case "path":
      return world.setPath(by, m.to, m.stops, m.fast);
    case "face":
      return world.setFacing(by, m, m.to);
    case "target":
      return world.markTarget(by, m.on, m.as, m.among);
    case "go":
      return world.giveGoCode(by);
  }
}

const noCommand = (world: World) =>
  world.commanders ? "Your squad has a commander already, or nobody left to command" : "Commanders are turned off in this match";

/** Accounts are recognised anywhere. Guests only by address, which their household may share. */
const personIn = (params: URLSearchParams) => params.get("account") ?? `guest ${params.get("address")}`;
