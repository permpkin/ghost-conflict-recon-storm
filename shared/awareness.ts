import type { Alarm } from "./alarm";
import { climateOf } from "./conditions";
import { Grip } from "./hold";
import { type GameMap, hasLineOfSight } from "./map";
import { clamp, distance2d, type Vec3 } from "./math";
import { type AlertRow, type GameEvent, type RosterEntry, round, type Team } from "./protocol";
import { SILENCER } from "./silencer";
import { type Body, DT, eyePosition, Life, type LifeId, TICK_RATE } from "./soldier";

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
  /** Error in where a shot came from, per metre of distance, on top of not being sure. */
  hearingError: 0.15,
  /**
   * How far off a single noise seems to come from, for each metre beyond `beside`, where there is no doubt about it. Heard again
   * from about the same place it is half that, then a third. What is left at least is for each metre too.
   */
  noiseError: 0.5,
  beside: 5,
  noiseLeast: 0.05,
} as const;

/**
 * How enemies work out what is going on. Certainty goes from 0 to 1. Everything they see, hear or are told is evidence, and
 * how sure they are climbs toward what the evidence is worth, because making sense of it takes a moment. Times in seconds.
 */
export const SURE = {
  /** What one bullet that lands beside them is worth, and one within `felt` metres. A shooter within `loud` metres is easier to place. */
  bullet: 0.13,
  struck: 0.2,
  felt: 2.5,
  loud: 25,
  /** From out of earshot it is worth less, and a shot at somebody else hardly anything. */
  distant: 0.6,
  elsewhere: 0.04,
  /** Most that shots alone, noises, a glimpse and being sent somewhere can be worth. Only seeing a player leaves no doubt. */
  shots: 0.9,
  noise: 0.2,
  glimpse: 0.3,
  sent: 0.5,
  /** Share of what a teammate knows that comes across in a shout and over the radio, and what hearing it from someone else adds. */
  shout: 0.75,
  radio: 0.6,
  agree: 0.1,
  /** Surer by this much each second, or twice as fast with a player in view. A fight adds a little evidence of its own. */
  climb: 0.2,
  fight: 0.04,
  /** Seconds a fight counts as going on after the last news, and until they start to doubt it, with what is lost each second then. */
  fresh: 3,
  doubt: 6,
  fade: 0.03,
  /** Doubt that is always left after a search has gone on for long. */
  least: 0.3,
  /** Under fire and less sure than this, they are confused, for at most this long. Then they go and look. */
  clear: 0.35,
  daze: 5,
  dazeMore: 2.5,
  /** Metres that they are wrong about where a shot came from, for each metre of distance, without any idea. */
  vague: 0.4,
  /** They are never further off than this. */
  furthest: 16,
  /** Shots from within this distance of each other seem to come from one place. */
  same: 8,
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

/** Where a shot really came from, and which way they are wrong about it. The surer they get, the closer their guess is. */
interface Source extends Place {
  way: number;
  share: number;
  /** Metres off at best, and how much more at worst. */
  error: number;
  vague: number;
}

/** A noise they heard, the way they are wrong about it, and how many times it came from about there. */
interface Echo extends Place {
  way: number;
  share: number;
  times: number;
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
  /** How sure they are, and what the evidence is worth. */
  sure: number;
  clue: number;
  /** Came under fire out of nowhere, and has until this tick to work out where from. */
  dazedUntil: number;
  source: Source | null;
  echo: Echo | null;
}

/**
 * What each co-op enemy knows about where players are. It lives on the server, so it survives a change of AI
 * host. The host only reports who sees whom. Everyone else learns an old or approximate place, never the real one.
 */
export class Awareness {
  private readonly alerts = new Map<number, Alert>();
  /** Asked whenever someone has searched for long enough. They go on until it says yes. */
  givesUp: (id: number) => boolean = () => true;
  /** How bad things are, for enemies in a mission. */
  alarm: Alarm | null = null;
  /** Ticks left until a carrier's call goes out. */
  private readonly calls = new Map<number, number>();
  private readonly quietUntil = new Map<number, number>();
  private tick = 0;

  constructor(
    private readonly soldiers: readonly Member[],
    private readonly map: GameMap,
    private readonly random: () => number,
    private readonly emit: (e: GameEvent) => void,
    /** How quickly they work things out, compared with normal. */
    private readonly wits = 1,
  ) {}

  /** The AI host says `s` can see `target` right now. */
  saw(s: Member, target: Member | undefined): void {
    if (!canKnow(s) || !target || target.team === s.team || target.life !== Life.Active) return;
    const before = this.alerts.get(s.id);
    const watching = before !== undefined && this.tick - before.seenAt <= FRESH_TICKS;
    const alert = this.learn(s, target.body, this.tick, true);
    alert.seenAt = this.tick;
    alert.clue = 1;
    alert.dazedUntil = 0;
    if (!watching) alert.shoutAt = Math.max(alert.shoutAt, this.tick + ALERT.shoutDelay * TICK_RATE);
    this.alarm?.fight(s);
    this.startCall(s);
  }

  /** The AI host says `s` had a glimpse of `target`, too short to be sure. They go and look, unless they know of something already. */
  glimpsed(s: Member, target: Member | undefined): void {
    if (!canKnow(s) || !target || target.team === s.team || target.life !== Life.Active || this.alerts.has(s.id)) return;
    this.suspect(s, this.guess(target.body, ALERT.shoutError), SURE.glimpse);
  }

  /** Something is there. At ease they go and check, and on alert they are sure that it is a player. */
  private suspect(s: Member, place: Place, worth: number): void {
    const ready = this.alarm?.posture(s.id) === 2;
    if (ready) this.alarm!.noise(s);
    this.hint(this.learn(s, place, this.tick, ready), worth);
  }

  /**
   * A noise that carries `loud` metres on a calm day tells everyone in earshot roughly where it came from, and they go and check.
   * How far they hear a plain noise depends on how alert they are. With `impact`, it was a shot: whoever it lands near is under attack. They are confused at first, and hunt the shooter once they know more. Every
   * shot makes them a little surer.
   */
  heard(team: Team, from: Vec3, loud: number, impact?: Place, sort: "noise" | "shot" | "blast" = "noise"): void {
    const carries = loud * climateOf(this.map).hearing;
    for (const s of this.soldiers) {
      if (!canKnow(s) || s.team === team) continue;
      const reach = carries * (sort === "noise" && !impact ? (this.alarm?.hearing(s.id) ?? 1) : 1);
      const range = distance2d(s.body, from);
      const attacked = impact !== undefined && distance2d(s.body, impact) <= ALERT.nearMiss;
      if (range > reach && !attacked) continue;
      const known = this.alerts.get(s.id);
      if (impact) this.alarm?.fight(s);
      const worth = impact ? this.worthOf(range, reach, distance2d(s.body, impact)) : 0;
      if (known && this.tick - known.at < REHEAR_TICKS && (known.chase || !attacked)) {
        known.clue = Math.max(known.clue, Math.min(SURE.shots, known.clue + worth));
        continue;
      }
      // Walls and hills muffle everything quieter than a shot.
      if (!impact && range > reach * MUFFLED && !hasLineOfSight(this.map, { ...from, y: from.y + 1 }, eyePosition(s.body))) continue;
      if (!impact) {
        if (sort === "blast") this.alarm?.blast(s);
        this.listen(s, from, range);
        continue;
      }
      this.shotAt(s, from, (range * ALERT.hearingError) / 2, attacked, worth);
    }
  }

  /**
   * A silenced shot. Few hear where it came from. Whoever is close to where it lands goes to look there, and only the one it
   * hit, if they live, hunts the shooter.
   */
  heardSilenced(team: Team, from: Vec3, reach: number, impact: Place, struck: number | null): void {
    this.heard(team, from, reach, undefined, "shot");
    for (const s of this.soldiers) {
      if (!canKnow(s) || s.team === team) continue;
      if (s.id === struck) {
        this.alarm?.fight(s);
        this.shotAt(s, from, (distance2d(s.body, from) * SILENCER.error) / 2, true, SURE.struck);
      } else if (distance2d(s.body, impact) <= SILENCER.thud) {
        const known = this.alerts.get(s.id);
        if (!known || this.tick - known.at >= REHEAR_TICKS) this.suspect(s, this.guess(impact, 0.5), SURE.noise);
      }
    }
  }

  /** One noise from afar could have come from anywhere over there. More of them, or being close, make it clearer. */
  private listen(s: Member, from: Vec3, range: number): void {
    const known = this.alerts.get(s.id);
    const before = known?.echo;
    const again = before && distance2d(before, from) < SURE.same ? before : null;
    const { way, share } = again ?? this.offset();
    const times = (again?.times ?? 0) + 1;
    const error = Math.min(SURE.furthest, Math.max(range * ALERT.noiseLeast, ((range - ALERT.beside) * ALERT.noiseError) / times));
    // Whoever is after a player already takes it for a sign that they are right, if they are.
    const fits = known?.chase && distance2d(known, from) < error;
    this.suspect(s, fits ? { x: known.x, y: known.y, z: known.z } : this.beside(from, { way, share }, error), SURE.noise);
    this.alerts.get(s.id)!.echo = { x: from.x, z: from.z, way, share, times };
  }

  /** What a shot says about where it came from. */
  private worthOf(range: number, reach: number, missedBy: number): number {
    if (missedBy > ALERT.nearMiss) return SURE.elsewhere;
    const near = (missedBy <= SURE.felt ? SURE.struck : SURE.bullet) * (1 + 1.5 * Math.max(0, 1 - range / SURE.loud));
    return range > reach ? near * SURE.distant : near;
  }

  /** A shot at `s`, or at someone else in earshot. */
  private shotAt(s: Member, from: Vec3, error: number, attacked: boolean, worth: number): void {
    const known = this.alerts.get(s.id);
    // Out of nowhere, so they need a moment. Someone who already hunts a player doesn't.
    const surprised = attacked && !known?.chase && !s.wave;
    const before = known?.source;
    // More shots from the same place don't start the guessing over.
    const { way, share } = before && distance2d(before, from) < SURE.same ? before : this.offset();
    const alert = this.learn(s, from, this.tick, attacked);
    alert.source = { x: from.x, y: from.y, z: from.z, way, share, error, vague: distance2d(s.body, from) * SURE.vague };
    alert.clue = Math.max(alert.clue, Math.min(SURE.shots, alert.clue + worth));
    this.settle(alert);
    if (surprised) alert.dazedUntil = this.tick + ((SURE.daze + SURE.dazeMore * ((s.id * 0.618) % 1)) / this.wits) * TICK_RATE;
    if (attacked && !this.confused(s.id)) this.startCall(s);
  }

  private hint(alert: Alert, worth: number): void {
    alert.clue = Math.max(alert.clue, worth);
  }

  /** Move their guess of where a shot came from to where they think now. */
  private settle(alert: Alert): void {
    const { source } = alert;
    if (!source) return;
    const off = Math.min(SURE.furthest, source.error + source.vague * (1 - alert.sure));
    Object.assign(alert, this.beside(source, source, off));
  }

  /** Send one enemy to a place, as if told over the radio. Anything newer they know wins. */
  inform(s: Member, place: Place): void {
    const known = this.alerts.get(s.id);
    if (!canKnow(s) || (known && this.tick - known.at < ORDER_AGE_TICKS)) return;
    this.hint(this.learn(s, this.guess(place, ALERT.radioError), this.tick - ORDER_AGE_TICKS, true), SURE.sent);
  }

  /** The latest this soldier knows, if anything. */
  about(id: number): Readonly<Alert> | undefined {
    return this.alerts.get(id);
  }

  /** Whether this soldier has a player in view. */
  watching(id: number): boolean {
    return this.tick - (this.alerts.get(id)?.seenAt ?? -Infinity) <= FRESH_TICKS;
  }

  /** Whether this soldier is under fire without any idea where from. */
  confused(id: number): boolean {
    const alert = this.alerts.get(id);
    return alert !== undefined && this.tick < alert.dazedUntil && alert.sure < SURE.clear;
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
      if (!s.wave) this.ponder(alert);
      if (alert.dazedUntil > 0 && !this.confused(id)) this.comeRound(s, alert);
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
        this.tick - a.seenAt <= FRESH_TICKS ? 2 : this.confused(id) ? 3 : a.chase ? 1 : 0,
        call === undefined ? null : round(call / TICK_RATE, 1),
        this.map.level && a.y !== undefined ? round(a.y, 1) : null,
        round(a.sure, 1),
      ];
    });
  }

  /** One tick of making sense of things. */
  private ponder(alert: Alert): void {
    const age = (this.tick - alert.at) / TICK_RATE;
    if (age > SURE.doubt) alert.clue = Math.min(alert.clue, Math.max(SURE.least, alert.clue - SURE.fade * DT));
    else if (age < SURE.fresh && alert.chase && alert.dazedUntil === 0) alert.clue = Math.max(alert.clue, Math.min(SURE.shots, alert.clue + SURE.fight * DT));
    const watching = this.tick - alert.seenAt <= FRESH_TICKS;
    alert.sure = Math.min(alert.clue, alert.sure + SURE.climb * (watching ? 2 : 1) * this.wits * DT);
    this.settle(alert);
  }

  /** The confusion is over. Whoever worked it out tells the others, and the rest go and look. */
  private comeRound(s: Member, alert: Alert): void {
    alert.dazedUntil = 0;
    this.startCall(s);
    const worth = alert.sure * SURE.shout;
    if (alert.sure < SURE.clear || s.body.knock > 0) return;
    if (this.listeners(s, ALERT.shoutRange).some((o) => (this.alerts.get(o.id)?.clue ?? 0) < worth)) this.shout(s, alert);
  }

  private learn(s: Member, { x, y, z }: Place, at: number, chase: boolean): Alert {
    const old = this.alerts.get(s.id);
    const until = this.tick + (ALERT.search + distance2d(s.body, { x, z }) / PACE) * TICK_RATE;
    const alert: Alert = {
      seenAt: -Infinity,
      shoutAt: 0,
      // Waves are on the attack, and know what they came for.
      sure: s.wave ? 1 : 0,
      clue: s.wave ? 1 : 0,
      dazedUntil: 0,
      echo: null,
      ...old,
      source: null,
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
    for (const o of this.tell(s, alert, ALERT.shoutRange, ALERT.shoutError, SURE.shout)) this.startCall(o);
  }

  private startCall(s: Member): void {
    if (!s.radio || this.calls.has(s.id) || this.tick < (this.quietUntil.get(s.id) ?? 0)) return;
    this.calls.set(s.id, ALERT.callTime * TICK_RATE);
  }

  /** Things got worse, so there is something new to say. */
  callAgain(s: Member): void {
    if (!this.alerts.has(s.id)) return;
    this.quietUntil.delete(s.id);
    this.startCall(s);
  }

  private call(s: Member, alert: Alert): void {
    this.calls.delete(s.id);
    this.quietUntil.set(s.id, this.tick + ALERT.callPause * TICK_RATE);
    this.emit({ k: "radio", id: s.id, sent: true });
    // People who learn it over the radio don't pass it on, or one call would wake the whole map.
    this.tell(s, alert, this.alarm?.radioRange(s.id) ?? ALERT.radioRange, ALERT.radioError, SURE.radio, true);
  }

  private listeners(from: Member, range: number): Member[] {
    return this.soldiers.filter((o) => o !== from && o.team === from.team && canKnow(o) && distance2d(o.body, from.body) <= range);
  }

  /**
   * Pass a place on to everyone in range who knows nothing newer, and returns who learned it. The others get surer of what
   * they know. `share` is how much of it comes across.
   */
  private tell(from: Member, alert: Alert, range: number, error: number, share: number, radio = false): Member[] {
    const all = this.listeners(from, range);
    // Only some of those who hear of it on the radio go there.
    const going = radio ? this.alarm?.answer(from, alert, all) : undefined;
    const told = all.filter((o) => (!going || going.has(o.id)) && (this.alerts.get(o.id)?.at ?? -Infinity) < alert.at);
    for (const o of all) {
      const had = this.alerts.get(o.id);
      const now = told.includes(o) ? this.learn(o, this.guess(alert, error), alert.at, true) : had;
      this.alarm?.told(from.id, o.id, radio);
      if (!now) continue;
      // Told where to look, so there is nothing left to be confused about.
      if (now !== had) now.dazedUntil = 0;
      const agreed = had ? Math.min(SURE.shots, had.clue + SURE.agree) : 0;
      this.hint(now, Math.max(alert.sure * share, agreed));
    }
    return told;
  }

  private guess(p: Place, error: number): Place {
    return this.beside(p, this.offset(), error);
  }

  /** A random way to be wrong, and by how much of the error. */
  private offset(): { way: number; share: number } {
    return { way: this.random() * Math.PI * 2, share: Math.sqrt(this.random()) };
  }

  private beside(p: Place, { way, share }: { way: number; share: number }, error: number): Place {
    const r = share * error;
    const edge = this.map.size / 2 - MARGIN;
    return { x: clamp(p.x + Math.cos(way) * r, -edge, edge), y: p.y, z: clamp(p.z + Math.sin(way) * r, -edge, edge) };
  }
}

/** Only placed enemies work this way, and not with an arm round their neck. Squads share what they see in `ai.ts`. */
const canKnow = (s: Member) => s.zone !== undefined && s.life === Life.Active && s.body.hold !== Grip.Held;
