import { distance2d } from "./math";
import { type GameEvent, SNAPSHOT_EVERY, type Team } from "./protocol";

/**
 * How often a player hears about soldiers and vehicles, by distance in metres. `every` is in ticks, at 30 a second.
 * The widest ring reaches past the fog of every landscape.
 */
export const RINGS = [
  { within: 45, every: SNAPSHOT_EVERY },
  { within: 90, every: 4 },
  { within: 150, every: 8 },
] as const;
export const SLOWEST = 16;
/** Teammates count as this much further away. Nobody aims at them, and large squads start in one place. */
const TEAMMATES = 2;
/** Leave a ring this much later than it was entered, so nobody flips between two rates on its edge. */
const SLACK = 1.1;
/** Whoever steadies their aim gets everything this close to their line of fire at full rate. In radians. */
const AIM_CONE = 0.35;
/** Shots that pass, and hits, further away than this are left out. */
export const EVENT_RADIUS = 150;

/** Someone updated less often is drawn further in the past, so there are always two updates to blend. In ticks. */
export const lagFor = (every: number) => every - SNAPSHOT_EVERY;
export const MAX_LAG = lagFor(SLOWEST);
/** The lag changes by this much per tick, so nobody jumps when their rate changes. */
const LAG_SLOPE = 0.25;
/** Views are never older than this when they reach the server. */
const FORGET_TICKS = 40;

interface Change {
  every: number;
  from: number;
  since: number;
}

/**
 * How far in the past one soldier or vehicle is drawn for one player. The client draws with it and the server rewinds
 * shots with it. Both feed it the same updates, so a shot hits what the shooter saw at any rate.
 */
export class Pace {
  private changes: Change[] = [];

  get every(): number {
    return this.changes.at(-1)?.every ?? SLOWEST;
  }

  /** Someone new in view, with nothing before `tick` to blend from. */
  start(every: number, tick: number): void {
    this.changes = [{ every, from: 0, since: tick }];
  }

  change(every: number, tick: number): void {
    if (every === this.every) return;
    this.changes.push({ every, from: this.lagAt(tick), since: tick });
    while (this.changes.length > 1 && this.changes[1].since < tick - FORGET_TICKS) this.changes.shift();
  }

  lagAt(tick: number): number {
    const c = this.changes.findLast(({ since }) => since <= tick) ?? this.changes[0];
    if (!c) return 0;
    const to = lagFor(c.every);
    const moved = Math.max(0, tick - c.since) * LAG_SLOPE;
    return c.from < to ? Math.min(to, c.from + moved) : Math.max(to, c.from - moved);
  }

  /** Ticks until the next update is needed. While the lag still grows, updates have to come sooner. */
  gapAt(tick: number): number {
    return SNAPSHOT_EVERY * (1 + Math.floor(Math.min(this.lagAt(tick), lagFor(this.every)) / SNAPSHOT_EVERY));
  }
}

/** Where a player is and what they look at. */
export interface Viewpoint {
  x: number;
  z: number;
  yaw: number;
  team: Team | null;
  aiming: boolean;
  /** Runs a side's AI, which needs all of it fresh. */
  hosting: boolean;
}

/** Ticks between updates about something at `at`, for a player who got them every `now` ticks so far. */
export function rateFor(eye: Viewpoint, at: { x: number; z: number; team: Team | null }, now: number): number {
  if (eye.hosting) return SNAPSHOT_EVERY;
  const friend = at.team !== null && at.team === eye.team;
  const d = distance2d(eye, at) * (friend ? TEAMMATES : 1);
  if (eye.aiming && !friend && -Math.sin(eye.yaw) * (at.x - eye.x) - Math.cos(eye.yaw) * (at.z - eye.z) > Math.cos(AIM_CONE) * d) {
    return SNAPSHOT_EVERY;
  }
  return RINGS.find(({ within, every }) => d <= within * (every >= now ? SLACK : 1))?.every ?? SLOWEST;
}

/** One soldier or vehicle as every player on a side gets it. */
export interface Subject {
  id: number;
  /** Null for vehicles. */
  team: Team | null;
  x: number;
  z: number;
  /** The row without its closing bracket. */
  text: string;
  /** A change in this goes out at once, whatever the distance. */
  urgent: string;
  /** Not in view, so the row has no position. */
  blank: boolean;
}

interface Known {
  pace: Pace;
  text: string;
  urgent: string;
  blank: boolean;
  /** Last tick on which the player's copy was right. */
  asOf: number;
}

/** What one player was last told about each soldier, or each vehicle. */
export class Feed {
  private readonly known: Known[] = [];

  reset(): void {
    this.known.length = 0;
  }

  /** Ticks further in the past than the player's view that they see this one. */
  lagOf(id: number, tick: number): number {
    return this.known[id]?.pace.lagAt(tick) ?? 0;
  }

  /** Rows due now, as a JSON list. Each ends with the ticks since the copy before it was right, and the new rate. */
  due(subjects: readonly Subject[], eye: Viewpoint, tick: number): string {
    const out: string[] = [];
    for (const s of subjects) {
      let k = this.known[s.id];
      const fresh = !k || (k.blank && !s.blank);
      const every = s.blank ? SLOWEST : rateFor(eye, s, k?.pace.every ?? SLOWEST);
      if (fresh) {
        const pace = new Pace();
        pace.start(every, tick);
        k = this.known[s.id] = { pace, text: "", urgent: "", blank: s.blank, asOf: tick };
      } else {
        const gap = k.pace.gapAt(tick);
        // Take turns, so that far-off rows don't all fall in the same snapshot.
        const turn = (tick / SNAPSHOT_EVERY + s.id) % (gap / SNAPSHOT_EVERY) === 0;
        const faster = !s.blank && every < k.pace.every;
        if (!faster && k.urgent === s.urgent && !turn && tick - k.asOf < gap) continue;
        if (!faster && k.text === s.text) {
          k.asOf = tick;
          continue;
        }
        if (!s.blank) k.pace.change(every, tick);
      }
      out.push(`${s.text},${tick - k.asOf},${k.pace.every}]`);
      Object.assign(k, { text: s.text, urgent: s.urgent, blank: s.blank, asOf: tick });
    }
    return `[${out.join()}]`;
  }
}

/** Whether something that happened matters to the player steering `soldier`. Whatever changes the match always does. */
export function concerns(e: GameEvent, eye: Viewpoint, soldier: number | null): boolean {
  if (eye.hosting) return true;
  if (e.k === "shot") {
    if (e.id === soldier) return true;
    const [from, to] = [{ x: e.from[0], z: e.from[2] }, { x: e.to[0], z: e.to[2] }];
    const [dx, dz] = [to.x - from.x, to.z - from.z];
    const along = ((eye.x - from.x) * dx + (eye.z - from.z) * dz) / (dx * dx + dz * dz || 1);
    const t = Math.min(1, Math.max(0, along));
    return distance2d(eye, { x: from.x + dx * t, z: from.z + dz * t }) <= EVENT_RADIUS;
  }
  if (e.k === "hit") return e.by === soldier || e.id === soldier || distance2d(eye, { x: e.at[0], z: e.at[2] }) <= EVENT_RADIUS;
  return true;
}
