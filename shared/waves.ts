import type { Awareness } from "./awareness";
import { roadsOf } from "./driver";
import { type Fleet, VehicleStatus } from "./fleet";
import { type GameMap, hasLineOfSight, MAX_WADE, type Spawn, terrainHeight, waterDepth } from "./map";
import { MAX_ENEMIES } from "./map-file";
import { clamp, distance2d, headingTo, lerp } from "./math";
import { type Nav, navFor, type Point } from "./nav";
import { SQUAD_SIZE, type WaveRow, type WaveTraits } from "./protocol";
import type { Role } from "./loadout";
import { Life, TICK_RATE } from "./soldier";
import { roomFor, type VehicleKind, VEHICLES } from "./vehicle";
import type { Soldier } from "./world";

/** Everything that decides how hard waves are. Distances in metres, times in seconds. */
export const WAVES = {
  /** Time to get ready before the first wave, and between waves. */
  firstBreak: 15,
  pause: 20,
  /** Enemies in wave n: `base + growth * n`, plus a share for every person after the first. */
  base: 3,
  growth: 1.5,
  perPerson: 0.15,
  /** What every soldier fewer than four takes off that share. */
  perMissing: 0.15,
  most: 60,
  /** Enemies on the map at the same time. The rest of the wave follows as they fall. */
  alive: MAX_ENEMIES,
  /** What every person after the fourth adds to those two limits, and how far that goes. */
  crowd: { most: 3, alive: 1, limitMost: 200, limitAlive: 64 },
  /** The wave in which enemies react and aim their best. */
  bestShots: 15,
  /** From these waves on, enemies carry up to one grenade, two and three. The difficulty says who and how many (`HARDNESS`). */
  grenades: [3, 6, 10],
  /** Attacks come from one direction, then from two, three and four from these waves on. */
  fronts: [3, 6, 9],
  /** From these waves on, one, two and three vehicles bring part of the wave. */
  vehicles: [4, 7, 10],
  /** From here on every second vehicle is a truck. */
  trucks: 7,
  /** People on foot arrive in groups of this many, this far apart in time. */
  group: [3, 5],
  gap: [9, 4],
  /** How often enemies on the way hear roughly where the squad is. */
  orders: 6,
  /** Nobody arrives closer to the squad than this. */
  keepAway: 35,
  /** A vehicle entry is taken while another vehicle stands this close to it. */
  parking: 7.5,
  /** The dead are cleared away after this long. */
  body: 15,
  /** Someone who gets nowhere for this long is sent in again from another place. */
  stuck: 45,
} as const;

/** Vehicles that can bring enemies in at once. Captured ones take up a place, so there is one to spare. */
export const WAVE_VEHICLES = WAVES.vehicles.length + 1;

export interface WavePlan {
  count: number;
  traits: WaveTraits;
  gunners: number;
  snipers: number;
  fronts: number;
  vehicles: VehicleKind[];
  gap: number;
}

/** They take turns in this order. */
const LIGHT: readonly VehicleKind[] = ["jeep", "uaz", "pickup"];

const beyondSquad = (people: number) => Math.max(0, people - SQUAD_SIZE);

/** Enemies on the map at the same time in a match with places for `size` people. */
export const mostAlive = (size: number) => Math.min(WAVES.crowd.limitAlive, WAVES.alive + WAVES.crowd.alive * beyondSquad(size));

const stepsReached = (steps: readonly number[], n: number) => steps.filter((from) => n >= from).length;

/** What wave `n` looks like for this many people, with `missing` soldiers fewer than a full squad. Nothing gets easier as `n` grows. */
export function planWave(n: number, people: number, missing = 0): WavePlan {
  const share = 1 + WAVES.perPerson * (Math.max(1, people) - 1) - WAVES.perMissing * missing;
  const skill = clamp((n - 1) / (WAVES.bestShots - 1), 0, 1);
  const most = Math.min(WAVES.crowd.limitMost, WAVES.most + WAVES.crowd.most * beyondSquad(people));
  const count = Math.min(most, Math.round((WAVES.base + WAVES.growth * n) * share));
  // Four enemies always walk, and nothing drives in with fewer than two aboard.
  const rides = clamp(Math.floor((count - 4) / 2), 0, stepsReached(WAVES.vehicles, n));
  return {
    count,
    traits: { skill, grenades: stepsReached(WAVES.grenades, n) },
    gunners: lerp(0.1, 0.3, skill),
    snipers: n < 3 ? 0 : lerp(0.05, 0.2, skill),
    fronts: 1 + stepsReached(WAVES.fronts, n),
    vehicles: Array.from({ length: rides }, (_, i) => (n >= WAVES.trucks && i % 2 === 0 ? "truck" : LIGHT[(n + i) % LIGHT.length])),
    gap: lerp(...WAVES.gap, skill),
  };
}

// -- Where waves come from ----------------------------------------------------

/** Where the squad starts in this mode. */
export const waveStart = (map: Pick<GameMap, "stands" | "spawns">): Spawn => map.stands[0] ?? map.spawns[0];

export interface Entries {
  foot: Point[];
  /** With the heading a vehicle should start in. */
  vehicles: Spawn[];
}

/** Marked places, or good ones around the squad for whatever isn't marked. */
export function findEntries(map: GameMap): Entries {
  const start = waveStart(map);
  const marked = (by: "foot" | "vehicle") => map.entries.filter((e) => e.by === by).map(({ x, y, z }): Point => ({ x, y, z }));
  const foot = marked("foot");
  const vehicles = marked("vehicle");
  // Nobody knows where a level's roads lead in from, so there every wave walks unless the map says otherwise.
  if (map.level && vehicles.length === 0) return { foot: foot.length > 0 ? foot : [map.spawns[1]], vehicles: [] };
  const drive = map.level ? roadsOf(map, "truck") : navFor(map, roomFor("truck"));
  if (foot.length === 0 && !map.level) foot.push(...edgePlaces(map, navFor(map), start, 0));
  if (foot.length === 0) foot.push(map.spawns[1]);
  if (vehicles.length === 0) vehicles.push(...edgePlaces(map, drive, start, 4));
  return {
    foot,
    vehicles: vehicles.map((p) => ({ ...p, yaw: headingTo(p, drive.findPath(p, start)?.[0] ?? start) })),
  };
}

/** Largest square that unmarked entries surround, in metres. On larger maps, waves would take minutes to arrive. */
const FIELD = 240;

/** Up to one place in each of twelve directions, on fairly level ground with `room` metres clear around it. */
function edgePlaces(map: GameMap, nav: Nav, start: Point, room: number): Point[] {
  const reachable = nav.reachable(start);
  const fits = (p: Point) => {
    if (distance2d(p, start) < WAVES.keepAway + 5 || !reachable(p, 1)) return false;
    const ground = terrainHeight(map, p.x, p.z);
    return [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].every(([dx, dz]) => {
      const [x, z] = [p.x + dx * room, p.z + dz * room];
      const level = Math.abs(terrainHeight(map, p.x + dx * 3, p.z + dz * 3) - ground) < 1.2;
      return level && nav.isOpen(x, z) && waterDepth(map, x, z) < MAX_WADE / 2;
    });
  };
  const out: Point[] = [];
  const half = Math.min(map.size, FIELD) / 2;
  const slack = map.size / 2 - half;
  const middle = { x: clamp(start.x, -slack, slack), z: clamp(start.z, -slack, slack) };
  for (let i = 0; i < 12; i++) {
    const a = (i * Math.PI) / 6;
    const [dx, dz] = [Math.sin(a), Math.cos(a)];
    const stretch = 1 / Math.max(Math.abs(dx), Math.abs(dz));
    for (let inset = 12; inset <= 32; inset += 4) {
      const r = (half - inset) * stretch;
      const p = { x: middle.x + dx * r, z: middle.z + dz * r };
      if (!fits(p)) continue;
      out.push(p);
      break;
    }
  }
  return out;
}

// -- Running the waves ----------------------------------------------------------

/** What the director may do to a match. */
export interface WaveHooks {
  fleet: Fleet;
  awareness: Awareness;
  people(): number;
  /** How many soldiers the squad is short of four. */
  missing(): number;
  /** Enemies there may be on the map at the same time right now. */
  mostAlive(): number;
  /** Put a fresh enemy in this slot, on foot near `at` or in vehicle `crew`. */
  enlist(id: number, role: Role, at: Point, traits: WaveTraits, crew?: number): void;
  /** Take an enemy or a body off the map. */
  dismiss(id: number): void;
  /** Bring back the fallen and hand out ammunition. */
  resupply(): void;
}

interface Group {
  count: number;
  vehicle: VehicleKind | null;
  front: number;
}

/** Sends in the waves. Enemies live in a fixed set of slots, which are used again once a body is cleared away. */
export class WaveDirector {
  /** The wave under way, or the last one beaten during a break. */
  number = 0;
  private tick = 0;
  /** Ticks left in the break, or 0 during a wave. */
  private rest: number = WAVES.firstBreak * TICK_RATE;
  private plan!: WavePlan;
  private queue: Group[] = [];
  private fronts: number[] = [];
  private nextAt = 0;
  private readonly diedAt = new Map<number, number>();
  /** When a cleared slot can be used again. Clients need a moment without its last owner. */
  private readonly freeAt = new Map<number, number>();
  private readonly anchors = new Map<number, Point & { at: number }>();

  constructor(
    private readonly map: GameMap,
    private readonly entries: Entries,
    private readonly soldiers: readonly Soldier[],
    private readonly slots: readonly number[],
    private readonly random: () => number,
    private readonly on: WaveHooks,
  ) {}

  row(): WaveRow {
    const left = this.living().length + this.queue.reduce((sum, g) => sum + g.count, 0);
    return { n: this.number, left, next: this.rest > 0 ? Math.ceil(this.rest / TICK_RATE) : null };
  }

  step(): void {
    this.tick++;
    this.clearBodies();
    if (this.rest > 0) {
      this.rest--;
      if (this.rest === Math.floor((WAVES.pause * TICK_RATE) / 2)) this.clearVehicles();
      if (this.rest === 0) this.begin();
      return;
    }
    this.release();
    this.sendOrders();
    if (this.tick % TICK_RATE === 0) this.freeStuck();
    if (this.queue.length > 0 || this.living().length > 0) return;
    this.rest = WAVES.pause * TICK_RATE;
    this.on.resupply();
  }

  private living(): Soldier[] {
    return this.slots.map((id) => this.soldiers[id]).filter((s) => s.life === Life.Active);
  }

  private squad(): Soldier[] {
    return this.soldiers.filter((s) => s.team === 0 && s.life === Life.Active);
  }

  private begin(): void {
    this.number++;
    this.plan = planWave(this.number, this.on.people(), this.on.missing());
    const { count, fronts, vehicles } = this.plan;
    this.fronts = this.shuffled(this.entries.foot.map((_, i) => i)).slice(0, fronts);
    this.nextAt = this.tick;
    this.queue = [];
    let onFoot = count;
    const rides = vehicles.map((vehicle, i): Group => {
      // Always leave a first group on foot.
      const crew = Math.min(VEHICLES[vehicle].seats.length, Math.floor((count - 4) / vehicles.length));
      onFoot -= crew;
      return { count: crew, vehicle, front: i };
    });
    const [least, most] = WAVES.group;
    for (let front = 0; onFoot > 0; front++) {
      const size = Math.min(onFoot, least + Math.floor(this.random() * (most - least + 1)));
      this.queue.push({ count: size, vehicle: null, front });
      onFoot -= size;
    }
    // Spread the vehicles over the wave.
    const every = Math.max(1, Math.floor(this.queue.length / (rides.length + 1)));
    rides.forEach((g, i) => this.queue.splice(1 + i * (every + 1), 0, g));
  }

  private shuffled<T>(list: readonly T[]): T[] {
    return list.map((v) => ({ v, key: this.random() })).sort((a, b) => a.key - b.key).map(({ v }) => v);
  }

  private release(): void {
    const next = this.queue[0];
    if (!next || this.tick < this.nextAt) return;
    const free = this.slots.filter((id) => this.soldiers[id].gone && this.tick >= (this.freeAt.get(id) ?? 0));
    if (free.length < next.count || this.living().length + next.count > this.on.mostAlive()) return;
    this.queue.shift();
    this.nextAt = this.tick + this.plan.gap * TICK_RATE;
    const crew = free.slice(0, next.count);
    if (next.vehicle && this.driveIn(next.vehicle, next.front, crew)) return;
    const { foot } = this.entries;
    // Attack from this wave's directions, unless the squad has moved right up to them.
    const front = this.fronts[next.front % this.fronts.length];
    const at = this.quality(foot[front]) === 2 ? foot[front] : this.best(foot);
    for (const id of crew) this.enlist(id, at);
  }

  /** Returns false when there is no vehicle or no way in, so that this group walks. */
  private driveIn(kind: VehicleKind, front: number, crew: readonly number[]): boolean {
    const spare = this.on.fleet.vehicles.find((v) => v.status === VehicleStatus.Gone);
    const open = this.entries.vehicles.filter((e) => this.on.fleet.vehicles.every((v) => distance2d(v.state, e) > WAVES.parking));
    if (!spare || open.length === 0) return false;
    const at = this.best(this.shuffled(open), front);
    if (this.quality(at) === 0) return false;
    this.on.fleet.deploy(spare.id, kind, at);
    for (const id of crew) this.enlist(id, at, spare.id);
    return true;
  }

  private enlist(id: number, at: Point, crew?: number): void {
    const { gunners, snipers, traits } = this.plan;
    const roll = this.random();
    const role: Role = roll < snipers ? "sniper" : roll < snipers + gunners ? "gunner" : "assault";
    this.on.enlist(id, role, at, traits, crew);
    this.anchors.set(id, { x: at.x, z: at.z, at: this.tick });
    this.order(this.soldiers[id]);
  }

  /** 2 for a place far from the squad and out of sight, 1 when it is only far enough. */
  private quality(at: Point): 0 | 1 | 2 {
    const squad = this.squad();
    if (squad.some((s) => distance2d(s.body, at) < WAVES.keepAway)) return 0;
    return this.inView(at, squad) ? 1 : 2;
  }

  private inView(at: Point, squad = this.squad()): boolean {
    const head = { x: at.x, y: terrainHeight(this.map, at.x, at.z, at.y) + 1.7, z: at.z };
    return squad.some(
      ({ body: b }) => distance2d(b, at) < 90 * this.map.sight && hasLineOfSight(this.map, { x: b.x, y: b.y + 1.6, z: b.z }, head),
    );
  }

  /** The best place in the list. When all are too close to the squad, the farthest. */
  private best<T extends Point>(list: readonly T[], turn = 0): T {
    const rated = list.map((at) => ({ at, quality: this.quality(at) }));
    const top = Math.max(...rated.map((r) => r.quality));
    if (top > 0) {
      const good = rated.filter((r) => r.quality === top);
      return good[turn % good.length].at;
    }
    const gap = (p: Point) => Math.min(...this.squad().map((s) => distance2d(s.body, p)));
    return list.reduce((a, b) => (gap(b) > gap(a) ? b : a));
  }

  // -- Keeping them coming ----------------------------------------------------------

  /** Everyone hears now and then roughly where the squad is, so hiding doesn't end a wave. */
  private sendOrders(): void {
    for (const s of this.living()) if ((this.tick + s.id * 7) % (WAVES.orders * TICK_RATE) === 0) this.order(s);
  }

  private order(s: Soldier): void {
    const squad = this.squad();
    if (squad.length === 0) return;
    const nearest = squad.reduce((a, b) => (distance2d(b.body, s.body) < distance2d(a.body, s.body) ? b : a));
    this.on.awareness.inform(s, nearest.body);
  }

  /** Send anyone in again who got nowhere, so that a wave always ends. */
  private freeStuck(): void {
    for (const s of this.living()) {
      const anchor = this.anchors.get(s.id);
      const near = this.squad().some((o) => distance2d(o.body, s.body) < 20);
      if (!anchor || near || distance2d(anchor, s.body) > 4 || this.on.awareness.watching(s.id)) {
        this.anchors.set(s.id, { x: s.body.x, z: s.body.z, at: this.tick });
      } else if (this.tick - anchor.at > WAVES.stuck * TICK_RATE && !this.inView(s.body)) {
        this.dismiss(s.id);
        this.queue.push({ count: 1, vehicle: null, front: Math.floor(this.random() * 8) });
      }
    }
  }

  // -- Clearing up --------------------------------------------------------------------

  private dismiss(id: number): void {
    this.on.dismiss(id);
    this.diedAt.delete(id);
    this.freeAt.set(id, this.tick + TICK_RATE);
  }

  private clearBodies(): void {
    for (const id of this.slots) {
      const s = this.soldiers[id];
      if (s.gone || s.life !== Life.Dead) continue;
      const died = this.diedAt.get(id);
      if (died === undefined) this.diedAt.set(id, this.tick);
      else if (this.tick - died > WAVES.body * TICK_RATE) this.dismiss(id);
    }
  }

  /** Wrecks go, and so do enemy vehicles the squad didn't take. */
  private clearVehicles(): void {
    for (const v of this.on.fleet.vehicles) {
      if (v.status === VehicleStatus.Gone || v.seats.some((id) => id !== null)) continue;
      const left = v.brought && (v.team === 1 || this.squad().every((s) => distance2d(s.body, v.state) > 40));
      if (v.status === VehicleStatus.Wreck || left) this.on.fleet.retire(v);
    }
  }
}
