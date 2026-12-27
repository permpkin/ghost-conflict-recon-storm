import { AI_INTERVAL, AiDirector } from "../shared/ai";
import { type Outfits, packOutfits, type Role, SQUAD_ROLES } from "../shared/loadout";
import type { Conditions } from "../shared/conditions";
import type { MapFile } from "../shared/map-file";
import { angleDelta, type Vec3 } from "../shared/math";
import type { Waypoint } from "../shared/nav";
import { keepsWheel } from "../shared/orders";
import {
  MAX_ORDERS,
  type OrderMessage,
  type AlertRow,
  type GameEvent,
  type HeardRow,
  inputsPerMessage,
  type LevelRef,
  type Mark,
  type MatchSize,
  type MatchSummary,
  type Mode,
  type Order,
  type OrderRow,
  ORDERS,
  packAi,
  packInput,
  type Phase,
  round,
  type ServerMessage,
  type Station,
  type TargetKind,
  type Team,
  type Visit,
} from "../shared/protocol";
import type { PropChange, Removable, Spawnable } from "../shared/sandbox";
import type { Scenery } from "../shared/scenery";
import type { Difficulty } from "../shared/difficulty";
import { type Input, TICK_RATE } from "../shared/soldier";
import { DELAY_TICKS, type FeedHandlers, MatchFeed } from "./feed";
import { Recorder, type Recording } from "./replay/recorder";

export interface JoinOptions {
  room: string;
  mode: Mode;
  size: MatchSize | null;
  /** Who is in each squad, for whoever opens the match. */
  roles: readonly Role[];
  /** Squads in single player, all of them ours. */
  squads: number;
  difficulty: Difficulty;
  name: string;
  map: string;
  conditions: Conditions;
  /** Null leaves it to the map. */
  wind: { speed: number | null; toward: number | null };
  visit: Visit;
  team: Team | null;
  /** Lead a squad of our own instead of joining the others. */
  ownSquad: boolean;
  /** What our squad carries and wears. */
  outfits: Outfits;
  /** Let players command a squad from above, for whoever opens the match. */
  commanders: boolean;
  /** Start as the commander of our squad. */
  command: boolean;
  invite: string;
}

export interface NetHandlers extends FeedHandlers {
  /** Build the world for this match. Null when the player left meanwhile. */
  map(given: MapFile | LevelRef): Promise<Scenery | null>;
  welcome(): void;
  result(match: MatchSummary): void;
  notice(text: string): void;
  /** Something was put on the debug map or taken off it. */
  props(changes: readonly PropChange[]): void;
  closed(reason: string): void;
  /** A mission that is worth another look is over. */
  recorded(recording: Recording): void;
}

export class Connection extends MatchFeed {
  room = "";
  size: MatchSize = 4;
  roles: readonly Role[] = SQUAD_ROLES;
  difficulty: Difficulty = "normal";
  /** Players may command a squad from above. */
  commanders = true;
  /** The debug map, where we command from above and put everything on the map ourselves. */
  sandbox = false;
  /** Strangers can find this match in the public list. */
  open = false;
  /** Lets friends without an account join a public match. */
  invite = "";
  readonly recorder: Recorder;
  private readonly socket: WebSocket;
  private unsent: Input[] = [];
  private unsentOrders: OrderMessage[] = [];
  private lastButtons = 0;
  private clock: number | null = null;
  private ai: AiDirector | null = null;
  private readonly aiTimer: ReturnType<typeof setInterval>;
  /** What arrived while the map was still being opened. */
  private waiting: ServerMessage[] | null = null;

  constructor(
    options: JoinOptions,
    private readonly on: NetHandlers,
  ) {
    super(on);
    this.recorder = new Recorder(this, (recording) => on.recorded(recording));
    const url = new URL(`/ws/${options.room}`, location.href);
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("mode", options.mode);
    url.searchParams.set("difficulty", options.difficulty);
    url.searchParams.set("name", options.name);
    url.searchParams.set("map", options.map);
    for (const [key, chosen] of Object.entries(options.conditions)) if (chosen) url.searchParams.set(key, chosen);
    if (options.wind.speed !== null) url.searchParams.set("wind", String(options.wind.speed));
    if (options.wind.toward !== null) url.searchParams.set("windway", String(options.wind.toward));
    url.searchParams.set("visit", options.visit);
    url.searchParams.set("invite", options.invite);
    if (options.size !== null) url.searchParams.set("size", String(options.size));
    url.searchParams.set("roles", options.roles.join());
    if (options.squads > 1) url.searchParams.set("squads", String(options.squads));
    url.searchParams.set("outfits", packOutfits(options.outfits));
    if (options.ownSquad) url.searchParams.set("squad", "own");
    if (!options.commanders) url.searchParams.set("commanders", "off");
    if (options.command) url.searchParams.set("command", "1");
    if (options.team !== null) url.searchParams.set("team", String(options.team));
    this.socket = new WebSocket(url);
    this.socket.addEventListener("message", (e) => this.receive(JSON.parse(String(e.data)) as ServerMessage));
    this.socket.addEventListener("close", (e) => {
      clearInterval(this.aiTimer);
      this.recorder.leave();
      on.closed(e.reason || (this.you ? "Connection lost" : "Couldn't connect to the match"));
    });
    this.aiTimer = setInterval(() => this.runAi(), AI_INTERVAL * 1000);
  }

  /** Sides whose AI this browser runs. */
  private get hosting(): Team[] {
    return ([0, 1] as const).filter((team) => this.latest?.hosts[team] === this.you);
  }

  /** The squads we command from above, or null while we fight ourselves. */
  get commanded(): readonly number[] | null {
    const me = this.players.find((p) => p.id === this.you);
    return me?.commands ? me.leads : null;
  }

  get heard(): HeardRow[] {
    return this.latest?.heard ?? [];
  }

  get alerts(): AlertRow[] {
    return this.latest?.a ?? [];
  }

  get phase(): Phase {
    return this.latest?.phase ?? "playing";
  }

  orderRow(soldier: number): OrderRow | undefined {
    return this.latest?.orders.find((o) => o[0] === soldier);
  }

  orderOf(soldier: number): Order {
    const row = this.orderRow(soldier);
    return row ? ORDERS[row[1]] : "follow";
  }

  /** Whether an AI driver was told to drive. */
  keepsWheel(soldier: number): boolean {
    const row = this.orderRow(soldier);
    return row !== undefined && keepsWheel({ kind: ORDERS[row[1]], seat: row[7] });
  }

  get marks(): Mark[] {
    return this.latest?.marks ?? [];
  }

  private async openMap(given: MapFile | LevelRef): Promise<void> {
    const messages: ServerMessage[] = (this.waiting = []);
    this.scenery = await this.on.map(given);
    if (!this.scenery) return;
    // Replays know nothing of what is put on the map later.
    if (!this.sandbox) this.recorder.begin(given);
    this.ai = new AiDirector(this.scenery.map, Math.random, this.difficulty);
    this.scenery.listen((area) => this.ai?.mapChanged(area));
    this.waiting = null;
    for (const m of messages) this.receive(m);
  }

  private receive(m: ServerMessage): void {
    if (this.waiting) {
      // Each snapshot builds on the ones before it, but only lasting damage still matters from what happened meanwhile.
      const last = this.waiting.at(-1);
      if (last?.t === "snap" && last.e) last.e = last.e.filter((e) => e.k === "break" || e.k === "dig");
      this.waiting.push(m);
      return;
    }
    // Before anything else sees it, because recordings start again from the state so far.
    this.recorder.take(m);
    switch (m.t) {
      case "welcome":
        this.you = m.you;
        this.room = m.room;
        this.mode = m.mode;
        this.size = m.size;
        this.roles = m.roles;
        this.difficulty = m.difficulty;
        this.commanders = m.commanders;
        this.sandbox = m.sandbox;
        this.open = m.open;
        this.invite = m.invite;
        this.on.welcome();
        this.openMap(m.map).catch((error: unknown) => {
          console.error("The map couldn't be opened", error);
          this.on.closed(error instanceof Error ? error.message : "The map couldn't be opened");
          this.close();
        });
        break;
      case "result":
        this.on.result(m.match);
        break;
      case "notice":
        this.on.notice(m.text);
        break;
      case "props":
        this.on.props(m.changes);
        break;
      case "roster":
        this.take(m);
        this.ai?.reset();
        break;
      case "snap": {
        const measured = m.tick - (performance.now() / 1000) * TICK_RATE;
        if (this.clock === null || Math.abs(measured - this.clock) > 8) this.clock = measured;
        else this.clock += (measured - this.clock) * 0.08;
        this.take(m);
        break;
      }
      default:
        this.take(m);
    }
  }

  protected override happened(events: GameEvent[]): void {
    if (this.hosting.length > 0) this.ai?.hear(events);
    super.happened(events);
  }

  /** The way an AI soldier is about to go, or null when somebody else's browser decides that. */
  wayOf(id: number): readonly Waypoint[] | null {
    return this.ai && this.hosting.includes(this.roster[id]?.team) ? this.ai.wayOf(id) : null;
  }

  private runAi(): void {
    if (!this.ai || !this.latest || this.hosting.length === 0 || this.phase !== "playing") return;
    // A hidden tab's timers slow down. Going quiet lets the server hand the AI to someone else.
    if (document.hidden && this.players.length > 1) return;
    const { s, orders, v, g, a, j, k, w, targets } = this.latest;
    const inputs = this.ai.think(AI_INTERVAL, this.roster, s, orders, v, g, this.hosting, a, k.guns, this.players, this.smoke.puffs(this.scenery!.map, this.latest.tick / TICK_RATE), j, w, targets);
    this.send({ t: "ai", i: inputs.map(packAi) });
  }

  /** Sent with shots so the server can rewind targets. */
  override get viewTick(): number {
    const now = (performance.now() / 1000) * TICK_RATE + (this.clock ?? 0) - DELAY_TICKS;
    return Math.max(0, Math.min(now, (this.latest?.tick ?? 0) + 2));
  }

  /** Large matches wait for a few inputs and send them together, unless a button changed. */
  sendInput(input: Input): void {
    const changed = input.buttons !== this.lastButtons;
    this.lastButtons = input.buttons;
    this.unsent.push(input);
    if (!changed && this.unsent.length < inputsPerMessage(this.size)) return;
    this.send({ t: "in", i: this.unsent.map(packInput), v: Math.round(this.viewTick * 10) / 10 });
    this.unsent = [];
  }

  switchTo(id: number): void {
    this.send({ t: "switch", id });
  }

  setOrder(order: "follow" | "hold", to: number | null): void {
    this.order({ t: "order", order, to });
  }

  setFacing(at: { x: number; z: number }, to: number | null): void {
    this.order({ t: "face", x: round(at.x, 2), z: round(at.z, 2), to });
  }

  /** Send an AI teammate from place to place. */
  setPath(to: number, stops: readonly Vec3[], fast: boolean): void {
    this.order({ t: "path", to, stops: stops.map((p) => ({ x: round(p.x, 2), y: round(p.y, 2), z: round(p.z, 2) })), fast });
  }

  placeMark(at: { x: number; y: number; z: number }, to: number | null, yaw: number | null, station: Station | null, fast: boolean): void {
    this.order({ t: "mark", x: round(at.x, 2), y: round(at.y, 2), z: round(at.z, 2), to, yaw: yaw && round(yaw, 2), station, fast });
  }

  /** Mark an enemy, or unmark them with null. Teammates in `among`, or anyone with null, can be told to kill them. */
  markTarget(on: number, as: TargetKind | null, among: number[] | null): void {
    this.order({ t: "target", on, as, among });
  }

  giveGoCode(): void {
    this.order({ t: "go" });
  }

  chooseTeam(team: Team): void {
    this.send({ t: "team", team });
  }

  chooseSquad(squad: number | null): void {
    this.send({ t: "squad", squad });
  }

  /** Command our squad from above, or go back to being one of its soldiers. */
  command(on: boolean): void {
    this.send({ t: "command", on });
  }

  /** What we look at as a commander. */
  lookAt(at: { x: number; z: number }): void {
    this.send({ t: "look", x: round(at.x, 1), z: round(at.z, 1) });
  }

  /** Put something on the debug map. */
  spawn(what: Spawnable, at: { x: number; z: number }, yaw: number): void {
    this.send({ t: "spawn", what, x: round(at.x, 2), z: round(at.z, 2), yaw: round(angleDelta(0, yaw), 3) });
  }

  unspawn(kind: Removable, id: number): void {
    this.send({ t: "unspawn", kind, id });
  }

  clearMap(): void {
    this.send({ t: "clear" });
  }

  chooseOutfits(outfits: Outfits): void {
    this.send({ t: "outfits", outfits: packOutfits(outfits) });
  }

  voteRemove(id: number): void {
    this.send({ t: "remove", id });
  }

  report(id: number): void {
    this.send({ t: "report", id });
  }

  close(): void {
    this.recorder.leave();
    this.socket.close(1000);
  }

  /** Orders given at the same moment go together, because the server limits how many messages it takes. */
  private order(m: OrderMessage): void {
    if (this.unsentOrders.length === 0) queueMicrotask(() => this.sendOrders());
    this.unsentOrders.push(m);
  }

  private sendOrders(): void {
    const orders = this.unsentOrders;
    this.unsentOrders = [];
    for (let i = 0; i < orders.length; i += MAX_ORDERS) this.send({ t: "orders", list: orders.slice(i, i + MAX_ORDERS) });
  }

  private send(m: object): void {
    // Whatever comes after an order arrives after it.
    if (this.unsentOrders.length > 0) this.sendOrders();
    if (this.socket.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(m));
  }
}
