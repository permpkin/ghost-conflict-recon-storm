import { ALERT, type Awareness } from "./awareness";
import { type Job, type Place, ticks, walkTicks } from "./jobs";
import { type GameMap, hasLineOfSight } from "./map";
import { angleDelta, distance2d, headingTo, seededRandom } from "./math";
import { eyePosition, Life, Stance } from "./soldier";
import { inFoliage, STEALTH } from "./stealth";
import { outranks } from "./temper";
import type { Soldier } from "./world";

/** How enemies find out that something is wrong without seeing a player. Distances in metres, times in seconds. */
export const VIGIL = {
  /** A body in the open is seen from this far in clear air, and this far to the side, in radians. Foliage hides it like anyone lying in it. */
  sight: 28,
  view: 1.15,
  /** Crouching over the body. After that everyone within a shout searches around it. */
  inspect: 2.6,
  /** Between two rounds of radio calls to every post, usually and on edge, and how long one takes. */
  every: [70, 110],
  everyOnEdge: 40,
  call: 3,
  /** Someone dead for less than this may just be slow to answer. */
  silent: 12,
  /** Looking around where the missing one should be. */
  check: 5,
  /** How long everybody stays on edge after an alarm, or when someone is missing. */
  edge: 90,
} as const;

/** Ticks between looks around. */
const EVERY = 10;

/**
 * What tells placed enemies in co-op that the squad is about: bodies, and comrades who don't answer the radio.
 * It also keeps who is on edge after an alarm. It lives on the server like `Awareness`.
 */
export class Vigil {
  readonly jobs = new Map<number, Job>();
  /** Bodies that were found, or that lay where a search has been. */
  private readonly known = new Set<number>();
  /** Those whose silence was looked into. */
  private readonly missed = new Set<number>();
  private readonly fellAt = new Map<number, number>();
  private readonly edgeUntil = new Map<number, number>();
  private readonly random: () => number;
  private nextCall: number;
  private tick = 0;

  constructor(
    private readonly soldiers: readonly Soldier[],
    private readonly awareness: Awareness,
    private readonly map: GameMap,
    private readonly who: {
      /** Not free to move about, such as in a vehicle or behind a gun. */
      isBusy(id: number): boolean;
      isAsleep(id: number): boolean;
    },
    start: number,
  ) {
    // Their own dice, so that nothing else in a round depends on what goes on here.
    this.random = seededRandom(Math.round((soldiers.find((s) => s.temper)?.temper!.worth ?? 0) * 1000) + 7);
    this.nextCall = start + this.pause();
  }

  private pause(): number {
    const [least, most] = VIGIL.every;
    return ticks(least + this.random() * (most - least));
  }

  isOnEdge(id: number): boolean {
    return this.tick < (this.edgeUntil.get(id) ?? 0);
  }

  onEdge(): number[] {
    return [...this.edgeUntil.keys()].filter((id) => this.isOnEdge(id) && this.soldiers[id].life === Life.Active);
  }

  step(tick: number): void {
    this.tick = tick;
    for (const [id, job] of this.jobs) {
      // No noise matters more than a dead comrade.
      if (job.kind === "inspect" && this.awareness.about(id)?.chase === false) this.awareness.drop(id);
      if (!this.isCalm(this.soldiers[id])) this.jobs.delete(id);
      else if (!this.carryOn(this.soldiers[id], job)) this.jobs.delete(id);
    }
    if (tick % EVERY !== 0) return;
    for (const s of this.soldiers) if (s.temper && s.life === Life.Dead && !this.fellAt.has(s.id)) this.fellAt.set(s.id, tick);
    this.lookForBodies();
    if (tick >= this.nextCall) this.callRound();
  }

  /** A search is over. What lay around there has been seen, and everybody within reach stays on edge. */
  cleared(by: number): void {
    const { body } = this.soldiers[by];
    for (const s of this.soldiers) if (s.life === Life.Dead && distance2d(s.body, body) < ALERT.shoutRange) this.known.add(s.id);
    this.warn(this.soldiers[by]);
  }

  private isCalm(s: Soldier): boolean {
    return s.temper !== undefined && s.life === Life.Active && !this.who.isBusy(s.id) && !this.awareness.about(s.id);
  }

  /** Puts people on edge: those in earshot, or everyone the radio reaches if somebody there has one. */
  private warn(from: Soldier): void {
    const near = (s: Soldier, reach: number) => s.temper !== undefined && s.life === Life.Active && distance2d(s.body, from.body) <= reach;
    const radio = this.soldiers.some((s) => s.radio && near(s, ALERT.shoutRange));
    for (const s of this.soldiers) if (near(s, radio ? ALERT.radioRange : ALERT.shoutRange)) this.edgeUntil.set(s.id, this.tick + ticks(VIGIL.edge));
  }

  /** One tick of a job. Returns false when it is done. */
  private carryOn(s: Soldier, job: Job): boolean {
    const over = this.tick >= job.until;
    const near = distance2d(s.body, job);
    if (job.kind === "inspect") {
      const body = this.soldiers[job.other!];
      if (body.life !== Life.Dead || body.gone) return false;
      if (job.stage === 0 && near < 1.3) this.arrive(job, VIGIL.inspect);
      else if (over) this.raise(s, body);
      return !over || job.stage === 1;
    }
    if (job.kind === "check") {
      if (job.stage === 0 && (near < 2 || over)) this.arrive(job, VIGIL.check);
      // They tell whoever sent them, who passes it on.
      else if (over) this.warn(this.soldiers.find((o) => o.radio && o.life === Life.Active && distance2d(o.body, s.body) < ALERT.radioRange) ?? s);
      return this.tick < job.until;
    }
    return !over;
  }

  private arrive(job: Job, stay: number): void {
    Object.assign(job, { stage: 1, until: this.tick + ticks(stay) });
  }

  // -- Bodies -------------------------------------------------------------------

  private lookForBodies(): void {
    const bodies = this.soldiers.filter((s) => s.temper && s.life === Life.Dead && !s.gone && !this.known.has(s.id));
    if (bodies.length === 0) return;
    for (const s of this.soldiers) {
      if (s.temper === undefined || s.life !== Life.Active || this.who.isBusy(s.id) || this.who.isAsleep(s.id) || this.jobs.get(s.id)?.kind === "inspect") continue;
      const found = bodies.find((o) => !this.known.has(o.id) && this.sees(s, o));
      if (!found) continue;
      this.known.add(found.id);
      // Whoever is hunting already has worse to worry about.
      if (this.awareness.about(s.id)?.chase) continue;
      this.awareness.drop(s.id);
      const { x, y, z } = found.body;
      this.jobs.set(s.id, { kind: "inspect", stage: 0, x, y: this.map.level ? y : undefined, z, other: found.id, until: this.tick + walkTicks(distance2d(s.body, found.body), 2) });
    }
  }

  private sees(s: Soldier, { body }: Soldier): boolean {
    const d = distance2d(s.body, body);
    const near = d <= STEALTH.reveal;
    if (d > VIGIL.sight * this.map.sight) return false;
    if (!near && (Math.abs(angleDelta(s.body.yaw, headingTo(s.body, body))) > VIGIL.view || inFoliage(this.map, body, Stance.Prone))) return false;
    return hasLineOfSight(this.map, eyePosition(s.body), { x: body.x, y: body.y + 0.35, z: body.z });
  }

  /** They are dead, so whoever did it can't be far. The search that follows works like any other. */
  private raise(s: Soldier, dead: Soldier): void {
    const { x, y, z } = dead.body;
    this.warn(s);
    this.jobs.delete(s.id);
    for (const o of this.soldiers) if (o.temper && o.life === Life.Active && distance2d(o.body, s.body) <= ALERT.shoutRange) this.awareness.inform(o, { x, y, z });
  }

  // -- Radio calls ----------------------------------------------------------------

  /** Someone with a radio asks every post in reach to answer. When one doesn't, the closest of the others goes to look. */
  private callRound(): void {
    const calm = this.soldiers.filter((s) => this.isCalm(s) && !this.who.isAsleep(s.id) && s.crew === undefined && !this.jobs.has(s.id));
    this.nextCall = this.tick + (calm.some((s) => this.isOnEdge(s.id)) ? ticks(VIGIL.everyOnEdge) : this.pause());
    const callers: Soldier[] = [];
    for (const by of calm.filter((s) => s.radio)) {
      // One voice on the air is enough.
      if (callers.some((o) => distance2d(o.body, by.body) < ALERT.radioRange)) continue;
      callers.push(by);
      const { x, y, z } = by.body;
      this.jobs.set(by.id, { kind: "call", stage: 0, x, y, z, other: null, until: this.tick + ticks(VIGIL.call) });
      const silent = this.soldiers.find((s) =>
        s.zone && s.temper && s.life === Life.Dead && !this.known.has(s.id) && !this.missed.has(s.id)
        && this.tick - this.fellAt.get(s.id)! > ticks(VIGIL.silent) && distance2d(s.zone, by.body) < ALERT.radioRange);
      if (!silent) continue;
      this.missed.add(silent.id);
      const post: Place = silent.zone!;
      const others = calm.filter((s) => s !== by && !this.jobs.has(s.id) && distance2d(s.body, post) < ALERT.radioRange);
      // The least important of those close by. Leaders stay where they are.
      const near = Math.min(...others.map((s) => distance2d(s.body, post)));
      const man = others.filter((s) => distance2d(s.body, post) < near + 8).reduce<Soldier | null>((a, s) => (!a || outranks(a.temper!, s.temper!) ? s : a), null) ?? by;
      this.jobs.set(man.id, { kind: "check", stage: 0, x: post.x, y: this.map.level ? post.y : undefined, z: post.z, other: silent.id, until: this.tick + walkTicks(distance2d(man.body, post), 1.5) });
    }
  }
}
