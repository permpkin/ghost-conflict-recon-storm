import { Fleet, type Vehicle } from "./fleet";
import { createDesertMap, type GameMap, hasLineOfSight, raycastWorld, terrainHeight, type WorldHit } from "./map";
import { aimDirection, clamp, distance2d, pointAlong, turnToward, type Vec3 } from "./math";
import {
  type GameEvent,
  MAX_PLAYERS,
  type Mode,
  NOBODY,
  type Order,
  type OwnState,
  type Phase,
  type PlayerInfo,
  type RosterEntry,
  round,
  type SoldierRow,
  type Team,
} from "./protocol";
import {
  applyKick,
  type Body,
  Button,
  createBody,
  DT,
  has,
  type HitZone,
  type Input,
  Life,
  type LifeId,
  MAX_HP,
  muzzlePosition,
  raySoldier,
  type Role,
  sightOrigin,
  SQUAD_ROLES,
  Stance,
  stepBody,
  type Target,
  TICK_RATE,
  WEAPON_RANGE,
  WEAPONS,
  ZONE_DAMAGE,
} from "./soldier";
import { type Pose, seatPoint, type VehicleState } from "./vehicle";

const BLEED_OUT_TICKS = 60 * TICK_RATE;
const ROUND_BREAK_TICKS = 8 * TICK_RATE;
const HISTORY_TICKS = 16;
const MAX_REWIND_TICKS = 10;
const HOST_SILENCE_TICKS = 45;
const AI_INPUT_EXPIRY_TICKS = 15;
const AI_TURN_RATE = 7;
const USE_RANGE = 1.8;
const REVIVE_SECONDS = { medic: 2.5, other: 6 };
const HEAL_PER_SECOND = 22;
const BLAST_RADIUS = 8;
const BLAST_DAMAGE = 160;

const SQUAD_NAMES = [
  ["Mercer", "Boone", "Reyes", "Hale"],
  ["Volkov", "Dragan", "Sokol", "Petrov"],
] as const;

export interface Soldier {
  id: number;
  team: Team;
  role: Role;
  name: string;
  zone?: { x: number; z: number; radius: number };
  body: Body;
  hp: number;
  life: LifeId;
  bleedOut: number;
  /** Player steering this soldier, or 0 for AI. */
  controller: number;
  useProgress: number;
  aiInput: Input | null;
  aiInputTick: number;
}

interface Player extends PlayerInfo {
  soldier: number | null;
  queue: { input: Input; view: number }[];
  credit: number;
  ack: number;
  joined: number;
  heardAt: number;
}

/**
 * The authoritative match. Runs in the Durable Object and has no I/O of its own.
 * The host player only suggests AI inputs; movement, hits and health are decided here.
 */
export class World {
  readonly map: GameMap;
  readonly players = new Map<number, Player>();
  soldiers: Soldier[] = [];
  fleet!: Fleet;
  tick = 0;
  round = 0;
  phase: Phase = "playing";
  orders: [Order, Order] = ["follow", "follow"];
  host = NOBODY;

  private hostSince = 0;
  private hostHeardAt = 0;
  private roundEndTick = 0;
  private events: GameEvent[] = [];
  private history: { tick: number; targets: Map<number, Target>; vehicles: Pose[] }[] = [];

  constructor(
    readonly mode: Mode,
    private readonly random: () => number = Math.random,
    map: GameMap = createDesertMap(),
  ) {
    this.map = map;
    this.startRound();
  }

  // -- Players ---------------------------------------------------------------

  addPlayer(id: number, name: string): boolean {
    if (this.players.size >= MAX_PLAYERS[this.mode]) return false;
    const onTeam = (t: Team) => [...this.players.values()].filter((p) => p.team === t).length;
    const team: Team = this.mode === "versus" && onTeam(1) < onTeam(0) ? 1 : 0;
    this.players.set(id, {
      id,
      name,
      team,
      soldier: null,
      queue: [],
      credit: 0,
      ack: 0,
      joined: this.tick,
      heardAt: this.tick,
    });
    this.assignFreeSoldier(this.players.get(id)!);
    if (this.host === NOBODY) this.setHost(id);
    return true;
  }

  removePlayer(id: number): void {
    const p = this.players.get(id);
    if (!p) return;
    this.release(p);
    this.players.delete(id);
    if (this.host === id) this.setHost(this.pickHost());
  }

  playerList(): PlayerInfo[] {
    return [...this.players.values()].map(({ id, name, team }) => ({ id, name, team }));
  }

  queueInput(playerId: number, input: Input, view: number): void {
    const p = this.players.get(playerId);
    if (!p) return;
    p.heardAt = this.tick;
    const last = p.queue.at(-1)?.input.seq ?? p.ack;
    if (input.seq <= last) return;
    p.queue.push({ input, view });
    if (p.queue.length > 12) p.queue.shift();
  }

  setAiInputs(playerId: number, inputs: { id: number; input: Input }[]): void {
    if (playerId !== this.host) return;
    this.hostHeardAt = this.tick;
    for (const { id, input } of inputs) {
      const s = this.soldiers[id];
      if (!s || s.controller !== NOBODY) continue;
      s.aiInput = input;
      s.aiInputTick = this.tick;
    }
  }

  switchSoldier(playerId: number, soldierId: number): boolean {
    const p = this.players.get(playerId);
    const s = this.soldiers[soldierId];
    if (!p || !s || s.team !== p.team || s.controller !== NOBODY || s.life !== Life.Active) return false;
    this.release(p);
    s.controller = p.id;
    s.aiInput = null;
    p.soldier = s.id;
    return true;
  }

  setOrder(playerId: number, order: Order): void {
    const p = this.players.get(playerId);
    if (p) this.orders[p.team] = order;
  }

  private release(p: Player): void {
    if (p.soldier !== null) {
      const s = this.soldiers[p.soldier];
      s.controller = NOBODY;
      s.useProgress = 0;
    }
    p.soldier = null;
  }

  private assignFreeSoldier(p: Player): void {
    const free = this.soldiers.find(
      (s) => s.team === p.team && s.life === Life.Active && s.controller === NOBODY,
    );
    if (free) this.switchSoldier(p.id, free.id);
  }

  // -- AI host ---------------------------------------------------------------

  private setHost(id: number): void {
    this.host = id;
    this.hostSince = this.tick;
    this.hostHeardAt = this.tick;
  }

  /** Longest-connected player who is still sending input, ignoring `except` when possible. */
  private pickHost(except = NOBODY): number {
    const ranked = [...this.players.values()].sort((a, b) => {
      const quiet = (p: Player) =>
        (p.id === except ? 2 : 0) + (this.tick - p.heardAt > HOST_SILENCE_TICKS ? 1 : 0);
      return quiet(a) - quiet(b) || a.joined - b.joined || a.id - b.id;
    });
    return ranked[0]?.id ?? NOBODY;
  }

  private checkHost(): void {
    // A hidden browser tab stops sending AI, so hand the job to someone who is still active.
    const silent = this.tick - this.hostHeardAt > HOST_SILENCE_TICKS;
    if (!silent || this.players.size < 2 || this.tick - this.hostSince <= HOST_SILENCE_TICKS) return;
    this.setHost(this.pickHost(this.host));
  }

  // -- Rounds ----------------------------------------------------------------

  private startRound(): void {
    this.round++;
    this.phase = "playing";
    this.soldiers = [];
    this.history = [];
    this.fleet = new Fleet(this.map, this.soldiers, {
      hurt: (s, amount, by) => this.damage(s, amount, "body", by),
      blast: (at, vehicle, by) => this.blast(at, vehicle, by),
    });
    this.orders = ["follow", "follow"];
    this.addSquad(0);
    if (this.mode === "versus") this.addSquad(1);
    else this.addEnemies();
    for (const p of this.players.values()) {
      p.soldier = null;
      this.assignFreeSoldier(p);
    }
  }

  private addSoldier(team: Team, role: Role, name: string, x: number, z: number, yaw: number): Soldier {
    const s: Soldier = {
      id: this.soldiers.length,
      team,
      role,
      name,
      body: createBody(role, x, terrainHeight(this.map, x, z), z, yaw),
      hp: MAX_HP,
      life: Life.Active,
      bleedOut: 0,
      controller: NOBODY,
      useProgress: 0,
      aiInput: null,
      aiInputTick: 0,
    };
    this.soldiers.push(s);
    return s;
  }

  private addSquad(team: Team): void {
    const spawn = this.map.spawns[team];
    SQUAD_ROLES.forEach((role, i) =>
      this.addSoldier(team, role, SQUAD_NAMES[team][i], spawn.x + (i - 1.5) * 1.8, spawn.z, spawn.yaw),
    );
  }

  private addEnemies(): void {
    for (const { x, z, radius, count } of this.map.zones) {
      for (let i = 0; i < count; i++) {
        const at = this.openSpot(x, z, radius);
        const roll = this.random();
        const role: Role = roll < 0.65 ? "assault" : roll < 0.85 ? "gunner" : "sniper";
        const s = this.addSoldier(1, role, "Hostile", at.x, at.z, this.random() * Math.PI * 2);
        s.zone = { x, z, radius };
      }
    }
  }

  private openSpot(cx: number, cz: number, radius: number): { x: number; z: number } {
    for (let i = 0; i < 60; i++) {
      const a = this.random() * Math.PI * 2;
      const r = Math.sqrt(this.random()) * radius;
      const x = cx + Math.cos(a) * r;
      const z = cz + Math.sin(a) * r;
      const blocked = this.map.boxes.some(
        (b) => b.kind !== "roof" && Math.abs(x - b.x) < b.hx + 0.6 && Math.abs(z - b.z) < b.hz + 0.6,
      );
      if (!blocked) return { x, z };
    }
    return { x: cx, z: cz };
  }

  roster(): RosterEntry[] {
    return this.soldiers.map(({ id, team, role, name, zone }) => ({ id, team, role, name, zone }));
  }

  // -- Simulation ------------------------------------------------------------

  step(): void {
    this.tick++;
    if (this.phase !== "playing" && this.tick >= this.roundEndTick) this.startRound();
    this.checkHost();

    for (const p of this.players.values()) {
      const current = p.soldier === null ? null : this.soldiers[p.soldier];
      if (!current || current.life !== Life.Active) this.assignFreeSoldier(p);
      this.stepPlayer(p);
    }
    for (const s of this.soldiers) {
      if (s.controller === NOBODY) this.stepAi(s);
      if (s.life === Life.Downed && this.phase === "playing" && --s.bleedOut <= 0) {
        s.life = Life.Dead;
        this.events.push({ k: "down", id: s.id, by: s.id, dead: true, zone: "body" });
      }
    }
    this.fleet.step();
    this.remember();
    if (this.phase === "playing") this.checkRoundEnd();
  }

  private stepPlayer(p: Player): void {
    // One input per tick on average. Saved credit lets a late burst catch up without
    // letting a modified client run faster than real time.
    p.credit = Math.min(p.credit + 1, 8);
    let budget = p.queue.length > 2 ? 2 : 1;
    while (budget-- > 0 && p.credit >= 1 && p.queue.length > 0) {
      const { input, view } = p.queue.shift()!;
      p.credit--;
      p.ack = input.seq;
      const s = p.soldier === null ? null : this.soldiers[p.soldier];
      if (s?.life === Life.Active) this.applyInput(s, input, view);
    }
  }

  private stepAi(s: Soldier): void {
    if (s.life !== Life.Active) return;
    const b = s.body;
    const fresh = s.aiInput && this.tick - s.aiInputTick <= AI_INPUT_EXPIRY_TICKS;
    const want = fresh ? s.aiInput! : idleInput(b);
    this.applyInput(
      s,
      {
        ...want,
        yaw: turnToward(b.yaw, want.yaw, AI_TURN_RATE * DT),
        pitch: b.pitch + clamp(want.pitch - b.pitch, -AI_TURN_RATE * DT, AI_TURN_RATE * DT),
      },
      this.tick,
    );
    // AI soldiers always keep one spare magazine, so a long fight can't stall with everyone empty.
    b.reserve = Math.max(b.reserve, WEAPONS[s.role].magazine);
  }

  private applyInput(s: Soldier, input: Input, view: number): void {
    if (has(input.buttons & ~s.body.buttons, Button.Ride) && !this.canRevive(s)) this.fleet.toggle(s);
    const ride = this.fleet.rideOf(s.id);
    if (ride) {
      s.useProgress = 0;
      if (this.fleet.control(s, ride, input)) this.shoot(s, view);
      return;
    }
    const busy = has(input.buttons, Button.Use) && this.stepUse(s);
    if (!busy) s.useProgress = 0;
    const applied = busy ? { ...input, mx: 0, mz: 0, buttons: input.buttons & ~Button.Fire } : input;
    const { fired } = stepBody(this.map, s.body, s.role, applied);
    this.fleet.keepClear(s.body);
    if (fired) this.shoot(s, view);
  }

  /** Helping a downed teammate comes before getting into a vehicle. */
  private canRevive(s: Soldier): boolean {
    return this.soldiers.some(
      (o) => o.team === s.team && o.life === Life.Downed && distance2d(o.body, s.body) <= USE_RANGE,
    );
  }

  /** Revive or heal the nearest teammate in reach. Returns true while doing so. */
  private stepUse(s: Soldier): boolean {
    let patient: Soldier | null = null;
    for (const o of this.soldiers) {
      if (o === s || o.team !== s.team || distance2d(o.body, s.body) > USE_RANGE) continue;
      if (Math.abs(o.body.y - s.body.y) > 1.5) continue;
      const needsHeal = o.life === Life.Active && o.hp < MAX_HP && s.role === "medic";
      if (o.life !== Life.Downed && !needsHeal) continue;
      if (!patient || (o.life === Life.Downed && patient.life !== Life.Downed)) patient = o;
    }
    if (!patient) return false;
    if (patient.life === Life.Active) {
      patient.hp = Math.min(MAX_HP, patient.hp + HEAL_PER_SECOND * DT);
      s.useProgress = patient.hp / MAX_HP;
      return true;
    }
    s.useProgress += DT / (s.role === "medic" ? REVIVE_SECONDS.medic : REVIVE_SECONDS.other);
    if (s.useProgress >= 1) {
      s.useProgress = 0;
      patient.life = Life.Active;
      patient.hp = s.role === "medic" ? 70 : 35;
      patient.body.stance = Stance.Crouch;
      this.events.push({ k: "revived", id: patient.id, by: s.id });
    }
    return true;
  }

  private shoot(s: Soldier, view: number): void {
    const { targets, vehicles } = this.rewind(view);
    const b = s.body;
    // Riders see their vehicle where it was drawn, so shoot from there too.
    const ride = this.fleet.rideOf(s.id);
    const seat = ride && vehicles[ride.vehicle.id];
    if (seat) Object.assign(b, seatPoint(seat, ride.vehicle.kind, ride.seat));
    const muzzle = muzzlePosition(b);
    let dir = aimDirection(b.yaw, b.pitch);
    if (s.controller !== NOBODY) {
      // Players aim along the camera line, so converge the bullet on what the reticle covers.
      const eye = sightOrigin(this.map, b);
      const sight = this.trace(eye, dir, s, targets, vehicles);
      const point = pointAlong(eye, dir, Math.max(sight.t, 1.5));
      dir = normalize({ x: point.x - muzzle.x, y: point.y - muzzle.y, z: point.z - muzzle.z });
    }
    dir = this.scatter(dir, b.spread);
    applyKick(b, s.role);

    const hit = this.trace(muzzle, dir, s, targets, vehicles);
    const end = pointAlong(muzzle, dir, hit.t);
    this.events.push({
      k: "shot",
      id: s.id,
      from: [round(muzzle.x, 2), round(muzzle.y, 2), round(muzzle.z, 2)],
      to: [round(end.x, 2), round(end.y, 2), round(end.z, 2)],
      hit: hit.soldier ? "flesh" : hit.vehicle ? "metal" : (hit.world?.kind ?? "none"),
    });
    if (hit.soldier) this.damage(hit.soldier, WEAPONS[s.role].damage * ZONE_DAMAGE[hit.zone], hit.zone, s);
    else if (hit.vehicle) this.fleet.shot(hit.vehicle, WEAPONS[s.role].damage, s);
  }

  private trace(o: Vec3, d: Vec3, shooter: Soldier, targets: Map<number, Target>, vehicles: Pose[]) {
    const world: WorldHit | null = raycastWorld(this.map, o, d, WEAPON_RANGE);
    let t = world?.t ?? WEAPON_RANGE;
    const metal = this.fleet.raycast(o, d, t, shooter, vehicles);
    if (metal) t = metal.t;
    let soldier: Soldier | null = null;
    let zone: HitZone = "body";
    for (const other of this.soldiers) {
      if (other.team === shooter.team || other.life !== Life.Active) continue;
      const hit = raySoldier(o, d, targets.get(other.id) ?? targetOf(other));
      if (hit && hit.t < t) {
        t = hit.t;
        soldier = other;
        zone = hit.zone;
      }
    }
    return { t, world, soldier, zone, vehicle: soldier ? null : (metal?.vehicle ?? null) };
  }

  private scatter(d: Vec3, spread: number): Vec3 {
    const a = this.random() * Math.PI * 2;
    const r = Math.sqrt(this.random()) * Math.tan(spread);
    const flat = Math.hypot(d.x, d.z) || 1e-6;
    const right = { x: -d.z / flat, z: d.x / flat };
    const up = { x: -right.z * d.y, y: right.z * d.x - right.x * d.z, z: right.x * d.y };
    const sx = Math.cos(a) * r;
    const sy = Math.sin(a) * r * Math.sign(up.y || 1);
    return normalize({
      x: d.x + right.x * sx + up.x * sy,
      y: d.y + up.y * sy,
      z: d.z + right.z * sx + up.z * sy,
    });
  }

  private damage(s: Soldier, amount: number, zone: HitZone, by: Soldier): void {
    if (this.phase !== "playing") return;
    const dmg = Math.round(amount);
    s.hp = Math.max(0, s.hp - dmg);
    this.events.push({ k: "hit", id: s.id, by: by.id, zone, dmg });
    if (s.hp > 0) return;
    // Squad members can be revived. Garrison enemies can't.
    const dead = s.zone !== undefined;
    s.life = dead ? Life.Dead : Life.Downed;
    s.bleedOut = BLEED_OUT_TICKS;
    s.useProgress = 0;
    s.body.vx = 0;
    s.body.vz = 0;
    s.body.buttons = 0;
    this.fleet.eject(s);
    this.events.push({ k: "down", id: s.id, by: by.id, dead, zone });
  }

  private blast(at: Vec3, source: Vehicle, by: Soldier | null): void {
    this.events.push({ k: "blast", at: [round(at.x, 2), round(at.y, 2), round(at.z, 2)] });
    const from = { ...at, y: at.y + 0.5 };
    for (const s of this.soldiers) {
      if (s.life !== Life.Active) continue;
      const chest = { x: s.body.x, y: s.body.y + 1, z: s.body.z };
      const d = Math.hypot(chest.x - from.x, chest.y - from.y, chest.z - from.z);
      const aboard = source.seats.includes(s.id);
      if (!aboard && (d > BLAST_RADIUS || !hasLineOfSight(this.map, from, chest))) continue;
      this.damage(s, BLAST_DAMAGE * (aboard ? 1 : 1 - d / BLAST_RADIUS), "body", by ?? s);
    }
    this.fleet.shock(at, BLAST_RADIUS, source);
  }

  private remember(): void {
    this.history.push({
      tick: this.tick,
      targets: new Map(this.soldiers.map((s) => [s.id, targetOf(s)])),
      vehicles: this.fleet.poses(),
    });
    if (this.history.length > HISTORY_TICKS) this.history.shift();
  }

  /** Soldiers and vehicles as the shooter saw them, up to a third of a second ago. */
  private rewind(view: number): { targets: Map<number, Target>; vehicles: Pose[] } {
    const wanted = clamp(view, this.tick - MAX_REWIND_TICKS, this.tick);
    let best = this.history.at(-1);
    let gap = Infinity;
    for (const h of this.history) {
      const d = Math.abs(h.tick - wanted);
      if (d < gap) {
        gap = d;
        best = h;
      }
    }
    return best ?? { targets: new Map(), vehicles: [] };
  }

  private checkRoundEnd(): void {
    const standing = (t: Team) => this.soldiers.some((s) => s.team === t && s.life === Life.Active);
    const [a, b] = [standing(0), standing(1)];
    if (a && b) return;
    this.phase = a ? "won0" : "won1";
    this.roundEndTick = this.tick + ROUND_BREAK_TICKS;
  }

  // -- Snapshots -------------------------------------------------------------

  takeEvents(): GameEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }

  rows(): SoldierRow[] {
    return this.soldiers.map((s) => [
      s.id,
      round(s.body.x, 3),
      round(s.body.y, 3),
      round(s.body.z, 3),
      round(s.body.yaw, 3),
      round(s.body.pitch, 3),
      s.body.stance,
      s.life,
      s.body.buttons,
      Math.ceil(s.hp),
      s.controller,
      s.body.reloading > 0 ? 1 : 0,
      round(s.useProgress, 2),
    ]);
  }

  carState(playerId: number): VehicleState | null {
    const soldier = this.players.get(playerId)?.soldier ?? null;
    return soldier === null ? null : this.fleet.carOf(soldier);
  }

  ownState(playerId: number): OwnState | null {
    const p = this.players.get(playerId);
    if (!p || p.soldier === null) return null;
    return { ...this.soldiers[p.soldier].body, id: p.soldier, ack: p.ack };
  }
}

const targetOf = (s: Soldier): Target => ({
  x: s.body.x,
  y: s.body.y,
  z: s.body.z,
  yaw: s.body.yaw,
  stance: s.body.stance,
  life: s.life,
});

const idleInput = (b: Body): Input => ({
  seq: 0,
  mx: 0,
  mz: 0,
  yaw: b.yaw,
  pitch: b.pitch,
  buttons: b.buttons & Button.LeftShoulder,
  stance: b.stance,
});

function normalize(v: Vec3): Vec3 {
  const len = Math.hypot(v.x, v.y, v.z) || 1;
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}
