import { ALERT, type Alert, type Awareness } from "./awareness";
import type { Fleet, Vehicle } from "./fleet";
import { Grip } from "./hold";
import { findSpot, type Job, type Place, ticks, walkTicks } from "./jobs";
import type { GameMap } from "./map";
import { distance2d, headingTo } from "./math";
import type { AlarmRow, PostureRow } from "./protocol";
import { Life } from "./soldier";
import { outranks } from "./temper";
import { VEHICLES } from "./vehicle";
import type { Soldier } from "./world";

/** How a mission's enemies raise the alarm together. Distances in metres, times in seconds. */
export const ALARM = {
  /** Incidents it takes to get to each level. A body, an explosion and a missing guard count once, and a fight again every so often. */
  incidents: [0, 1, 3, 7],
  fight: 6,
  /** However much happens, it takes this long to get from level 2 to 3, so that there is time to slip away. */
  worse: 20,
  /** Without news for this long, each level falls to the one below. */
  calm: [0, 60, 120, 300],
  /** At level 2 the units that came to help leave after this long without news. */
  aid: 60,
  /** Longest that anyone searches without news. After that they keep watch at their posts. */
  search: 120,
  /** Units called in at level 2, one with each call, from at most this far. */
  units: 2,
  reach: 130,
  /** Guards placed this close to each other belong to one unit. */
  together: 12,
  /** How far away a messenger can be sent, how close they have to get, and the time until another goes when one doesn't make it. */
  errand: 160,
  tell: 6,
  resend: 8,
  /** Units this far from the player take a vehicle this close to them, and come at the place from the side at this distance. */
  far: 65,
  vehicle: 40,
  flank: 32,
  /** Everybody aboard, or they leave without the rest. */
  board: 14,
  /** Without news for this long, the level is about to fall. */
  quiet: 10,
  /** How well noises are heard by someone at ease, wary and on alert. Gunfire and explosions wake everybody. */
  hearing: [0.6, 1, 1.35],
} as const;

/** Between two looks at who needs help. */
const EVERY = 15;

export type Level = 0 | 1 | 2 | 3;
/** At ease, wary since something happened, or on alert with the gun up. */
export type Posture = 0 | 1 | 2;

/** What one enemy has heard of the alarm. */
interface News {
  level: Level;
  /** When the last thing happened that they know of. */
  at: number;
}

/** A vehicle on its way round the player. */
interface Trip {
  vehicle: Vehicle;
  men: number[];
  goal: Place;
  /** Where the player was. */
  place: Place;
  leaveAt: number;
  stopping: boolean;
}

const levelOf = (heat: number): Level => (heat >= ALARM.incidents[3] ? 3 : heat >= ALARM.incidents[2] ? 2 : heat >= ALARM.incidents[1] ? 1 : 0);

/**
 * The alert level of the enemies in a co-op mission, from 0 to 3. Each of them only knows what they saw, or what somebody told
 * them, and the level of the mission is the highest that anyone alive knows of. At 1 only those close by deal with it. At 2 one or
 * two other units come to help and the rest are on alert. At 3 everyone comes, and stays on alert for good.
 */
export class Alarm {
  readonly jobs = new Map<number, Job>();
  private readonly news = new Map<number, News>();
  /** Those who know that it went all the way up. */
  private readonly roused = new Set<number>();
  private readonly units = new Map<number, number>();
  /** Units called in to help. */
  private readonly aiding = new Set<number>();
  private readonly helpers = new Set<number>();
  private readonly trips: Trip[] = [];
  private readonly seatOf = new Map<number, number>();
  /** The highest level each unit has sent a messenger about, and when they may send another. */
  private readonly sent = new Map<number, { level: Level; nextAt: number }>();
  private heat = 0;
  /** Since when it is this bad: level 2 or more. */
  private badSince: number | null = null;
  private fightAt = -Infinity;
  private blastAt = -Infinity;
  private tick = 0;

  constructor(
    private readonly soldiers: readonly Soldier[],
    private readonly fleet: Fleet,
    private readonly awareness: Awareness,
    private readonly map: GameMap,
    private readonly isOpen: (x: number, z: number) => boolean,
    /** Behind a gun or in a hold. */
    private readonly isBusy: (id: number) => boolean,
  ) {
    const placed = soldiers.filter((s) => s.temper && s.zone);
    for (const s of placed) {
      if (this.units.has(s.id)) continue;
      // Everyone within reach of someone who already belongs to it.
      const unit = [s];
      this.units.set(s.id, s.id);
      for (const mate of unit) {
        for (const o of placed) {
          if (this.units.has(o.id) || distance2d(o.zone!, mate.zone!) > ALARM.together) continue;
          this.units.set(o.id, s.id);
          unit.push(o);
        }
      }
    }
    awareness.alarm = this;
  }

  // -- What everyone knows -----------------------------------------------------------

  get level(): Level {
    return Math.max(0, ...[...this.news.values()].map((n) => n.level)) as Level;
  }

  levelFor(id: number): Level {
    return this.news.get(id)?.level ?? 0;
  }

  posture(id: number): Posture {
    const level = this.levelFor(id);
    return level >= 2 || this.roused.has(id) ? 2 : level === 1 ? 1 : 0;
  }

  hearing(id: number): number {
    return ALARM.hearing[this.posture(id)];
  }

  /** Everyone who isn't at ease. */
  postures(): PostureRow[] {
    return this.soldiers.flatMap((s) => {
      const posture = s.life === Life.Active ? this.posture(s.id) : 0;
      return posture === 0 ? [] : [[s.id, posture] as PostureRow];
    });
  }

  row(): AlarmRow {
    const last = Math.max(-Infinity, ...[...this.news.values()].map((n) => n.at));
    return [this.level, this.tick - last > ticks(ALARM.quiet) ? 1 : 0];
  }

  /** Whether someone goes on searching, however long it has been. */
  keepsSearching(id: number): boolean {
    const n = this.news.get(id);
    return this.jobs.has(id) || (n !== undefined && n.level >= 2 && this.tick - n.at < ticks(ALARM.search));
  }

  // -- Incidents -----------------------------------------------------------------------

  /** `s` sees a player, or hears or feels shots. However many notice, it is one fight. */
  fight(s: { id: number }): void {
    const counts = this.tick - this.fightAt >= ticks(ALARM.fight);
    if (counts) this.fightAt = this.tick;
    this.witness(s.id, counts);
  }

  blast(s: { id: number }): void {
    const counts = this.blastAt !== this.tick;
    this.blastAt = this.tick;
    this.witness(s.id, counts);
  }

  /** `s` found a body, or misses someone. */
  incident(s: { id: number }): void {
    this.witness(s.id, true);
  }

  /** Someone on alert heard something. It keeps an alarm going, but only makes it worse when there was none. */
  noise(s: { id: number }): void {
    if (this.levelFor(s.id) > 0) this.witness(s.id, false);
    else this.fight(s);
  }

  private witness(id: number, counts: boolean): void {
    if (counts) this.heat++;
    const { incidents, worse } = ALARM;
    if (this.heat >= incidents[2]) this.badSince ??= this.tick;
    if (this.badSince !== null && this.level < 3 && this.tick - this.badSince < ticks(worse)) this.heat = Math.min(this.heat, incidents[3] - 1);
    const before = this.levelFor(id);
    this.hear(id, { level: Math.max(before, levelOf(this.heat), 1) as Level, at: this.tick });
    if (this.levelFor(id) > before) this.yell(id);
  }

  /** Takes over whatever is worse or newer. */
  private hear(id: number, { level, at }: News): void {
    const n = this.news.get(id);
    if (!n) this.news.set(id, { level, at });
    else Object.assign(n, { level: Math.max(n.level, level), at: Math.max(n.at, at) });
    if (level === 3) this.roused.add(id);
  }

  /** Everyone in earshot hears how bad it is, and whoever has a radio passes it on. */
  yell(id: number): void {
    const s = this.soldiers[id];
    for (const o of this.soldiers) {
      if (o === s || !this.isListening(o) || distance2d(o.body, s.body) > ALERT.shoutRange) continue;
      this.told(id, o.id, false);
    }
    this.urge(id);
  }

  /** Someone passed on what they know. Nobody repeats on the radio what they heard on it. */
  told(from: number, to: number, radio: boolean): void {
    const n = this.news.get(from);
    if (!n) return;
    const before = this.levelFor(to);
    this.hear(to, n);
    if (!radio && this.levelFor(to) > before) this.urge(to);
  }

  private urge(id: number): void {
    if (this.levelFor(id) >= 2) this.awareness.callAgain(this.soldiers[id]);
  }

  private isListening(s: Soldier): boolean {
    return s.temper !== undefined && s.life === Life.Active && s.body.hold !== Grip.Held;
  }

  // -- Calling for help -----------------------------------------------------------------

  /** How far a call carries. From level 2 on it is passed along to every post. */
  radioRange(id: number): number {
    return this.levelFor(id) >= 2 ? Infinity : ALERT.radioRange;
  }

  /** A call went out. Returns who goes there, of all who heard it. The rest only know that something is up. */
  answer(by: { id: number }, alert: Readonly<Alert>, heard: readonly { id: number }[]): ReadonlySet<number> {
    const level = this.levelFor(by.id);
    const going = new Set(heard.filter((o) => this.awareness.about(o.id)?.chase).map((o) => o.id));
    if (level < 2) return going;
    const free = heard.map((o) => this.soldiers[o.id]).filter((s) => !going.has(s.id) && this.isFree(s));
    if (level === 2) {
      if (this.aiding.size < ALARM.units) for (const s of this.nearestUnit(free, alert)) going.add(s.id);
      return going;
    }
    const driving = this.sendVehicles(by, alert, free);
    for (const s of free) if (!driving.has(s.id)) going.add(s.id);
    return going;
  }

  private isFree(s: Soldier): boolean {
    return this.isListening(s) && !this.isBusy(s.id) && !this.jobs.has(s.id);
  }

  private isHunting(s: Soldier): boolean {
    return this.awareness.about(s.id)?.chase === true;
  }

  /** The closest unit that has nothing to do with it yet, without one of them, who minds their post. */
  private nearestUnit(free: readonly Soldier[], place: Place): Soldier[] {
    const units = new Map<number, Soldier[]>();
    for (const s of free) {
      const unit = this.units.get(s.id)!;
      if (this.aiding.has(unit) || this.soldiers.some((o) => this.units.get(o.id) === unit && o.life === Life.Active && this.isHunting(o))) continue;
      units.set(unit, [...(units.get(unit) ?? []), s]);
    }
    const far = (men: readonly Soldier[]) => Math.min(...men.map((s) => distance2d(s.body, place)));
    const best = [...units.values()].filter((men) => far(men) < ALARM.reach).sort((a, b) => far(a) - far(b))[0];
    return best ? this.enlist(best) : [];
  }

  private enlist(unit: readonly Soldier[]): Soldier[] {
    const last = unit.reduce((a, s) => (outranks(a.temper!, s.temper!) ? s : a));
    const men = unit.length > 1 ? unit.filter((s) => s !== last) : [...unit];
    this.aiding.add(this.units.get(last.id)!);
    for (const s of men) this.helpers.add(s.id);
    return men;
  }

  // -- Time -------------------------------------------------------------------------------

  step(tick: number): void {
    this.tick = tick;
    for (const [id, n] of this.news) {
      if (this.soldiers[id].life !== Life.Active) this.news.delete(id);
      else if (tick - n.at >= ticks(ALARM.calm[n.level])) this.relax(id, n);
    }
    // What nobody alive knows of never happened, and an alarm that fell needs new incidents to rise again.
    const { level } = this;
    if (level < levelOf(this.heat)) this.heat = ALARM.incidents[level];
    if (level < 2) {
      this.aiding.clear();
      this.sent.clear();
      this.badSince = null;
    }
    for (const id of this.helpers) if (!this.stillHelps(id)) this.helpers.delete(id);
    this.stepRunners();
    this.stepTrips();
    if (level >= 2 && tick % EVERY === 0) this.sendRunners();
  }

  private relax(id: number, n: News): void {
    if (n.level <= 1) this.news.delete(id);
    else Object.assign(n, { level: n.level - 1, at: this.tick });
  }

  /** At level 2 those who came to help go home first. */
  private stillHelps(id: number): boolean {
    const n = this.news.get(id);
    if (!n || n.level < 2) return false;
    if (n.level === 3 || this.tick - n.at < ticks(ALARM.aid)) return true;
    this.awareness.drop(id);
    return false;
  }

  // -- Messengers ---------------------------------------------------------------------------

  /** A unit without a living radio operator has someone run to the next one. */
  private sendRunners(): void {
    const hunters = this.soldiers.filter((s) => this.isListening(s) && this.isHunting(s) && !this.isBusy(s.id) && this.levelFor(s.id) >= 2 && !this.jobs.has(s.id));
    for (const unit of new Set(hunters.map((s) => this.units.get(s.id)!))) {
      const men = hunters.filter((s) => this.units.get(s.id) === unit);
      const leader = men.reduce((a, s) => (outranks(s.temper!, a.temper!) ? s : a));
      const level = this.levelFor(leader.id);
      const sent = this.sent.get(unit);
      if (sent && (sent.level >= level || this.tick < sent.nextAt)) continue;
      if (this.soldiers.some((s) => s.radio && this.isListening(s) && distance2d(s.body, leader.body) < ALERT.shoutRange)) continue;
      if ([...this.jobs].some(([id, job]) => job.kind === "run" && this.units.get(id) === unit)) continue;
      const { x, y, z } = this.awareness.about(leader.id)!;
      const others = men.filter((s) => s !== leader && !this.awareness.watching(s.id));
      // Whoever is furthest from the player gets away best. The last one left has to go themselves.
      const man = others.reduce<Soldier | null>((a, s) => (!a || distance2d(s.body, { x, z }) > distance2d(a.body, { x, z }) ? s : a), null)
        ?? (men.length === 1 && !this.awareness.watching(leader.id) ? leader : null);
      const to = man && this.nearestUnaware(man, level);
      if (!man || !to) continue;
      if (man !== leader) this.jobs.set(leader.id, { kind: "send", stage: 0, x: to.body.x, y, z: to.body.z, other: man.id, until: this.tick + ticks(1.8) });
      this.jobs.set(man.id, { kind: "run", stage: 0, x: to.body.x, y: to.body.y, z: to.body.z, other: to.id, until: this.tick + walkTicks(distance2d(man.body, to.body), 2) });
      this.sent.set(unit, { level: sent?.level ?? 0, nextAt: this.tick + ticks(ALARM.resend) });
    }
  }

  private nearestUnaware(from: Soldier, level: Level): Soldier | null {
    let best: Soldier | null = null;
    for (const s of this.soldiers) {
      if (!this.isListening(s) || this.units.get(s.id) === this.units.get(from.id) || this.isHunting(s) || this.levelFor(s.id) >= level) continue;
      if (distance2d(s.body, from.body) < (best ? distance2d(best.body, from.body) : ALARM.errand)) best = s;
    }
    return best;
  }

  private stepRunners(): void {
    for (const [id, job] of this.jobs) {
      const s = this.soldiers[id];
      if (job.kind === "flank") continue;
      if (this.tick >= job.until || !this.isListening(s)) this.jobs.delete(id);
      else if (job.kind === "run") {
        const to = this.soldiers[job.other!];
        if (!this.isListening(to)) this.jobs.delete(id);
        else if (distance2d(s.body, to.body) < ALARM.tell && Math.abs(s.body.y - to.body.y) < 3) this.deliver(s, to);
        else Object.assign(job, { x: to.body.x, y: this.map.level ? to.body.y : undefined, z: to.body.z });
      }
    }
  }

  /** The whole unit hears it. Whoever has a radio there calls the others, and the rest come along. */
  private deliver(s: Soldier, to: Soldier): void {
    this.jobs.delete(s.id);
    const unit = this.units.get(to.id)!;
    this.sent.set(this.units.get(s.id)!, { level: this.levelFor(s.id), nextAt: this.tick });
    const place = this.awareness.about(s.id);
    const men = this.soldiers.filter((o) => this.units.get(o.id) === unit && this.isListening(o) && distance2d(o.body, to.body) < ALERT.shoutRange);
    const free = men.filter((o) => !this.isBusy(o.id) && !this.jobs.has(o.id));
    if (place && free.length > 0 && !this.aiding.has(unit)) for (const o of this.enlist(free)) this.awareness.inform(o, place);
    // The operator knows where it is too, wherever they stay.
    const operator = men.find((o) => o.radio);
    if (place && operator) this.awareness.inform(operator, place);
    for (const o of men) this.told(s.id, o.id, false);
  }

  // -- Vehicles --------------------------------------------------------------------------------

  /** Units far away get into vehicles close to them, to come at the player from the side. Returns who does. */
  private sendVehicles(by: { id: number }, alert: Readonly<Alert>, free: readonly Soldier[]): Set<number> {
    const away = free.filter((s) => distance2d(s.body, alert) > ALARM.far);
    const gone = new Set<number>();
    for (const v of this.fleet.vehicles) {
      if (away.length === 0 || distance2d(v.state, alert) < ALARM.far || this.trips.some((t) => t.vehicle === v)) continue;
      const team = away[0].team;
      if (v.team !== team || !this.fleet.isOpenTo(v, team)) continue;
      const aboard = v.seats.flatMap((id) => (id === null ? [] : [id]));
      // Those who came with it take it, and otherwise whoever is closest.
      const crew = this.soldiers.filter((s) => s.crew === v.id && s.life === Life.Active);
      if (aboard.some((id) => !away.includes(this.soldiers[id]))) continue;
      const near = away.filter((s) => !gone.has(s.id) && !v.seats.includes(s.id) && this.fleet.rideOf(s.id) === null && (s.crew === undefined || s.crew === v.id) && distance2d(s.body, v.state) < ALARM.vehicle)
        .sort((a, b) => distance2d(a.body, v.state) - distance2d(b.body, v.state));
      if (crew.length > 0 && !crew.some((s) => aboard.includes(s.id) || near.includes(s))) continue;
      const seats = VEHICLES[v.kind].seats.map((_, i) => v.seats[i] ?? near.shift()?.id ?? null);
      if (seats[0] === null) continue;
      const men = seats.flatMap((id) => (id === null ? [] : [id]));
      const goal = this.sideOf(alert, this.soldiers[by.id].body, v.state);
      const until = this.tick + ticks(ALARM.board + 25 + distance2d(v.state, goal) / 2.5);
      seats.forEach((id, seat) => {
        if (id === null) return;
        gone.add(id);
        this.jobs.set(id, { kind: "flank", stage: 0, x: v.state.x, y: v.state.y, z: v.state.z, other: v.id, until });
        this.seatOf.set(id, seat);
      });
      this.trips.push({ vehicle: v, men, goal, place: { x: alert.x, y: alert.y, z: alert.z }, leaveAt: this.tick + ticks(ALARM.board), stopping: false });
    }
    return gone;
  }

  /** A place beside the player, seen from those who fight them, on the side that is closer to the vehicle. */
  private sideOf(place: Place, friends: Place, from: Place): Place {
    const way = headingTo(friends, place);
    const spots = [1, -1].map((k) => findSpot(this.map, this.isOpen, { x: place.x, y: place.y, z: place.z }, way + k * 1.7, ALARM.flank)).filter((p) => p !== null);
    return spots.sort((a, b) => distance2d(a, from) - distance2d(b, from))[0] ?? { x: place.x, y: place.y, z: place.z };
  }

  private stepTrips(): void {
    for (const trip of [...this.trips]) {
      const { vehicle: v, goal } = trip;
      trip.men = trip.men.filter((id) => this.jobs.has(id) && this.isListening(this.soldiers[id]));
      const jobs = trip.men.map((id) => this.jobs.get(id)!);
      const driver = v.seats[0];
      const rolling = jobs.some((j) => j.stage === 1);
      const over = trip.men.length === 0 || !this.fleet.isOpenTo(v, this.soldiers[trip.men[0]].team) || jobs.some((j) => this.tick >= j.until);
      const speed = Math.hypot(v.state.v.x, v.state.v.z);
      if (over || (rolling && (driver === null || !trip.men.includes(driver)))) {
        this.endTrip(trip);
        continue;
      }
      if (!rolling) {
        for (const id of trip.men) if (this.fleet.rideOf(id) === null) this.fleet.boardById(this.soldiers[id], v.id, this.seatOf.get(id)!);
        const all = trip.men.every((id) => v.seats.includes(id));
        if (!all && this.tick < trip.leaveAt) continue;
        if (v.seats[0] === null) {
          this.endTrip(trip);
          continue;
        }
        for (const id of trip.men) if (!v.seats.includes(id)) this.release(id, trip.place);
        for (const id of trip.men) if (this.jobs.has(id)) Object.assign(this.jobs.get(id)!, { stage: 1, x: goal.x, y: goal.y, z: goal.z });
        v.rest = 0;
        continue;
      }
      // Under fire, or with the player in sight, they get out where they are.
      if (!trip.stopping && trip.men.some((id) => this.isHunting(this.soldiers[id]))) {
        trip.stopping = true;
        for (const j of jobs) Object.assign(j, { x: v.state.x, y: v.state.y, z: v.state.z });
      }
      const there = distance2d(v.state, goal) < 7 || trip.stopping;
      if ((there && speed < 1.5) || (v.rest > ticks(8) && speed < 1)) this.endTrip(trip);
    }
  }

  private endTrip(trip: Trip): void {
    this.trips.splice(this.trips.indexOf(trip), 1);
    for (const id of trip.men) {
      if (trip.vehicle.seats.includes(id)) this.fleet.eject(this.soldiers[id]);
      this.release(id, trip.place);
    }
  }

  /** The rest of the way on foot. */
  private release(id: number, place: Place): void {
    this.jobs.delete(id);
    this.seatOf.delete(id);
    this.awareness.inform(this.soldiers[id], place);
  }
}
