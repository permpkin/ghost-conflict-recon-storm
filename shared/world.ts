import { Fleet } from "./fleet";
import { type Grenade, GRENADE_BLAST, stepGrenade, throwGrenade } from "./grenade";
import { applyImpact, isKnockedDown, type Push, RISE_TIME } from "./impact";
import {
  type Box,
  type GameMap,
  hasLineOfSight,
  MAX_WADE,
  raycastWorld,
  standingHeight,
  terrainHeight,
  waterDepth,
  type WorldHit,
} from "./map";
import { clamp, distance2d, pointAlong, turnToward, type Vec3 } from "./math";
import {
  type GameEvent,
  type GrenadeRow,
  type Mark,
  MAX_PLAYERS,
  type Mode,
  NOBODY,
  type Order,
  type OrderRow,
  ORDERS,
  type OwnState,
  type Phase,
  type PlayerInfo,
  type RosterEntry,
  round,
  type SoldierRow,
  type Team,
} from "./protocol";
import { type Break, Scenery } from "./scenery";
import {
  applyKick,
  type Body,
  Button,
  createBody,
  DT,
  gunDirection,
  has,
  type HitZone,
  type Input,
  Life,
  type LifeId,
  MAX_HP,
  muzzlePosition,
  raySoldier,
  type Role,
  RIDER_CAMERA_RISE,
  sightOrigin,
  SQUAD_ROLES,
  SQUAD_SPACING,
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
const VEHICLE_BLAST: Blast = { radius: 8, power: 1000, damage: 160 };
const DRUM_BLAST: Blast = { radius: 6, power: 1000, damage: 150 };
/** How far a single placed enemy strolls from their spot. */
const GUARD_RADIUS = 4;
const MARK_TICKS = 20 * TICK_RATE;
/** Keeps clear of the map edge, which AI can't walk on. */
const MARK_MARGIN = 6;

const SQUAD_NAMES = [
  ["Mercer", "Boone", "Reyes", "Hale"],
  ["Volkov", "Dragan", "Sokol", "Petrov"],
] as const;

export interface Blast {
  radius: number;
  /** Damage to scenery and to soldiers at the centre. */
  power: number;
  damage: number;
}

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
  /** Standing order, used while AI steers this soldier. */
  order: { kind: Order; by: number; x: number; z: number };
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
  readonly scenery: Scenery;
  readonly players = new Map<number, Player>();
  soldiers: Soldier[] = [];
  fleet!: Fleet;
  tick = 0;
  round = 0;
  phase: Phase = "playing";
  host = NOBODY;

  private hostSince = 0;
  private hostHeardAt = 0;
  private roundEndTick = 0;
  private marks: (Mark & { team: Team; until: number })[] = [];
  private nextMark = 1;
  private events: GameEvent[] = [];
  private grenades: { id: number; by: Soldier; body: Grenade }[] = [];
  private nextGrenade = 1;
  private fuses: { tick: number; at: Vec3; by: Soldier }[] = [];
  private history: { tick: number; targets: Map<number, Target>; vehicles: Pose[] }[] = [];

  constructor(
    readonly mode: Mode,
    private readonly random: () => number = Math.random,
    map: GameMap,
  ) {
    // Damage belongs to this match, so never share the list of solids.
    this.map = { ...map };
    this.scenery = new Scenery(this.map);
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
    s.order = followOrder(p.id);
    p.soldier = s.id;
    return true;
  }

  /** AI teammates an order from this player reaches. */
  private recipients(p: Player, to: number | null): Soldier[] {
    return this.soldiers.filter(
      (s) => s.team === p.team && s.controller === NOBODY && (to === null || s.id === to),
    );
  }

  setOrder(playerId: number, kind: "follow" | "hold", to: number | null): void {
    const p = this.players.get(playerId);
    if (!p) return;
    for (const s of this.recipients(p, to)) s.order = { ...followOrder(p.id), kind };
    this.dropFinishedMarks();
  }

  /** Send AI teammates to a spot. People only see the marker. */
  placeMark(playerId: number, at: Vec3, to: number | null): void {
    const p = this.players.get(playerId);
    if (!p || (to !== null && this.soldiers[to]?.team !== p.team)) return;
    const edge = this.map.size / 2 - MARK_MARGIN;
    const x = round(clamp(at.x, -edge, edge), 2);
    const z = round(clamp(at.z, -edge, edge), 2);
    const y = round(standingHeight(this.map, x, z, at.y), 2);
    for (const s of this.recipients(p, to)) s.order = { kind: "go", by: p.id, x, z };
    this.marks = this.marks.filter((m) => m.by !== p.id);
    this.marks.push({ id: this.nextMark++, by: p.id, to, x, y, z, team: p.team, until: this.tick + MARK_TICKS });
  }

  /** A marker for one AI teammate goes away once they no longer head there. */
  private dropFinishedMarks(): void {
    this.marks = this.marks.filter((m) => {
      if (this.tick >= m.until || !this.players.has(m.by)) return false;
      const s = m.to === null ? null : this.soldiers[m.to];
      if (!s || s.controller !== NOBODY) return true;
      return s.life !== Life.Dead && s.order.kind === "go" && distance2d(s.body, m) > 2;
    });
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
    // Leftover breaks belong to the scenery of the old round.
    this.events = [];
    this.fuses = [];
    this.grenades = [];
    this.scenery.reset();
    this.fleet = new Fleet(this.map, this.soldiers, {
      hurt: (s, amount, by, push) => this.damage(s, amount, "body", by, push),
      ram: (box, at, velocity, mass, by) => this.ram(box, at, velocity, mass, by),
      explode: (at, by) => this.explode(at, by, VEHICLE_BLAST),
    });
    this.marks = [];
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
      order: followOrder(NOBODY),
      aiInput: null,
      aiInputTick: 0,
    };
    this.soldiers.push(s);
    return s;
  }

  private addSquad(team: Team): void {
    const spawn = this.map.spawns[team];
    SQUAD_ROLES.forEach((role, i) =>
      this.addSoldier(team, role, SQUAD_NAMES[team][i], spawn.x + (i - 1.5) * SQUAD_SPACING, spawn.z, spawn.yaw),
    );
  }

  private addEnemies(): void {
    for (const { x, z, radius, count } of this.map.zones) {
      for (let i = 0; i < count; i++) {
        const at = this.openSpot(x, z, radius);
        const s = this.addSoldier(1, this.enemyRole(), "Hostile", at.x, at.z, this.random() * Math.PI * 2);
        s.zone = { x, z, radius };
      }
    }
    for (const { x, z, yaw } of this.map.guards) {
      this.addSoldier(1, this.enemyRole(), "Hostile", x, z, yaw).zone = { x, z, radius: GUARD_RADIUS };
    }
  }

  private enemyRole(): Role {
    const roll = this.random();
    return roll < 0.65 ? "assault" : roll < 0.85 ? "gunner" : "sniper";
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
      const edge = this.map.size / 2 - MARK_MARGIN;
      const outside = Math.abs(x) > edge || Math.abs(z) > edge || waterDepth(this.map, x, z) > MAX_WADE / 2;
      if (!blocked && !outside) return { x, z };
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
    this.stepGrenades();
    this.burnFuses();
    this.dropFinishedMarks();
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
    const down = isKnockedDown(s.body);
    if (has(input.buttons & ~s.body.buttons, Button.Ride) && !down && !this.canRevive(s)) this.fleet.toggle(s);
    const ride = this.fleet.rideOf(s.id);
    if (ride) {
      s.useProgress = 0;
      if (this.fleet.control(s, ride, input)) this.shoot(s, view);
      return;
    }
    const busy = has(input.buttons, Button.Use) && !down && this.stepUse(s);
    if (!busy) s.useProgress = 0;
    const applied = busy ? { ...input, mx: 0, mz: 0, buttons: input.buttons & ~Button.Fire } : input;
    const { fired, thrown } = stepBody(this.map, s.body, s.role, applied);
    this.fleet.keepClear(s.body);
    if (fired) this.shoot(s, view);
    if (thrown === null) return;
    this.grenades.push({ id: this.nextGrenade++, by: s, body: throwGrenade(this.map, s.body, thrown) });
    this.events.push({ k: "throw", id: s.id });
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
      patient.body.knock = RISE_TIME;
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
    let dir = gunDirection(b);
    if (s.controller !== NOBODY) {
      // Players aim along the camera line, so converge the bullet on what the reticle covers.
      const eye = sightOrigin(this.map, b, undefined, ride ? RIDER_CAMERA_RISE : undefined);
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
    const weapon = WEAPONS[s.role];
    if (hit.soldier) {
      const push = { at: end, dir, force: weapon.impact };
      this.damage(hit.soldier, weapon.damage * ZONE_DAMAGE[hit.zone], hit.zone, s, push);
    } else if (hit.vehicle) {
      this.fleet.shot(hit.vehicle, weapon.damage, s);
    } else if (hit.world?.box) {
      this.report(this.scenery.hit(hit.world.box, end, dir, weapon.damage), s);
    }
  }

  // -- Scenery ---------------------------------------------------------------

  /** Drive something heavy into a solid. Take `loss` m/s off its speed and carry on when it broke. */
  ram(box: Box, at: Vec3, velocity: Vec3, mass: number, by: Soldier): { broke: boolean; loss: number } {
    const { broke, loss, breaks } = this.scenery.ram(box, at, velocity, mass);
    this.report(breaks, by);
    if (!broke && box.piece !== undefined) {
      this.events.push({ k: "bump", piece: box.piece, at: roundVec(at), push: roundVec(velocity) });
    }
    return { broke, loss };
  }

  explode(at: Vec3, by: Soldier, blast: Blast = DRUM_BLAST): void {
    this.events.push({ k: "blast", at: roundVec(at), radius: blast.radius, by: by.id });
    const caught: [Soldier, number][] = [];
    for (const s of this.soldiers) {
      if (s.life !== Life.Active) continue;
      const chest = { x: s.body.x, y: s.body.y + 0.6, z: s.body.z };
      const d = Math.hypot(chest.x - at.x, chest.y - at.y, chest.z - at.z);
      if (d >= blast.radius) continue;
      // Solid cover takes most of the blast, judged before that cover breaks.
      const open = hasLineOfSight(this.map, { ...at, y: at.y + 0.4 }, chest);
      caught.push([s, (1 - d / blast.radius) * (open ? 1 : 0.2)]);
    }
    this.report(this.scenery.blast(at, blast.radius, blast.power), by);
    for (const [s, share] of caught) {
      const { x, y, z } = s.body;
      const dir = normalize({ x: x - at.x, y: 0.5, z: z - at.z });
      const chest = { x: x - dir.x * 0.2, y: y + 1, z: z - dir.z * 0.2 };
      this.damage(s, blast.damage * share, "body", by, { at: chest, dir, force: 6 * share });
    }
    this.fleet.shock(at, blast.radius, blast.damage, by);
  }

  private report(breaks: Break[], by: Soldier): void {
    for (const b of breaks) {
      this.events.push({ k: "break", ...b, push: roundVec(b.push), origin: b.origin && roundVec(b.origin) });
      const { x, y, z, kind } = this.scenery.pieces[b.piece].whole;
      if (kind !== "barrel") continue;
      // Drums set off by another explosion follow a moment later.
      this.fuses.push({ tick: this.tick + (b.origin ? 4 : 0), at: { x, y, z }, by });
    }
  }

  private stepGrenades(): void {
    for (const g of this.grenades) stepGrenade(this.map, g.body, this.fleet.vehicles);
    const due = this.grenades.filter((g) => g.body.fuse <= 0);
    this.grenades = this.grenades.filter((g) => g.body.fuse > 0);
    for (const g of due) this.explode(g.body.p, g.by, GRENADE_BLAST);
  }

  grenadeRows(): GrenadeRow[] {
    return this.grenades.map(({ id, body: { p } }) => [id, round(p.x, 2), round(p.y, 2), round(p.z, 2)]);
  }

  private burnFuses(): void {
    const due = this.fuses.filter((f) => f.tick <= this.tick);
    this.fuses = this.fuses.filter((f) => f.tick > this.tick);
    for (const f of due) this.explode(f.at, f.by);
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

  private damage(s: Soldier, amount: number, zone: HitZone, by: Soldier, push: Push): void {
    if (this.phase !== "playing") return;
    const dmg = Math.round(amount);
    const { at, dir, force } = push;
    s.hp = Math.max(0, s.hp - dmg);
    this.events.push({
      k: "hit",
      id: s.id,
      by: by.id,
      zone,
      dmg,
      at: [round(at.x, 2), round(at.y, 2), round(at.z, 2)],
      dir: [round(dir.x, 2), round(dir.y, 2), round(dir.z, 2)],
      force: round(force, 2),
    });
    applyImpact(s.body, zone, push, WEAPONS[s.role].maxSpread);
    if (s.hp > 0) return;
    // Squad members can be revived. Garrison enemies can't.
    const dead = s.zone !== undefined;
    s.life = dead ? Life.Dead : Life.Downed;
    s.bleedOut = BLEED_OUT_TICKS;
    s.useProgress = 0;
    this.fleet.eject(s);
    Object.assign(s.body, { vx: 0, vz: 0, buttons: 0, lean: 0, twist: 0, tilt: 0, stagger: 0, knock: 0, windup: 0, coverX: 0, coverZ: 0 });
    this.events.push({ k: "down", id: s.id, by: by.id, dead, zone });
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
      round(s.body.lean, 2),
      round(s.body.twist, 3),
      round(s.body.tilt, 3),
      round(s.body.stagger, 2),
      round(s.body.knock, 2),
      round(s.body.fall, 2),
      round(s.body.coverX, 2),
      round(s.body.coverZ, 2),
    ]);
  }

  carState(playerId: number): VehicleState | null {
    const soldier = this.players.get(playerId)?.soldier ?? null;
    return soldier === null ? null : this.fleet.carOf(soldier);
  }

  /** Orders a player should know about: their team's, or everyone's for the AI host. */
  orderRows(playerId: number): OrderRow[] {
    const team = this.players.get(playerId)?.team;
    const out: OrderRow[] = [];
    for (const s of this.soldiers) {
      const { kind, by, x, z } = s.order;
      if (kind === "follow" && by === NOBODY) continue;
      if (s.team === team || playerId === this.host) out.push([s.id, ORDERS.indexOf(kind), by, x, z]);
    }
    return out;
  }

  /** Markers meant for this player, plus their own. */
  marksFor(playerId: number): Mark[] {
    const p = this.players.get(playerId);
    return this.marks
      .filter((m) => m.team === p?.team && (m.to === null || m.by === playerId || m.to === p.soldier))
      .map(({ id, by, to, x, y, z }) => ({ id, by, to, x, y, z }));
  }

  ownState(playerId: number): OwnState | null {
    const p = this.players.get(playerId);
    if (!p || p.soldier === null) return null;
    return { ...this.soldiers[p.soldier].body, id: p.soldier, ack: p.ack };
  }
}

const followOrder = (by: number) => ({ kind: "follow" as Order, by, x: 0, z: 0 });

const targetOf = (s: Soldier): Target => ({
  x: s.body.x,
  y: s.body.y,
  z: s.body.z,
  yaw: s.body.yaw,
  stance: s.body.stance,
  life: s.life,
  lean: s.body.lean,
  knock: s.body.knock,
  fall: s.body.fall,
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

const roundVec = (v: Vec3): Vec3 => ({ x: round(v.x, 2), y: round(v.y, 2), z: round(v.z, 2) });

function normalize(v: Vec3): Vec3 {
  const len = Math.hypot(v.x, v.y, v.z) || 1;
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}
