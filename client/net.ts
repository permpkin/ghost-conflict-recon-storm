import { DIVE_TIME, type DiveKind } from "../shared/dive";
import { AI_INTERVAL, AiDirector } from "../shared/ai";
import { angleDelta, lerp } from "../shared/math";
import { keepsWheel } from "../shared/orders";
import {
  type AlertRow,
  type GameEvent,
  type GrenadeRow,
  type HeardRow,
  type LevelRef,
  type Mark,
  type MatchSummary,
  type Mode,
  type Order,
  type OrderRow,
  ORDERS,
  type OwnState,
  packAi,
  packInput,
  type Phase,
  type PlayerInfo,
  type RosterEntry,
  round,
  type ServerMessage,
  type SoldierRow,
  type Station,
  type Team,
  type VehicleRow,
  type Visit,
} from "../shared/protocol";
import type { MapFile } from "../shared/map-file";
import type { Scenery } from "../shared/scenery";
import { type Input, Life, MAX_HP, TICK_RATE } from "../shared/soldier";
import { VehicleStatus } from "../shared/fleet";
import { VEHICLE_KINDS } from "../shared/vehicle";
import type { SoldierState } from "./soldier-view";
import type { CarState } from "./vehicle-view";

/** Other soldiers are drawn this far in the past, so there are always two snapshots to blend. */
const DELAY_TICKS = 3.5;

type Snapshot = Extract<ServerMessage, { t: "snap" }>;

export interface JoinOptions {
  room: string;
  mode: Mode;
  name: string;
  map: string;
  visit: Visit;
  team: Team | null;
  invite: string;
}

export interface NetHandlers {
  /** Build the world for this match. Null when the player left meanwhile. */
  map(given: MapFile | LevelRef): Promise<Scenery | null>;
  roster(soldiers: RosterEntry[]): void;
  /** New people took the places of some who were gone. */
  recruits(soldiers: RosterEntry[]): void;
  events(events: GameEvent[]): void;
  own(state: OwnState | null): void;
  welcome(): void;
  result(match: MatchSummary): void;
  notice(text: string): void;
  closed(reason: string): void;
}

export class Connection {
  you = 0;
  room = "";
  mode: Mode = "coop";
  /** Strangers can find this match in the public list. */
  open = false;
  /** Lets friends without an account join a public match. */
  invite = "";
  roster: RosterEntry[] = [];
  players: PlayerInfo[] = [];
  latest: Snapshot | null = null;
  private readonly socket: WebSocket;
  private snapshots: Snapshot[] = [];
  private clock: number | null = null;
  private scenery: Scenery | null = null;
  private ai: AiDirector | null = null;
  private readonly aiTimer: ReturnType<typeof setInterval>;
  private rosterStale = false;
  /** What arrived while the map was still being opened. */
  private waiting: ServerMessage[] | null = null;

  constructor(
    options: JoinOptions,
    private readonly on: NetHandlers,
  ) {
    const url = new URL(`/ws/${options.room}`, location.href);
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("mode", options.mode);
    url.searchParams.set("name", options.name);
    url.searchParams.set("map", options.map);
    url.searchParams.set("visit", options.visit);
    url.searchParams.set("invite", options.invite);
    if (options.team !== null) url.searchParams.set("team", String(options.team));
    this.socket = new WebSocket(url);
    this.socket.addEventListener("message", (e) => this.receive(JSON.parse(String(e.data)) as ServerMessage));
    this.socket.addEventListener("close", (e) => {
      clearInterval(this.aiTimer);
      on.closed(e.reason || (this.you ? "Connection lost" : "Couldn't connect to the match"));
    });
    this.aiTimer = setInterval(() => this.runAi(), AI_INTERVAL * 1000);
  }

  /** Sides whose AI this browser runs. */
  private get hosting(): Team[] {
    return ([0, 1] as const).filter((team) => this.latest?.hosts[team] === this.you);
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
    this.ai = new AiDirector(this.scenery.map);
    this.scenery.listen((area) => this.ai?.mapChanged(area));
    this.waiting = null;
    for (const m of messages) this.receive(m);
  }

  private receive(m: ServerMessage): void {
    if (this.waiting) {
      // Only the newest state counts.
      const last = this.waiting.at(-1);
      if (m.t === "snap" && last?.t === "snap") this.waiting.pop();
      this.waiting.push(m);
      return;
    }
    switch (m.t) {
      case "welcome":
        this.you = m.you;
        this.room = m.room;
        this.mode = m.mode;
        this.open = m.open;
        this.invite = m.invite;
        this.on.welcome();
        this.openMap(m.map).catch((error: unknown) => {
          console.error("The map couldn't be opened", error);
          this.on.closed(error instanceof Error ? error.message : "The map couldn't be opened");
          this.close();
        });
        break;
      case "players":
        this.players = m.players;
        break;
      case "result":
        this.on.result(m.match);
        break;
      case "notice":
        this.on.notice(m.text);
        break;
      case "roster":
        this.roster = m.soldiers;
        this.snapshots = [];
        this.latest = null;
        this.ai?.reset();
        this.rosterStale = true;
        break;
      case "recruits":
        for (const r of m.soldiers) this.roster[r.id] = r;
        // Before the first snapshot nobody has been drawn yet.
        if (!this.rosterStale) this.on.recruits(m.soldiers);
        break;
      case "scenery":
        this.scenery?.load(m.rows, m.ground);
        break;
      case "snap": {
        if (this.rosterStale) {
          this.rosterStale = false;
          this.on.roster(this.roster);
        }
        const measured = m.tick - (performance.now() / 1000) * TICK_RATE;
        if (this.clock === null || Math.abs(measured - this.clock) > 8) this.clock = measured;
        else this.clock += (measured - this.clock) * 0.08;
        this.latest = m;
        this.snapshots.push(m);
        if (this.snapshots.length > 20) this.snapshots.shift();
        if (this.hosting.length > 0) this.ai?.hear(m.e);
        // Explosions come first, so debris already lying there is thrown before new debris appears.
        this.on.events(m.e);
        // Solids must match the server before our own movement is replayed over its state.
        for (const e of m.e) {
          if (e.k === "break") this.scenery?.apply(e);
          else if (e.k === "dig") this.scenery?.applyGround(e.rows);
        }
        this.on.own(m.me);
        break;
      }
    }
  }

  private runAi(): void {
    if (!this.ai || !this.latest || this.hosting.length === 0 || this.phase !== "playing") return;
    // A hidden tab's timers slow down. Going quiet lets the server hand the AI to someone else.
    if (document.hidden && this.players.length > 1) return;
    const { s, orders, v, g, a, k } = this.latest;
    const inputs = this.ai.think(AI_INTERVAL, this.roster, s, orders, v, g, this.hosting, a, k.guns);
    this.send({ t: "ai", i: inputs.map(packAi) });
  }

  /** Server tick currently on screen. Sent with shots so the server can rewind targets. */
  get viewTick(): number {
    const now = (performance.now() / 1000) * TICK_RATE + (this.clock ?? 0) - DELAY_TICKS;
    return Math.max(0, Math.min(now, (this.latest?.tick ?? 0) + 2));
  }

  /** The two snapshots around the current view time, and how far between them it is. */
  private bracket(): { a: Snapshot; b: Snapshot; t: number } | null {
    const view = this.viewTick;
    const list = this.snapshots;
    if (list.length === 0) return null;
    let i = list.length - 1;
    while (i > 0 && list[i].tick > view) i--;
    const a = list[i];
    const b = list[Math.min(i + 1, list.length - 1)];
    const t = b.tick > a.tick ? Math.min(1, Math.max(0, (view - a.tick) / (b.tick - a.tick))) : 0;
    return { a, b, t };
  }

  /** Every soldier and vehicle at the current view time. */
  sample(): { soldiers: SoldierState[]; cars: CarState[] } {
    const now = this.bracket();
    if (!now) return { soldiers: [], cars: [] };
    const { a, b, t } = now;
    return {
      soldiers: a.s.map((row, k) => blend(row, b.s[k], t)),
      cars: a.v.map((row, k) => blendCar(row, b.v[k], t)),
    };
  }

  /** Grenades in the air or on the ground at the current view time. */
  grenades(): GrenadeRow[] {
    const now = this.bracket();
    if (!now) return [];
    return now.a.g.map((from) => {
      const to = now.b.g.find((g) => g[0] === from[0]) ?? from;
      return [from[0], lerp(from[1], to[1], now.t), lerp(from[2], to[2], now.t), lerp(from[3], to[3], now.t)];
    });
  }

  sendInput(input: Input): void {
    this.send({ t: "in", i: packInput(input), v: Math.round(this.viewTick * 10) / 10 });
  }

  switchTo(id: number): void {
    this.send({ t: "switch", id });
  }

  setOrder(order: "follow" | "hold", to: number | null): void {
    this.send({ t: "order", order, to });
  }

  setFacing(at: { x: number; z: number }, to: number | null): void {
    this.send({ t: "face", x: round(at.x, 2), z: round(at.z, 2), to });
  }

  placeMark(at: { x: number; y: number; z: number }, to: number | null, yaw: number | null, station: Station | null): void {
    this.send({ t: "mark", x: round(at.x, 2), y: round(at.y, 2), z: round(at.z, 2), to, yaw: yaw && round(yaw, 2), station });
  }

  chooseTeam(team: Team): void {
    this.send({ t: "team", team });
  }

  voteRemove(id: number): void {
    this.send({ t: "remove", id });
  }

  report(id: number): void {
    this.send({ t: "report", id });
  }

  close(): void {
    this.socket.close(1000);
  }

  private send(m: object): void {
    if (this.socket.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(m));
  }
}

function blendCar(a: VehicleRow, b: VehicleRow, t: number): CarState {
  // Vehicles that arrive or are cleared away don't travel there.
  if ((a[11] === VehicleStatus.Gone) !== (b[11] === VehicleStatus.Gone)) a = b;
  const q = [5, 6, 7, 8].map((i) => a[i as 5]);
  const to = [5, 6, 7, 8].map((i) => b[i as 5]);
  // Opposite quaternions are the same rotation, so take the short way round.
  const sign = q.reduce((sum, v, i) => sum + v * to[i], 0) < 0 ? -1 : 1;
  const mixed = q.map((v, i) => lerp(v, to[i] * sign, t));
  const len = Math.hypot(...mixed) || 1;
  const [x, y, z, w] = mixed.map((v) => v / len);
  return {
    kind: VEHICLE_KINDS[a[1]],
    x: lerp(a[2], b[2], t),
    y: lerp(a[3], b[3], t),
    z: lerp(a[4], b[4], t),
    q: { x, y, z, w },
    steer: lerp(a[9], b[9], t),
    hp: b[10],
    status: b[11],
    seats: b[12],
    flats: b[13],
    broken: b[14],
  };
}

function blend(a: SoldierRow, b: SoldierRow, t: number): SoldierState {
  // Someone coming into view has no earlier position to blend from, and someone leaving has no later one.
  if (a[21] !== b[21]) [a, b] = a[21] ? [a, a] : [b, b];
  // The dead only come back between waves, somewhere else.
  if (a[7] === Life.Dead) a = b;
  return {
    hidden: a[21] === 0,
    x: lerp(a[1], b[1], t),
    y: lerp(a[2], b[2], t),
    z: lerp(a[3], b[3], t),
    yaw: a[4] + angleDelta(a[4], b[4]) * t,
    pitch: lerp(a[5], b[5], t),
    stance: b[6],
    life: b[7],
    buttons: b[8],
    reloading: b[11] === 1,
    lean: lerp(a[13], b[13], t),
    twist: lerp(a[14], b[14], t),
    tilt: lerp(a[15], b[15], t),
    stagger: b[16],
    coverX: lerp(a[19], b[19], t),
    coverZ: lerp(a[20], b[20], t),
    hp: b[9] / MAX_HP,
    knock: a[17] > b[17] ? lerp(a[17], b[17], t) : b[17],
    rise: lerp(a[24], b[24], t),
    fall: b[22] === 0 && a[22] !== 0 ? a[18] : b[18],
    ...blendDive(a, b, t),
  };
}

/** One snapshot may fall before a dive starts or after it ends. Run the clock through those gaps. */
function blendDive(a: SoldierRow, b: SoldierRow, t: number): { dive: DiveKind; diveTime: number } {
  if (b[22] === 0) return { dive: a[22], diveTime: a[22] === 0 ? 0 : lerp(a[23], DIVE_TIME[a[22]], t) };
  return { dive: b[22], diveTime: lerp(a[22] === b[22] ? a[23] : 0, b[23], t) };
}
