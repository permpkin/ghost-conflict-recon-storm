import { ALERT, type Awareness } from "./awareness";
import { coverSpot } from "./cover";
import { findSpot, type Job, type JobKind, type Place, ticks, walkTicks } from "./jobs";
import type { GameMap } from "./map";
import { distance2d } from "./math";
import type { GameEvent, RosterEntry } from "./protocol";
import { type Body, Life, type LifeId } from "./soldier";
import { eagerness, isRash, outranks, reminders, type Temper } from "./temper";

/** Everything that decides how enemies fight and search together. Distances in metres, times in seconds. */
export const CHAIN = {
  /** Orders carry this far. Whoever has the highest rank in earshot gives them. */
  earshot: 28,
  /** No news of the player for this long, and a fight turns into a search. */
  lost: 5,
  /** Between orders to move up, for placed enemies and for waves. The first comes after half of it. */
  pause: 6,
  wavePause: 4,
  /** Until an order that wasn't followed is repeated. */
  repeat: 3,
  /** How long someone stays out of cover on the way forward: at least this, and up to so much more for the most aggressive. */
  dash: 2.5,
  dashMore: 3,
  /** Nobody goes closer than this on an order. */
  close: 10,
  /** Someone with nobody to lead goes forward after this long, and those who value their skin wait so much longer. */
  alone: 6,
  aloneMore: 14,
  /** Between two runs of someone who doesn't wait for orders. */
  rash: 4,
  /** Places further out are searched later. */
  sweep: { near: 7, step: 3.5, far: 40 },
  /** Looking about at each place. */
  glance: 2,
  /** Those whose leader still searches wait at most this long to be called off. */
  patience: 30,
  /** They search from behind something this close to the place, if there is anything. */
  behind: 5,
} as const;

/** Ticks between looks at how things are going. */
const EVERY = 6;

interface Trooper extends RosterEntry {
  life: LifeId;
  body: Body;
  temper?: Temper;
}

interface Hunter extends Trooper {
  temper: Temper;
}

interface Order {
  by: number;
  kind: JobKind;
  at: Place | null;
  /** Times it was given so far. */
  asked: number;
  nextAt: number;
}

/** How a leader's search is going. */
interface Search {
  /** Someone has been to where the player was last known to be. */
  looked: boolean;
  steps: Map<number, number>;
}

/**
 * The pecking order in a fight. Everyone stays in cover until the highest rank nearby sends them forward, one at a time,
 * and how soon they go depends on their temper. When the player is lost, the leader sends someone to look, has the
 * others search around there, and in the end reports in and calls it off. It lives on the server like `Awareness`.
 */
export class Chain {
  readonly jobs = new Map<number, Job>();
  private readonly orders = new Map<number, Order>();
  private readonly searches = new Map<number, Search>();
  private readonly nextOrderAt = new Map<number, number>();
  /** When someone last left cover, or else joined the fight. */
  private readonly wentAt = new Map<number, number>();
  private readonly waitUntil = new Map<number, number>();
  private tick = 0;

  constructor(
    private readonly soldiers: readonly Trooper[],
    private readonly awareness: Awareness,
    private readonly map: GameMap,
    private readonly isOpen: (x: number, z: number) => boolean,
    private readonly on: {
      emit(e: GameEvent): void;
      /** In a vehicle or behind a gun, with other things to do. */
      isBusy(id: number): boolean;
      /** It is too serious to give up yet. */
      keepsSearching(id: number): boolean;
      /** The search is off. */
      cleared(by: number, squad: number[]): void;
    },
  ) {
    awareness.givesUp = (id) => this.givesUp(id);
  }

  step(tick: number): void {
    this.tick = tick;
    for (const [id, job] of this.jobs) {
      if (tick >= job.until || this.soldiers[id].life !== Life.Active) this.jobs.delete(id);
    }
    if (tick % EVERY !== 0) return;
    const hunters = this.soldiers.filter((s) => this.hunts(s));
    const ids = new Set(hunters.map((h) => h.id));
    for (const list of [this.jobs, this.orders, this.searches, this.nextOrderAt, this.wentAt, this.waitUntil]) {
      for (const id of list.keys()) if (!ids.has(id)) list.delete(id);
    }
    const squads = new Map<Hunter, Hunter[]>();
    for (const h of hunters) {
      if (!this.wentAt.has(h.id)) this.wentAt.set(h.id, tick);
      const leader = this.leaderOf(h, hunters);
      squads.set(leader, [...(squads.get(leader) ?? []), h]);
    }
    for (const id of this.searches.keys()) if (!squads.has(this.soldiers[id] as Hunter)) this.searches.delete(id);
    // Someone else leads now, and gives their own orders.
    for (const [id, order] of this.orders) {
      const leader = squads.get(this.soldiers[order.by] as Hunter);
      if (!leader?.includes(this.soldiers[id] as Hunter)) this.orders.delete(id);
    }
    for (const [leader, squad] of squads) {
      const news = Math.max(...squad.map((h) => this.awareness.about(h.id)!.at));
      if (tick - news < ticks(CHAIN.lost)) this.fight(leader, squad);
      else if (!leader.wave) this.search(leader, squad);
    }
    this.repeat();
  }

  /** Whether someone knows of a player, and is on foot to do something about it. */
  private hunts(s: Trooper): s is Hunter {
    return s.temper !== undefined && s.life === Life.Active && this.awareness.about(s.id)?.chase === true && !this.awareness.confused(s.id) && !this.on.isBusy(s.id);
  }

  private leaderOf(s: Hunter, among: readonly Hunter[]): Hunter {
    let best = s;
    for (const o of among) if (outranks(o.temper, best.temper) && distance2d(o.body, s.body) <= CHAIN.earshot) best = o;
    return best;
  }

  private range(s: Hunter): number {
    return distance2d(s.body, this.awareness.about(s.id)!);
  }

  // -- Fighting ----------------------------------------------------------------

  private fight(leader: Hunter, squad: readonly Hunter[]): void {
    this.searches.delete(leader.id);
    for (const h of squad) {
      this.waitUntil.delete(h.id);
      if (this.jobs.has(h.id) && !this.isFighting(this.jobs.get(h.id)!.kind)) this.jobs.delete(h.id);
      if (this.orders.has(h.id) && this.orders.get(h.id)!.kind !== "up") this.orders.delete(h.id);
      if (isRash(h.temper) && this.rested(h, CHAIN.rash)) this.moveUp(h);
    }
    const next = this.nextOrderAt.get(leader.id);
    const pause = ticks(leader.wave ? CHAIN.wavePause : CHAIN.pause);
    if (next === undefined) this.nextOrderAt.set(leader.id, this.tick + pause / 2);
    else if (this.tick >= next) {
      const ready = squad.filter((h) => h !== leader && !this.orders.has(h.id) && this.rested(h, CHAIN.pause));
      // Whoever is furthest back catches up, so the others can cover them.
      const last = ready.reduce<Hunter | null>((a, h) => (!a || this.range(h) > this.range(a) ? h : a), null);
      if (last) {
        this.nextOrderAt.set(leader.id, this.tick + pause);
        this.ask(leader, last, "up", null);
      }
    }
    // Nobody tells the leader, so they decide for themselves. Behind everybody else they are no use.
    const ahead = squad.length > 1 && squad.every((h) => h === leader || this.range(h) < this.range(leader) - 4);
    if (this.rested(leader, ahead ? CHAIN.pause : CHAIN.alone + CHAIN.aloneMore * leader.temper.worth)) this.moveUp(leader);
  }

  private isFighting(kind: JobKind): boolean {
    return kind === "up" || kind === "order";
  }

  /** Has been in cover this long, with ground left to gain. */
  private rested(h: Hunter, seconds: number): boolean {
    return this.jobs.get(h.id)?.kind !== "up" && this.range(h) > CHAIN.close && this.tick - this.wentAt.get(h.id)! > ticks(seconds);
  }

  private moveUp(h: Hunter): void {
    const until = this.tick + ticks(CHAIN.dash + CHAIN.dashMore * h.temper.aggression);
    const { x, y, z } = this.awareness.about(h.id)!;
    this.jobs.set(h.id, { kind: "up", stage: 0, x, y, z, other: null, until });
    this.wentAt.set(h.id, until);
  }

  // -- Orders --------------------------------------------------------------------

  private ask(by: Hunter, to: Hunter, kind: JobKind, at: Place | null): void {
    if (by === to) return this.obey(to, kind, at);
    this.orders.set(to.id, { by: by.id, kind, at, asked: 0, nextAt: this.tick });
  }

  /** Give new orders, and those that weren't followed again until they are. */
  private repeat(): void {
    for (const [id, order] of this.orders) {
      if (this.tick < order.nextAt) continue;
      const to = this.soldiers[id] as Hunter;
      const { x, y, z } = order.at ?? to.body;
      const busy = this.jobs.get(order.by)?.kind;
      if (busy !== "up" && busy !== "report") {
        this.jobs.set(order.by, { kind: "order", stage: order.kind === "up" ? 0 : 1, x, y, z, other: id, until: this.tick + ticks(1.6) });
      }
      order.nextAt = this.tick + ticks(CHAIN.repeat);
      if (order.asked++ < reminders(to.temper)) continue;
      this.orders.delete(id);
      this.obey(to, order.kind, order.at);
    }
  }

  private obey(h: Hunter, kind: JobKind, at: Place | null): void {
    if (kind === "up") return this.moveUp(h);
    this.jobs.set(h.id, { ...at!, kind, stage: 0, other: null, until: this.tick + walkTicks(distance2d(h.body, at!)) });
  }

  // -- Searching -------------------------------------------------------------------

  private search(leader: Hunter, squad: readonly Hunter[]): void {
    let search = this.searches.get(leader.id);
    if (!search) this.searches.set(leader.id, (search = { looked: false, steps: new Map() }));
    this.nextOrderAt.delete(leader.id);
    const { x, y, z } = this.awareness.about(leader.id)!;
    const middle = { x, y, z };
    for (const h of squad) {
      const job = this.jobs.get(h.id);
      if (job?.kind === "up") this.jobs.delete(h.id);
      if (this.orders.get(h.id)?.kind === "up") this.orders.delete(h.id);
      if (job?.stage !== 0 || distance2d(h.body, job) > (job.kind === "look" ? 3 : 1.8)) continue;
      if (job.kind === "look") search.looked = true;
      if (job.kind === "look" || job.kind === "sweep") Object.assign(job, { stage: 1, until: this.tick + ticks(CHAIN.glance) });
    }
    const isSent = (h: Hunter, kind: JobKind) => this.jobs.get(h.id)?.kind === kind || this.orders.get(h.id)?.kind === kind;
    if (!search.looked) {
      if (squad.some((h) => isSent(h, "look"))) return;
      // The first who went for it never got there, so nobody else has to.
      if (search.steps.size > 0) search.looked = true;
      const men = squad.filter((h) => h !== leader).sort((a, b) => eagerness(b.temper) - eagerness(a.temper));
      const scouts = men.length === 0 ? [leader] : men.slice(0, squad.length > 3 ? 2 : 1);
      for (const h of scouts) {
        search.steps.set(h.id, 0);
        this.ask(leader, h, "look", middle);
      }
      return;
    }
    squad.forEach((h, i) => {
      const job = this.jobs.get(h.id);
      if (this.orders.has(h.id) || (job && job.kind !== "order")) return;
      // Everyone has their orders before the leader goes.
      if (h === leader && squad.some((o) => this.orders.has(o.id))) return;
      const step = search.steps.get(h.id) ?? 0;
      search.steps.set(h.id, step + 1);
      const { near, far, step: wider } = CHAIN.sweep;
      // Everyone takes their own side of the place, and goes further out each time.
      const way = (i / squad.length) * Math.PI * 2 + leader.id + step * 2.4;
      const spot = findSpot(this.map, this.isOpen, middle, way, Math.min(far, near + step * wider)) ?? middle;
      const behind = coverSpot(this.map, spot, middle, CHAIN.behind);
      const at = behind && this.isOpen(behind.x, behind.z) ? { x: behind.x, y: this.map.level ? behind.y : undefined, z: behind.z } : spot;
      // After the first one they know what to do.
      if (step > 0) this.obey(h, "sweep", at);
      else this.ask(leader, h, "sweep", at);
    });
  }

  /** Someone has searched long enough. The leader reports in and calls everybody off, and the others wait for that. */
  private givesUp(id: number): boolean {
    if (this.on.keepsSearching(id)) return false;
    const s = this.soldiers[id];
    if (!this.hunts(s) || s.wave) return true;
    const hunters = this.soldiers.filter((o) => this.hunts(o));
    const leads = this.leaderOf(s, hunters) === s;
    const wait = this.waitUntil.get(id);
    if (wait === undefined) this.waitUntil.set(id, this.tick + ticks(leads ? ALERT.stubborn * s.temper.aggression : CHAIN.patience));
    if (wait === undefined || this.tick < wait) return false;
    if (!leads) return true;
    const squad = hunters.filter((h) => h !== s && this.leaderOf(h, hunters) === s).map((h) => h.id);
    // Not while one of them still has news.
    if (squad.some((o) => this.tick - this.awareness.about(o)!.at < ticks(CHAIN.lost))) return false;
    const job = this.jobs.get(id);
    if (job?.kind !== "report") {
      const until = this.tick + ticks(ALERT.report);
      this.jobs.set(id, { kind: "report", stage: 0, x: s.body.x, z: s.body.z, other: null, until: until + EVERY });
      this.waitUntil.set(id, until);
      return false;
    }
    this.jobs.delete(id);
    for (const o of squad) this.awareness.drop(o);
    this.on.emit({ k: "clear", id });
    this.on.cleared(id, squad);
    return true;
  }
}
