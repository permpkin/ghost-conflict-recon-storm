import { DIVE_TIME, type DiveKind } from "../shared/dive";
import { AI_INTERVAL, AiDirector } from "../shared/ai";
import { type Outfits, packOutfits } from "../shared/loadout";
import { angleDelta, lerp, type Vec3 } from "../shared/math";
import { keepsWheel } from "../shared/orders";
import {
  type AlertRow,
  type GameEvent,
  type GrenadeRow,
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
  type OwnState,
  packAi,
  packInput,
  type Phase,
  type PlayerInfo,
  type RosterEntry,
  round,
  type ServerMessage,
  type Snapshot,
  type SoldierRow,
  type Station,
  type Team,
  type VehicleRow,
  type Visit,
} from "../shared/protocol";
import type { MapFile } from "../shared/map-file";
import type { Scenery } from "../shared/scenery";
import { Timeline } from "../shared/timeline";
import { type Input, Life, MAX_HP, TICK_RATE } from "../shared/soldier";
import { VehicleStatus } from "../shared/fleet";
import type { Difficulty } from "../shared/difficulty";
import { VEHICLE_KINDS } from "../shared/vehicle";
import type { SoldierState } from "./soldier-view";
import type { CarState } from "./vehicle-view";

/** Other soldiers are drawn this far in the past, so there are always two snapshots to blend. */
const DELAY_TICKS = 3.5;

export interface JoinOptions {
  room: string;
  mode: Mode;
  size: MatchSize | null;
  difficulty: Difficulty;
  name: string;
  map: string;
  visit: Visit;
  team: Team | null;
  /** Lead a squad of our own instead of joining the others. */
  ownSquad: boolean;
  /** What our squad carries and wears. */
  outfits: Outfits;
  invite: string;
}

export interface NetHandlers {
  /** Build the world for this match. Null when the player left meanwhile. */
  map(given: MapFile | LevelRef): Promise<Scenery | null>;
  roster(soldiers: RosterEntry[]): void;
  /** New people arrived. Some take the places of others who were gone. */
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
  size: MatchSize = 4;
  difficulty: Difficulty = "normal";
  /** Strangers can find this match in the public list. */
  open = false;
  /** Lets friends without an account join a public match. */
  invite = "";
  roster: RosterEntry[] = [];
  players: PlayerInfo[] = [];
  private readonly socket: WebSocket;
  private readonly timeline = new Timeline();
  private unsent: Input[] = [];
  private lastButtons = 0;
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
    url.searchParams.set("difficulty", options.difficulty);
    url.searchParams.set("name", options.name);
    url.searchParams.set("map", options.map);
    url.searchParams.set("visit", options.visit);
    url.searchParams.set("invite", options.invite);
    if (options.size !== null) url.searchParams.set("size", String(options.size));
    url.searchParams.set("outfits", packOutfits(options.outfits));
    if (options.ownSquad) url.searchParams.set("squad", "own");
    if (options.team !== null) url.searchParams.set("team", String(options.team));
    this.socket = new WebSocket(url);
    this.socket.addEventListener("message", (e) => this.receive(JSON.parse(String(e.data)) as ServerMessage));
    this.socket.addEventListener("close", (e) => {
      clearInterval(this.aiTimer);
      on.closed(e.reason || (this.you ? "Connection lost" : "Couldn't connect to the match"));
    });
    this.aiTimer = setInterval(() => this.runAi(), AI_INTERVAL * 1000);
  }

  /** The newest state of everything, however long ago each part of it was sent. */
  get latest(): Snapshot | null {
    return this.timeline.latest;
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
    switch (m.t) {
      case "welcome":
        this.you = m.you;
        this.room = m.room;
        this.mode = m.mode;
        this.size = m.size;
        this.difficulty = m.difficulty;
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
        this.timeline.reset();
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
        const { e: events, me } = this.timeline.add(m);
        if (this.hosting.length > 0) this.ai?.hear(events);
        // Explosions come first, so debris already lying there is thrown before new debris appears.
        this.on.events(events);
        // Solids must match the server before our own movement is replayed over its state.
        for (const e of events) {
          if (e.k === "break") this.scenery?.apply(e);
          else if (e.k === "dig") this.scenery?.applyGround(e.rows);
        }
        this.on.own(me);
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

  /** Every soldier and vehicle as they are drawn now. Those far away are a little further in the past. */
  sample(): { soldiers: SoldierState[]; cars: CarState[] } {
    const view = this.viewTick;
    return {
      soldiers: this.timeline.soldiersAt(view).map(({ a, b, t }) => blend(a, b, t)),
      cars: this.timeline.vehiclesAt(view).map(({ a, b, t }) => blendCar(a, b, t)),
    };
  }

  /** Grenades in the air or on the ground at the current view time. */
  grenades(): GrenadeRow[] {
    return this.timeline.grenadesAt(this.viewTick);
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
    this.send({ t: "order", order, to });
  }

  setFacing(at: { x: number; z: number }, to: number | null): void {
    this.send({ t: "face", x: round(at.x, 2), z: round(at.z, 2), to });
  }

  /** Send an AI teammate from place to place. */
  setPath(to: number, stops: readonly Vec3[]): void {
    this.send({ t: "path", to, stops: stops.map((p) => ({ x: round(p.x, 2), y: round(p.y, 2), z: round(p.z, 2) })) });
  }

  placeMark(at: { x: number; y: number; z: number }, to: number | null, yaw: number | null, station: Station | null): void {
    this.send({ t: "mark", x: round(at.x, 2), y: round(at.y, 2), z: round(at.z, 2), to, yaw: yaw && round(yaw, 2), station });
  }

  chooseTeam(team: Team): void {
    this.send({ t: "team", team });
  }

  chooseSquad(squad: number | null): void {
    this.send({ t: "squad", squad });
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
    grip: b[25],
    fall: b[22] === 0 && a[22] !== 0 ? a[18] : b[18],
    ...blendDive(a, b, t),
  };
}

/** One snapshot may fall before a dive starts or after it ends. Run the clock through those gaps. */
function blendDive(a: SoldierRow, b: SoldierRow, t: number): { dive: DiveKind; diveTime: number } {
  if (b[22] === 0) return { dive: a[22], diveTime: a[22] === 0 ? 0 : lerp(a[23], DIVE_TIME[a[22]], t) };
  return { dive: b[22], diveTime: lerp(a[22] === b[22] ? a[23] : 0, b[23], t) };
}
