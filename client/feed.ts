import { DIVE_TIME, type DiveKind } from "../shared/dive";
import { VehicleStatus } from "../shared/fleet";
import { angleDelta, lerp } from "../shared/math";
import type { GameEvent, GrenadeRow, Mode, OwnState, PlayerInfo, RosterEntry, ServerMessage, SnapMessage, Snapshot, SoldierRow, VehicleRow } from "../shared/protocol";
import type { GroundRow } from "../shared/ground";
import type { Scenery, SceneryRow } from "../shared/scenery";
import { type Puff, Smoke } from "../shared/smoke";
import { Life, MAX_HP, TICK_RATE } from "../shared/soldier";
import { Timeline } from "../shared/timeline";
import { VEHICLE_KINDS } from "../shared/vehicle";
import type { SoldierState } from "./soldier-view";
import type { CarState } from "./vehicle-view";

/** Other soldiers are drawn this far in the past, so there are always two snapshots to blend. */
export const DELAY_TICKS = 3.5;

export interface FeedHandlers {
  roster(soldiers: RosterEntry[]): void;
  /** New people arrived. Some take the places of others who were gone. */
  recruits(soldiers: RosterEntry[]): void;
  events(events: GameEvent[]): void;
  own(state: OwnState | null): void;
}

/** The messages that make up what happens in a match. */
export type StateMessage = Extract<ServerMessage, { t: "roster" | "recruits" | "scenery" | "players" | "snap" }>;

/** A match put together from messages, whether they come from a server or from a recording. */
export abstract class MatchFeed {
  /** The player who gets these messages. */
  you = 0;
  mode: Mode = "coop";
  roster: RosterEntry[] = [];
  players: PlayerInfo[] = [];
  protected readonly timeline = new Timeline();
  protected scenery: Scenery | null = null;
  readonly smoke = new Smoke();
  private rosterStale = false;

  constructor(private readonly handlers: FeedHandlers) {}

  /** Server tick on screen now. */
  abstract get viewTick(): number;

  /** The newest state of everything, however long ago each part of it was sent. */
  get latest(): Snapshot | null {
    return this.timeline.latest;
  }

  protected take(m: StateMessage): void {
    switch (m.t) {
      case "players":
        this.players = m.players;
        break;
      case "roster":
        this.roster = m.soldiers;
        this.timeline.reset();
        this.smoke.clear();
        this.rosterStale = true;
        break;
      case "recruits":
        for (const r of m.soldiers) this.roster[r.id] = r;
        // Before the first snapshot nobody has been drawn yet.
        if (!this.rosterStale) this.handlers.recruits(m.soldiers);
        break;
      case "scenery":
        this.loadScenery(m.rows, m.ground);
        break;
      case "snap":
        this.takeSnapshot(m);
        break;
    }
  }

  private takeSnapshot(m: SnapMessage): void {
    if (this.rosterStale) {
      this.rosterStale = false;
      this.handlers.roster(this.roster);
    }
    const { e: events, me } = this.timeline.add(m);
    for (const e of events) if (e.k === "blast") this.smoke.add(e.at, e.radius, m.tick / TICK_RATE);
    this.happened(events);
    this.handlers.own(me);
  }

  protected loadScenery(rows: SceneryRow[], ground: GroundRow[]): void {
    this.scenery?.load(rows, ground);
  }

  protected happened(events: GameEvent[]): void {
    // Explosions come first, so debris already lying there is thrown before new debris appears.
    this.handlers.events(events);
    // Solids must match the server before our own movement is replayed over its state.
    for (const e of events) {
      if (e.k === "break") this.scenery?.apply(e);
      else if (e.k === "dig") this.scenery?.applyGround(e.rows);
    }
  }

  /** Messages that bring someone who knows only the map up to the present. Empty before the first snapshot. */
  catchUp(): StateMessage[] {
    const snap = this.timeline.whole();
    if (!snap || !this.scenery) return [];
    return [
      { t: "players", players: this.players },
      { t: "roster", round: 0, soldiers: this.roster },
      { t: "scenery", rows: this.scenery.state(), ground: this.scenery.groundState() },
      snap,
    ];
  }

  /** Every soldier and vehicle as they are drawn now. Those far away are a little further in the past. */
  sample(): { soldiers: SoldierState[]; cars: CarState[] } {
    const view = this.viewTick;
    return {
      soldiers: this.timeline.soldiersAt(view).map(({ a, b, t }) => blend(a, b, t)),
      cars: this.timeline.vehiclesAt(view).map(({ a, b, t }) => blendCar(a, b, t)),
    };
  }

  /** Clouds of smoke at the current view time. */
  puffs(): Puff[] {
    return this.scenery ? this.smoke.puffs(this.scenery.map, this.viewTick / TICK_RATE) : [];
  }

  /** Grenades in the air or on the ground at the current view time. */
  grenades(): GrenadeRow[] {
    return this.timeline.grenadesAt(this.viewTick);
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
  // The dead only come back between waves, somewhere else. Until then they may be dragged away.
  if (a[7] === Life.Dead && b[7] !== Life.Dead) a = b;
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
    // Older replays don't have it.
    injured: b[26] ?? 0,
    grenades: b[27] ?? 0,
    fall: b[22] === 0 && a[22] !== 0 ? a[18] : b[18],
    ...blendDive(a, b, t),
  };
}

/** One snapshot may fall before a dive starts or after it ends. Run the clock through those gaps. */
function blendDive(a: SoldierRow, b: SoldierRow, t: number): { dive: DiveKind; diveTime: number } {
  if (b[22] === 0) return { dive: a[22], diveTime: a[22] === 0 ? 0 : lerp(a[23], DIVE_TIME[a[22]], t) };
  return { dive: b[22], diveTime: lerp(a[22] === b[22] ? a[23] : 0, b[23], t) };
}
