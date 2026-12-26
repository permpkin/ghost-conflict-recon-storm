import { climateOf } from "./conditions";
import { Grip } from "./hold";
import { type GameMap, hasLineOfSight } from "./map";
import { clamp, distance2d, type Vec3 } from "./math";
import { type AlertRow, type GameEvent, type RosterEntry, round, type Team } from "./protocol";
import { SILENCER } from "./silencer";
import { type Body, eyePosition, Life, type LifeId, TICK_RATE } from "./soldier";

/** Everything that decides how hard enemies are to shake off. Distances in metres, times in seconds. */
export const ALERT = {
  /** Time at the last known location before giving up. The walk there comes on top. The most stubborn go on for longer. */
  search: 20,
  stubborn: 10,
  /** Whoever leads the search takes this long to report that nobody is there. */
  report: 3.5,
  /** Someone who spots a player needs this long before they shout, then repeats it while they still see them. */
  shoutDelay: 1,
  shoutEvery: 4,
  shoutRange: 22,
  /** How far off the place can be that others hear in a shout, and over the radio. */
  shoutError: 4,
  radioError: 8,
  /** Countdown before a carrier's call goes out, and the pause before they can start another. */
  callTime: 8,
  callPause: 25,
  radioRange: 70,
  /** Gunfire is heard this far away. A bullet landing this close is an attack, however far off the shooter is. */
  hearing: 48,
  nearMiss: 7,
  /** Error in where a noise came from, per metre of distance. */
  hearingError: 0.15,
} as const;

/** Someone still counts as watching a player this long after the last report. */
const FRESH_TICKS = 0.5 * TICK_RATE;
/** Automatic fire doesn't need a new guess for every round. */
const REHEAR_TICKS = TICK_RATE;
/** Orders count as news this old, so whoever gets them goes there instead of waiting in cover. */
const ORDER_AGE_TICKS = 7 * TICK_RATE;
/** Share of its reach at which a noise still gets through walls. */
const MUFFLED = 0.6;
/** Running pace used to allow time for the way there. */
const PACE = 4;
/** Keeps guesses off the map edge, which AI can't walk on. */
const MARGIN = 6;

interface Place {
  x: number;
  y?: number;
  z: number;
}

interface Member extends RosterEntry {
  life: LifeId;
  body: Body;
}

export interface Alert extends Place {
  /** When the player was there. */
  at: number;
  /** When to give up. */
  until: number;
  /** Go there, however far. Otherwise it was only a noise. */
  chase: boolean;
  /** Last tick they saw a player themselves. */
  seenAt: number;
  shoutAt: number;
}

/**
 * What each co-op enemy knows about where players are. It lives on the server, so it survives a change of AI
 * host. The host only reports who sees whom. Everyone else learns an old or approximate place, never the real one.
 */
export class Awareness {
  private readonly alerts = new Map<number, Alert>();
  /** Asked whenever someone has searched for long enough. They go on until it says yes. */
  givesUp: (id: number) => boolean = () => true;
  /** Ticks left until a carrier's call goes out. */
  private readonly calls = new Map<number, number>();
  private readonly quietUntil = new Map<number, number>();
  private tick = 0;

  constructor(
    private readonly soldiers: readonly Member[],
    private readonly map: GameMap,
    private readonly random: () => number,
    private readonly emit: (e: GameEvent) => void,
  ) {}

  /** The AI host says `s` can see `target` right now. */
  saw(s: Member, target: Member | undefined): void {
    if (!canKnow(s) || !target || target.team === s.team || target.life !== Life.Active) return;
    const before = this.alerts.get(s.id);
    const watching = before !== undefined && this.tick - before.seenAt <= FRESH_TICKS;
    const alert = this.learn(s, target.body, this.tick, true);
    alert.seenAt = this.tick;
    if (!watching) alert.shoutAt = Math.max(alert.shoutAt, this.tick + ALERT.shoutDelay * TICK_RATE);
    this.startCall(s);
  }

  /** The AI host says `s` had a glimpse of `target`, too short to be sure. They go and look, unless they know of something already. */
  glimpsed(s: Member, target: Member | undefined): void {
    if (!canKnow(s) || !target || target.team === s.team || target.life !== Life.Active || this.alerts.has(s.id)) return;
    this.learn(s, this.guess(target.body, ALERT.shoutError), this.tick, false);
  }

  /**
   * A noise that carries `loud` metres on a calm day tells everyone in earshot roughly where it came from, and they go and check. With `impact`, it was
   * a shot: whoever it lands near is under attack, so they hunt the shooter and may radio it in.
   */
  heard(team: Team, from: Vec3, loud: number, impact?: Place): void {
    const reach = loud * climateOf(this.map).hearing;
    for (const s of this.soldiers) {
      if (!canKnow(s) || s.team === team) continue;
      const range = distance2d(s.body, from);
      const attacked = impact !== undefined && distance2d(s.body, impact) <= ALERT.nearMiss;
      if (range > reach && !attacked) continue;
      const known = this.alerts.get(s.id);
      if (known && this.tick - known.at < REHEAR_TICKS && (known.chase || !attacked)) continue;
      // Walls and hills muffle everything quieter than a shot.
      if (!impact && range > reach * MUFFLED && !hasLineOfSight(this.map, { ...from, y: from.y + 1 }, eyePosition(s.body))) continue;
      this.learn(s, this.guess(from, (range * ALERT.hearingError) / 2), this.tick, attacked);
      if (attacked) this.startCall(s);
    }
  }

  /**
   * A silenced shot. Few hear where it came from. Whoever is close to where it lands goes to look there, and only the one it
   * hit, if they live, hunts the shooter.
   */
  heardSilenced(team: Team, from: Vec3, reach: number, impact: Place, struck: number | null): void {
    this.heard(team, from, reach);
    for (const s of this.soldiers) {
      if (!canKnow(s) || s.team === team) continue;
      if (s.id === struck) {
        this.learn(s, this.guess(from, (distance2d(s.body, from) * SILENCER.error) / 2), this.tick, true);
        this.startCall(s);
      } else if (distance2d(s.body, impact) <= SILENCER.thud) {
        const known = this.alerts.get(s.id);
        if (!known || this.tick - known.at >= REHEAR_TICKS) this.learn(s, this.guess(impact, 0.5), this.tick, false);
      }
    }
  }

  /** Send one enemy to a place, as if told over the radio. Anything newer they know wins. */
  inform(s: Member, place: Place): void {
    const known = this.alerts.get(s.id);
    if (!canKnow(s) || (known && this.tick - known.at < ORDER_AGE_TICKS)) return;
    this.learn(s, this.guess(place, ALERT.radioError), this.tick - ORDER_AGE_TICKS, true);
  }

  /** The latest this soldier knows, if anything. */
  about(id: number): Readonly<Alert> | undefined {
    return this.alerts.get(id);
  }

  /** Whether this soldier has a player in view. */
  watching(id: number): boolean {
    return this.tick - (this.alerts.get(id)?.seenAt ?? -Infinity) <= FRESH_TICKS;
  }

  /** Call when a soldier can no longer act. Stops a call that hasn't gone out. */
  drop(id: number): void {
    this.alerts.delete(id);
    if (this.calls.delete(id)) this.emit({ k: "radio", id, sent: false });
  }

  step(tick: number): void {
    this.tick = tick;
    for (const [id, alert] of this.alerts) {
      const s = this.soldiers[id];
      if (tick >= alert.until && (!alert.chase || this.givesUp(id))) {
        this.drop(id);
        continue;
      }
      // Nobody talks while flat on the ground.
      if (s.body.knock > 0) continue;
      if (tick - alert.seenAt <= FRESH_TICKS && tick >= alert.shoutAt) this.shout(s, alert);
      const left = this.calls.get(id);
      if (left === undefined) continue;
      if (left > 1) this.calls.set(id, left - 1);
      else this.call(s, alert);
    }
  }

  rows(): AlertRow[] {
    return [...this.alerts].map(([id, a]) => {
      const call = this.calls.get(id);
      return [
        id,
        round(a.x, 1),
        round(a.z, 1),
        round((this.tick - a.at) / TICK_RATE, 1),
        this.tick - a.seenAt <= FRESH_TICKS ? 2 : a.chase ? 1 : 0,
        call === undefined ? null : round(call / TICK_RATE, 1),
        this.map.level && a.y !== undefined ? round(a.y, 1) : null,
      ];
    });
  }

  private learn(s: Member, { x, y, z }: Place, at: number, chase: boolean): Alert {
    const old = this.alerts.get(s.id);
    const until = this.tick + (ALERT.search + distance2d(s.body, { x, z }) / PACE) * TICK_RATE;
    const alert: Alert = {
      seenAt: -Infinity,
      shoutAt: 0,
      ...old,
      x,
      y,
      z,
      at,
      until,
      chase: chase || (old?.chase ?? false),
    };
    this.alerts.set(s.id, alert);
    return alert;
  }

  private shout(s: Member, alert: Alert): void {
    alert.shoutAt = this.tick + ALERT.shoutEvery * TICK_RATE;
    this.emit({ k: "shout", id: s.id });
    for (const o of this.tell(s, alert, ALERT.shoutRange, ALERT.shoutError)) this.startCall(o);
  }

  private startCall(s: Member): void {
    if (!s.radio || this.calls.has(s.id) || this.tick < (this.quietUntil.get(s.id) ?? 0)) return;
    this.calls.set(s.id, ALERT.callTime * TICK_RATE);
  }

  private call(s: Member, alert: Alert): void {
    this.calls.delete(s.id);
    this.quietUntil.set(s.id, this.tick + ALERT.callPause * TICK_RATE);
    this.emit({ k: "radio", id: s.id, sent: true });
    // People who learn it over the radio don't pass it on, or one call would wake the whole map.
    this.tell(s, alert, ALERT.radioRange, ALERT.radioError);
  }

  /** Pass a place on to everyone in range who knows nothing newer. Returns who learned it. */
  private tell(from: Member, alert: Alert, range: number, error: number): Member[] {
    const told = this.soldiers.filter(
      (o) =>
        o !== from &&
        o.team === from.team &&
        canKnow(o) &&
        distance2d(o.body, from.body) <= range &&
        (this.alerts.get(o.id)?.at ?? -Infinity) < alert.at,
    );
    for (const o of told) this.learn(o, this.guess(alert, error), alert.at, true);
    return told;
  }

  private guess(p: Place, error: number): Place {
    const a = this.random() * Math.PI * 2;
    const r = Math.sqrt(this.random()) * error;
    const edge = this.map.size / 2 - MARGIN;
    return { x: clamp(p.x + Math.cos(a) * r, -edge, edge), y: p.y, z: clamp(p.z + Math.sin(a) * r, -edge, edge) };
  }
}

/** Only placed enemies work this way, and not with an arm round their neck. Squads share what they see in `ai.ts`. */
const canKnow = (s: Member) => s.zone !== undefined && s.life === Life.Active && s.body.hold !== Grip.Held;
