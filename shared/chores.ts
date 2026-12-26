import type { Awareness } from "./awareness";
import { Dive, DIVE_SPEED } from "./dive";
import type { Fleet, Vehicle } from "./fleet";
import { Grip } from "./hold";
import { isKnockedDown } from "./impact";
import { findSpot, type Job, type JobKind, type Place, ticks, walkTicks } from "./jobs";
import { type GameMap, type Site, standingHeight, terrainHeight } from "./map";
import { distance2d, seededRandom } from "./math";
import { type CargoRow, round } from "./protocol";
import { DT, Life, Stance } from "./soldier";
import { isDark } from "./sun";
import { outranks } from "./temper";
import { outline, VEHICLES } from "./vehicle";
import type { Soldier } from "./world";

/** What enemies do while nothing is going on. Distances in metres, times in seconds. */
export const CHORES = {
  /** From one errand somebody is sent on to the next, over the whole map, and how many go on at once. */
  every: [25, 60],
  most: 2,
  /** Whoever gives an errand has them this close, and takes this long to explain it. */
  talk: 14,
  explain: 2.2,
  /** Time between two visits to a toilet, how far they walk for it, and how long it takes. */
  relief: [60, 300],
  toilet: 60,
  relieve: 8,
  /** Boxes in each place with enemies, and how far one is carried. */
  boxes: 2,
  haul: 35,
  /** Between two ways to pass the time, for each of them, and how long a chat, a cigarette and a nap take. */
  idle: [40, 150],
  chat: [14, 26],
  smoke: 15,
  doze: [35, 70],
  /** People this close have a chat, standing this far apart. Nobody nods off with others around, and a nap ends when somebody comes by. */
  company: 9,
  apart: 1.3,
  nudge: 3.5,
  scold: 1.6,
  /** Share of quiet moments that end in a nap, by day and in the dark. */
  sleepy: 0.15,
  sleepyInTheDark: 0.45,
  /** To a vehicle, and at least this far with it. */
  vehicle: 60,
  drive: 40,
  /** Bodies this close to whoever called off a search are cleared away, to a place no further than this. */
  bodies: 45,
  dump: 70,
  /** How far behind someone the body they drag lies. */
  drag: 0.95,
  /** Seconds before a friend's vehicle would hit them that people jump aside. */
  warning: 0.9,
  /** Shouting at the driver afterwards. */
  rage: 2.6,
  /** Someone who just did that only steps aside the next time. */
  temper: 40,
} as const;

/** Near enough to pick something up or put it down. */
const REACH = 1.2;
const ERRANDS: readonly JobKind[] = ["fetch", "drive"];

interface Box extends Place {
  y: number;
  carrier: number | null;
}

/** Errands, breaks and cleaning up, for placed enemies who know of nobody. It lives on the server like `Awareness`. */
export class Chores {
  readonly jobs = new Map<number, Job>();
  readonly boxes: Box[] = [];
  /** Errands that begin once they have been explained. */
  private readonly plans = new Map<number, Job>();
  private readonly ragedAt = new Map<number, number>();
  /** What each errand ends with, by soldier: the way to bring something. */
  private readonly goals = new Map<number, Place>();
  private readonly nextRelief = new Map<number, number>();
  private readonly nextIdle = new Map<number, number>();
  /** Bodies to clear away, and where to. */
  private readonly bodies = new Map<number, Place>();
  private readonly placed = new Map<Place, number>();
  private readonly random: () => number;
  private nextErrand: number;
  private tick = 0;

  constructor(
    private readonly soldiers: readonly Soldier[],
    private readonly fleet: Fleet,
    private readonly awareness: Awareness,
    private readonly map: GameMap,
    private readonly isOpen: (x: number, z: number) => boolean,
    /** Something is wrong, or they were told to look into it. */
    private readonly vigil: { isOnEdge(id: number): boolean; readonly jobs: ReadonlyMap<number, Job> },
    start: number,
  ) {
    // Their own dice, so that nothing else in a round depends on what goes on here.
    const first = soldiers.find((s) => s.temper);
    this.random = seededRandom(Math.round((first?.temper!.aggression ?? 0) * 1000 + (first?.temper!.worth ?? 0) * 10) + 1);
    this.nextErrand = start + this.within(CHORES.every) / 2;
    for (const s of soldiers) if (s.temper) this.nextRelief.set(s.id, start + this.within(CHORES.relief));
    const middles = map.zones.length > 0 ? map.zones : map.guards.filter((_, i) => i % 4 === 0).map((g) => ({ ...g, radius: 6 }));
    for (const { radius, ...middle } of middles) {
      for (let i = 0; i < CHORES.boxes; i++) {
        const at = this.spot(middle, radius * 0.8);
        if (at) this.boxes.push({ x: at.x, y: terrainHeight(map, at.x, at.z, at.y), z: at.z, carrier: null });
      }
    }
    for (const s of soldiers) if (s.temper) this.nextIdle.set(s.id, start + this.within(CHORES.idle));
  }

  private within([least, most]: readonly [number, number]): number {
    return ticks(least + this.random() * (most - least));
  }

  private spot(middle: Place, radius: number): Place | null {
    return findSpot(this.map, this.isOpen, { x: middle.x, y: middle.y, z: middle.z }, this.random() * Math.PI * 2, radius * (0.4 + 0.6 * this.random()));
  }

  step(tick: number): void {
    this.tick = tick;
    this.dodgeCars();
    for (const [id, job] of this.jobs) {
      const s = this.soldiers[id];
      const plan = this.plans.get(id);
      if (plan && tick >= job.until && this.isCalm(s)) {
        this.plans.delete(id);
        this.jobs.set(id, plan);
      } else if (!this.isCalm(s) || tick >= job.until || !this.carryOn(s, job)) this.stop(id);
    }
    if (tick % 15 !== 0) return;
    this.clearBodies();
    this.visitToilets();
    this.passTime();
    this.wakeUp();
    if (tick < this.nextErrand) return;
    this.nextErrand = tick + this.within(CHORES.every);
    if ([...this.jobs.values()].filter((j) => ERRANDS.includes(j.kind)).length < CHORES.most) this.sendSomeone();
  }

  cargoRows(): CargoRow[] {
    return this.boxes.map(({ x, y, z, carrier }, id) => [id, round(x, 2), round(y, 2), round(z, 2), carrier]);
  }

  /** On their feet with nothing to worry about. */
  private isCalm(s: Soldier): boolean {
    return s.temper !== undefined && s.life === Life.Active && s.body.hold === Grip.None && !isKnockedDown(s.body) && !this.awareness.about(s.id) && !this.vigil.jobs.has(s.id);
  }

  /** Free to be sent somewhere. Crews and patrols have a job already. */
  private isFree(s: Soldier): boolean {
    return this.isCalm(s) && s.crew === undefined && !this.jobs.has(s.id) && !this.fleet.rideOf(s.id);
  }

  /** With time for errands and breaks as well. */
  private isIdle(s: Soldier): boolean {
    return this.isFree(s) && !this.vigil.isOnEdge(s.id);
  }

  private stop(id: number): void {
    const job = this.jobs.get(id);
    this.jobs.delete(id);
    this.plans.delete(id);
    this.goals.delete(id);
    if (job?.kind === "drive") this.fleet.eject(this.soldiers[id]);
    const box = this.boxes.find((b) => b.carrier === id);
    if (!box) return;
    const { x, y, z } = this.soldiers[id].body;
    Object.assign(box, { x, y: terrainHeight(this.map, x, z, y), z, carrier: null });
  }

  /** One tick of a job. Returns false when it is done. */
  private carryOn(s: Soldier, job: Job): boolean {
    const near = distance2d(s.body, job);
    switch (job.kind) {
      case "chat":
      case "smoke":
      case "doze":
        if (this.vigil.isOnEdge(s.id)) return false;
        if (job.kind !== "chat") return true;
        // The other one has left, or is needed elsewhere.
        if (this.jobs.get(job.other!)?.kind !== "chat") return false;
        Object.assign(job, { x: this.soldiers[job.other!].body.x, z: this.soldiers[job.other!].body.z });
        job.stage = near < CHORES.apart + 0.3 ? 1 : 0;
        return true;
      case "relieve":
        if (job.stage === 0 && near < 0.9) this.arrive(s.id, job, null, CHORES.relieve);
        return true;
      case "fetch": {
        const box = this.boxes[job.other!];
        if (job.stage === 0) {
          if (box.carrier !== null) return false;
          if (near > REACH) return true;
          box.carrier = s.id;
          this.arrive(s.id, job, this.goals.get(s.id)!);
          return true;
        }
        Object.assign(box, { x: s.body.x, y: s.body.y, z: s.body.z });
        return near > REACH;
      }
      case "drag": {
        const body = this.soldiers[job.other!];
        // Somebody of a later wave took the place, or the body is gone for another reason.
        if (body.life !== Life.Dead || body.gone) return false;
        if (job.stage === 0) {
          if (near < REACH) this.arrive(s.id, job, this.goals.get(s.id)!);
          return true;
        }
        this.pull(s, body);
        if (near > REACH) return true;
        this.bodies.delete(body.id);
        return false;
      }
      case "drive": {
        const v = this.fleet.vehicles[job.other!];
        const aboard = v.seats[0] === s.id;
        if (!this.fleet.isOpenTo(v, s.team) || (job.stage === 1 && !aboard)) return false;
        if (job.stage === 0) {
          if (v.seats.some((id) => id !== null)) return false;
          Object.assign(job, { x: v.state.x, y: v.state.y, z: v.state.z });
          this.fleet.boardById(s, v.id, 0);
          if (this.fleet.rideOf(s.id)) this.arrive(s.id, job, this.goals.get(s.id)!);
          return true;
        }
        const speed = Math.hypot(v.state.v.x, v.state.v.z);
        // Close by will do where there is no way to the very spot.
        return (distance2d(v.state, job) > 6 && v.rest < ticks(8)) || speed > 1;
      }
      default:
        return true;
    }
  }

  /** They got to what they were sent for. Next they stay a while, or bring it somewhere. */
  private arrive(id: number, job: Job, to: Place | null, stay = 0): void {
    job.stage = 1;
    const way = to ? distance2d(this.soldiers[id].body, to) : 0;
    job.until = this.tick + (!to ? ticks(stay) : job.kind === "drive" ? ticks(20 + way / 2.5) : 2 * walkTicks(way));
    if (to) Object.assign(job, { y: undefined, ...to });
  }

  // -- Errands -------------------------------------------------------------------

  /** Someone with a say in it picks one of the others, tells them what to do, and off they go. */
  private sendSomeone(): void {
    const idle = this.soldiers.filter((s) => this.isIdle(s) && s.route === undefined);
    const pairs = idle.flatMap((by) => idle.filter((to) => outranks(by.temper!, to.temper!) && distance2d(by.body, to.body) < CHORES.talk).map((to) => ({ by, to })));
    if (pairs.length === 0) return;
    const { by, to } = pairs[Math.floor(this.random() * pairs.length)];
    const errand = (this.random() < 0.4 && this.planDrive(to)) || this.planFetch(to);
    if (!errand) return;
    this.send(by, to, errand.job, errand.goal);
  }

  private send(by: Soldier | null, to: Soldier, job: Job, goal: Place): void {
    this.goals.set(to.id, goal);
    if (!by) {
      this.jobs.set(to.id, job);
      return;
    }
    const until = this.tick + ticks(CHORES.explain);
    const { x, y, z } = job;
    this.jobs.set(by.id, { kind: "tell", stage: 0, x, y, z, other: to.id, until });
    this.jobs.set(to.id, { kind: "heed", stage: 0, x: by.body.x, y: by.body.y, z: by.body.z, other: by.id, until });
    this.plans.set(to.id, { ...job, until: job.until + ticks(CHORES.explain) });
  }

  private planFetch(s: Soldier): { job: Job; goal: Place } | null {
    const near = this.boxes.map((box, id) => ({ box, id })).filter(({ box }) => box.carrier === null && distance2d(box, s.body) < CHORES.haul);
    if (near.length === 0) return null;
    const { box, id } = near[Math.floor(this.random() * near.length)];
    const posts = this.posts().filter((p) => distance2d(p, box) < CHORES.haul);
    const post = posts[Math.floor(this.random() * posts.length)] ?? s.zone!;
    const goal = this.spot(post, post.radius);
    if (!goal || distance2d(goal, box) < 5) return null;
    return { job: this.job("fetch", box, id, distance2d(box, s.body)), goal };
  }

  private planDrive(s: Soldier): { job: Job; goal: Place } | null {
    const v = this.fleet.vehicles.find(
      (o) => o.team === s.team && this.fleet.isOpenTo(o, s.team) && o.seats.every((id) => id === null) && distance2d(o.state, s.body) < CHORES.vehicle
        // One with a crew is theirs.
        && !this.soldiers.some((c) => c.crew === o.id && c.life === Life.Active),
    );
    const posts = this.posts().filter((p) => v && distance2d(p, v.state) > CHORES.drive);
    if (!v || posts.length === 0) return null;
    const post = posts[Math.floor(this.random() * posts.length)];
    return { job: this.job("drive", v.state, v.id, distance2d(v.state, s.body)), goal: this.spot(post, post.radius) ?? post };
  }

  private posts(): (Place & { radius: number })[] {
    return [...new Map(this.soldiers.filter((s) => s.zone && s.life === Life.Active).map((s) => [`${s.zone!.x} ${s.zone!.z}`, s.zone!])).values()];
  }

  private job(kind: JobKind, { x, y, z }: Place, other: number | null, distance: number): Job {
    return { kind, stage: 0, x, y: this.map.level ? y : undefined, z, other, until: this.tick + walkTicks(distance) };
  }

  private closest(use: Site["use"], to: Place, reach: number): Site | null {
    let best: Site | null = null;
    for (const site of this.map.sites) {
      if (site.use === use && distance2d(site, to) < (best ? distance2d(best, to) : reach)) best = site;
    }
    return best;
  }

  /** Nobody has to be told, and one at a time will do. */
  private visitToilets(): void {
    for (const [id, at] of this.nextRelief) {
      const s = this.soldiers[id];
      if (this.tick < at || !this.isIdle(s)) continue;
      const site = this.closest("toilet", s.body, CHORES.toilet);
      const taken = [...this.jobs.values()].some((j) => j.kind === "relieve" && site && distance2d(j, site) < 1);
      this.nextRelief.set(id, this.tick + (taken ? ticks(20) : this.within(CHORES.relief)));
      if (site && !taken) this.jobs.set(id, this.job("relieve", site, null, distance2d(site, s.body)));
    }
  }

  // -- Passing the time --------------------------------------------------------------

  private passTime(): void {
    for (const [id, at] of this.nextIdle) {
      const s = this.soldiers[id];
      if (this.tick < at) continue;
      this.nextIdle.set(id, this.tick + this.within(CHORES.idle));
      if (!this.isIdle(s) || s.route !== undefined) continue;
      const near = this.soldiers.filter((o) => o !== s && o.temper && o.life === Life.Active && distance2d(o.body, s.body) < CHORES.company && Math.abs(o.body.y - s.body.y) < 1.5);
      const mate = near.find((o) => this.isIdle(o) && o.route === undefined);
      if (mate && this.random() < 0.65) {
        const until = this.tick + this.within(CHORES.chat);
        for (const [a, b] of [[s, mate], [mate, s]]) this.jobs.set(a.id, { kind: "chat", stage: 0, x: b.body.x, y: this.map.level ? b.body.y : undefined, z: b.body.z, other: b.id, until });
        continue;
      }
      const sleeps = near.length === 0 && this.random() < (isDark(this.map) ? CHORES.sleepyInTheDark : CHORES.sleepy);
      const { x, y, z, yaw } = s.body;
      const ahead = { x: x - Math.sin(yaw) * 2, y, z: z - Math.cos(yaw) * 2 };
      this.jobs.set(id, { kind: sleeps ? "doze" : "smoke", stage: 1, ...ahead, other: null, until: this.tick + (sleeps ? this.within(CHORES.doze) : ticks(CHORES.smoke)) });
    }
  }

  /** Whoever comes by a sleeping comrade has a word with them. */
  private wakeUp(): void {
    for (const [id, job] of this.jobs) {
      if (job.kind !== "doze") continue;
      const { body } = this.soldiers[id];
      const by = this.soldiers.find((s) => s.id !== id && this.isFree(s) && distance2d(s.body, body) < CHORES.nudge && Math.abs(s.body.y - body.y) < 1.5);
      if (!by) continue;
      this.stop(id);
      const until = this.tick + ticks(CHORES.scold);
      this.jobs.set(by.id, { kind: "wake", stage: 0, x: body.x, y: body.y, z: body.z, other: id, until });
      this.jobs.set(id, { kind: "heed", stage: 0, x: by.body.x, y: by.body.y, z: by.body.z, other: by.id, until });
    }
  }

  // -- Bodies ----------------------------------------------------------------------

  /** A search is over. Whoever led it has the bodies nearby moved out of the way. */
  cleared(by: number): void {
    const { body: at, zone } = this.soldiers[by];
    // Without a place for it, they go to the edge of the leader's own post.
    const site: Place = this.closest("bodies", at, CHORES.dump) ?? this.spot(zone!, zone!.radius) ?? zone!;
    for (const s of this.soldiers) {
      if (!s.zone || s.wave || s.gone || s.life !== Life.Dead || this.bodies.has(s.id)) continue;
      if (distance2d(s.body, at) > CHORES.bodies || Math.abs(s.body.y - at.y) > 4 || distance2d(s.body, site) < 6) continue;
      const n = this.placed.get(site) ?? 0;
      this.placed.set(site, n + 1);
      const beside = { x: site.x + ((n % 4) - 1.5) * 1.1, y: site.y, z: site.z + Math.floor(n / 4) * 2.2 };
      this.bodies.set(s.id, this.isOpen(beside.x, beside.z) ? beside : site);
    }
  }

  /** Every body still lying about gets somebody to move it. The highest rank only lends a hand when alone. */
  private clearBodies(): void {
    for (const [id, goal] of this.bodies) {
      const body = this.soldiers[id];
      if ([...this.jobs.values(), ...this.plans.values()].some((j) => j.kind === "drag" && j.other === id)) continue;
      const men = this.soldiers.filter((s) => this.isFree(s) && distance2d(s.body, body.body) < CHORES.bodies);
      if (men.length === 0) continue;
      const leader = men.reduce((a, b) => (outranks(b.temper!, a.temper!) ? b : a));
      const closest = (men.length > 1 ? men.filter((s) => s !== leader) : men).reduce((a, b) => (distance2d(b.body, body.body) < distance2d(a.body, body.body) ? b : a));
      const job = this.job("drag", body.body, id, distance2d(closest.body, body.body));
      this.send(closest !== leader && distance2d(leader.body, closest.body) < CHORES.talk ? leader : null, closest, job, goal);
    }
  }

  /** The body slides along behind whoever drags it. */
  private pull({ body: by }: Soldier, { body }: Soldier): void {
    const gap = distance2d(by, body);
    if (gap <= CHORES.drag) return;
    const x = by.x + ((body.x - by.x) / gap) * CHORES.drag;
    const z = by.z + ((body.z - by.z) / gap) * CHORES.drag;
    Object.assign(body, { x, y: standingHeight(this.map, x, z, by.y), z });
  }

  // -- Vehicles --------------------------------------------------------------------

  /** People hear a friend coming and jump aside. A player at the wheel can still run them over. */
  private dodgeCars(): void {
    if (this.tick % 3 !== 0) return;
    for (const v of this.fleet.vehicles) {
      const speed = Math.hypot(v.state.v.x, v.state.v.z);
      if (speed < 2.5) continue;
      if (v.seats[0] === null || !this.soldiers[v.seats[0]].temper) continue;
      for (const s of this.soldiers) if (s.temper && this.canJump(s)) this.dodge(s, v, speed);
    }
  }

  private canJump({ id, life, body }: Soldier): boolean {
    return life === Life.Active && body.hold === Grip.None && body.dive === Dive.None && body.stance !== Stance.Prone && !isKnockedDown(body) && !this.fleet.rideOf(id);
  }

  private dodge(s: Soldier, v: Vehicle, speed: number): void {
    const { x: vx, z: vz } = v.state.v;
    const [dx, dz] = [vx / speed, vz / speed];
    const [rx, rz] = [s.body.x - v.state.x, s.body.z - v.state.z];
    const ahead = rx * dx + rz * dz;
    const aside = rx * -dz + rz * dx;
    const { half } = VEHICLES[v.kind].hull;
    if (ahead < 0 || Math.abs(s.body.y - v.state.y) > 2.5 || Math.abs(aside) > half.x + 0.5) return;
    if (outline(v.state, v.kind, s.body.x, s.body.z).gap > speed * CHORES.warning) return;
    const side = [Math.sign(aside) || 1, -(Math.sign(aside) || 1)].find((k) => this.isOpen(s.body.x - dz * k * 2.4, s.body.z + dx * k * 2.4));
    if (side === undefined) return;
    const pace = DIVE_SPEED + 0.6;
    const [jx, jz] = [-dz * side, dx * side];
    Object.assign(s.body, { vx: jx * pace, vz: jz * pace, dive: Dive.Roll, diveTime: DT, fall: Math.atan2(-jx, -jz), windup: 0, cover: 0, peek: 0, rise: 0, coverX: 0, coverZ: 0 });
    if (!this.isCalm(s) || this.tick - (this.ragedAt.get(s.id) ?? -Infinity) < ticks(CHORES.temper)) return;
    this.ragedAt.set(s.id, this.tick);
    this.stop(s.id);
    this.jobs.set(s.id, { kind: "rage", stage: 0, x: v.state.x, y: v.state.y, z: v.state.z, other: v.id, until: this.tick + ticks(CHORES.rage) });
  }
}
