import { LIE_TIME, type Push, RISE_TIME } from "./impact";
import { type Box, type GameMap, raycastWorld, standingHeight } from "./map";
import { clamp, distance2d, type Vec3 } from "./math";
import { NOBODY, round, type Team, type VehicleRow } from "./protocol";
import { headingOf, yawQuat } from "./quat";
import { type Body, BODY_RADIUS, Button, has, type Input, Life, MAX_HP, Stance, stepRider, TICK_RATE } from "./soldier";
import {
  applyImpulse,
  cloneVehicle,
  collideVehicles,
  createVehicle,
  type Drive,
  isOverturned,
  outline,
  PARKED,
  type Pose,
  pushClear,
  type Ram,
  rayVehicle,
  seatPoint,
  stepVehicle,
  velocityAt,
  VEHICLE_KINDS,
  type VehicleKind,
  type VehicleState,
  VEHICLES,
} from "./vehicle";
import type { Soldier } from "./world";

export const BOARD_RANGE = 1.7;
const BOARD_SPEED = 3;
/** Getting out faster than this means a fall. */
const TUMBLE_SPEED = 7;
const BURN_TICKS = 4 * TICK_RATE;
const REST_TICKS = TICK_RATE;
/** A driver whose connection stalls keeps control for this long before the vehicle coasts. */
const COAST_AFTER_TICKS = 6;
const RUN_OVER_COOLDOWN = TICK_RATE / 2;

export const VehicleStatus = { Fine: 0, Burning: 1, Wreck: 2 } as const;
export type VehicleStatusId = 0 | 1 | 2;

export interface Vehicle {
  id: number;
  kind: VehicleKind;
  state: VehicleState;
  hp: number;
  status: VehicleStatusId;
  /** Soldier in each seat, or null. The first seat drives. */
  seats: (number | null)[];
  /** Last team to use it. Its own side can't shoot it up by accident. */
  team: Team;
  burning: number;
  attacker: Soldier | null;
  /** Answers for what the vehicle hits, even after getting out. */
  driver: Soldier | null;
  /** Ticks since the driver last steered, and since it last moved. */
  idle: number;
  rest: number;
}

export interface Ride {
  vehicle: Vehicle;
  seat: number;
}

interface Hooks {
  hurt(s: Soldier, amount: number, by: Soldier, push: Push): void;
  ram(box: Box, at: Vec3, velocity: Vec3, mass: number, by: Soldier): { broke: boolean; loss: number };
  explode(at: Vec3, by: Soldier): void;
}

/** Vehicles of one round: who sits where, driving, crashes and damage. Server only. */
export class Fleet {
  readonly vehicles: Vehicle[];
  private readonly runOver = new Map<number, number>();
  private tick = 0;

  constructor(
    private readonly map: GameMap,
    private readonly soldiers: readonly Soldier[],
    private readonly hooks: Hooks,
  ) {
    this.vehicles = map.vehicles.map(({ kind, x, z, yaw, team }, id) => ({
      id,
      kind,
      state: createVehicle(map, kind, x, z, yaw),
      hp: VEHICLES[kind].hp,
      status: VehicleStatus.Fine,
      seats: VEHICLES[kind].seats.map(() => null),
      team,
      burning: 0,
      attacker: null,
      driver: null,
      idle: 0,
      rest: 0,
    }));
  }

  rideOf(soldier: number): Ride | null {
    for (const vehicle of this.vehicles) {
      const seat = vehicle.seats.indexOf(soldier);
      if (seat >= 0) return { vehicle, seat };
    }
    return null;
  }

  // -- Getting in and out ------------------------------------------------------

  /** Get out when riding, otherwise get into the nearest vehicle in reach. */
  toggle(s: Soldier): void {
    const ride = this.rideOf(s.id);
    if (ride) {
      this.leave(s, ride);
      return;
    }
    let best: Vehicle | null = null;
    let bestGap = BOARD_RANGE;
    for (const v of this.vehicles) {
      if (v.status !== VehicleStatus.Fine || Math.abs(v.state.y - s.body.y) > 2.5) continue;
      const { gap } = outline(v.state, v.kind, s.body.x, s.body.z);
      if (gap < bestGap) {
        best = v;
        bestGap = gap;
      }
    }
    if (best) this.board(s, best);
  }

  private board(s: Soldier, v: Vehicle): void {
    const { x, y, z } = v.state.v;
    if (Math.hypot(x, y, z) > BOARD_SPEED) return;
    const riders = v.seats.filter((id) => id !== null).map((id) => this.soldiers[id]);
    if (riders.some((r) => r.team !== s.team)) return;
    if (isOverturned(v.state)) {
      if (riders.length === 0) this.setUpright(v);
      return;
    }
    const human = s.controller !== NOBODY;
    // The wheel is for players. AI squad mates only ride along.
    let seat = v.seats.findIndex((id, i) => id === null && (human || i > 0));
    if (human && v.seats[0] !== null && this.soldiers[v.seats[0]].controller === NOBODY) {
      if (seat >= 0) v.seats[seat] = v.seats[0];
      else this.leave(this.soldiers[v.seats[0]], { vehicle: v, seat: 0 });
      seat = 0;
    } else if (human && seat < 0) {
      // A full vehicle always has room for a player while an AI holds a seat.
      seat = v.seats.findLastIndex((id) => id !== null && this.soldiers[id].controller === NOBODY);
      if (seat >= 0) this.leave(this.soldiers[v.seats[seat]!], { vehicle: v, seat });
    }
    if (seat < 0) return;
    v.seats[seat] = s.id;
    v.team = s.team;
    v.idle = v.rest = 0;
    s.useProgress = 0;
    this.seatRider(s, v, seat);
  }

  /** Slide over to the wheel when no player has it. */
  private takeWheel(s: Soldier, { vehicle, seat }: Ride): void {
    const driver = vehicle.seats[0];
    if (seat === 0 || (driver !== null && this.soldiers[driver].controller !== NOBODY)) return;
    vehicle.seats[seat] = driver;
    vehicle.seats[0] = s.id;
    vehicle.idle = vehicle.rest = 0;
  }

  /** Remove a soldier from their seat, for example when they go down. */
  eject(s: Soldier): void {
    const ride = this.rideOf(s.id);
    if (ride) this.leave(s, ride);
  }

  private leave(s: Soldier, { vehicle, seat }: Ride): void {
    vehicle.seats[seat] = null;
    vehicle.rest = 0;
    const spot = this.exitSpot(vehicle, seat);
    const b = s.body;
    b.x = spot.x;
    b.z = spot.z;
    b.y = standingHeight(this.map, spot.x, spot.z, vehicle.state.y);
    b.vx = vehicle.state.v.x;
    b.vz = vehicle.state.v.z;
    b.vy = 0;
    b.stance = Stance.Stand;
    if (Math.hypot(b.vx, b.vz) < TUMBLE_SPEED) return;
    b.knock = LIE_TIME + RISE_TIME;
    b.fall = Math.atan2(-b.vx, -b.vz);
  }

  /** Clear ground beside the seat, trying the near side first. */
  private exitSpot(v: Vehicle, seat: number): { x: number; z: number } {
    const spec = VEHICLES[v.kind];
    const { at } = spec.seats[seat];
    const { half } = spec.hull;
    const yaw = headingOf(v.state.q);
    const [sin, cos] = [Math.sin(yaw), Math.cos(yaw)];
    const near = Math.sign(at.x) * (half.x + 0.75);
    const tries = [
      [near, at.z],
      [-near, at.z],
      [near, 0],
      [-near, 0],
      [0, half.z + 1],
      [0, -half.z - 1],
    ].map(([x, z]) => ({ x: v.state.x + x * cos + z * sin, z: v.state.z - x * sin + z * cos }));
    return tries.find((p) => this.isClear(v, p)) ?? tries[4];
  }

  private isClear(v: Vehicle, p: { x: number; z: number }): boolean {
    const { x, y, z } = v.state;
    const edge = this.map.size / 2 - 4;
    if (Math.abs(p.x) > edge || Math.abs(p.z) > edge) return false;
    const blocked = this.map.boxes.some(
      (b) =>
        b.kind !== "roof" &&
        Math.abs(p.x - b.x) < b.hx + BODY_RADIUS &&
        Math.abs(p.z - b.z) < b.hz + BODY_RADIUS &&
        Math.abs(y - b.y) < b.hy + 1.5,
    );
    if (blocked) return false;
    if (this.vehicles.some((o) => o !== v && outline(o.state, o.kind, p.x, p.z).gap < BODY_RADIUS)) return false;
    // Never step out through a wall.
    const d = Math.hypot(p.x - x, p.z - z);
    const dir = { x: (p.x - x) / d, y: 0, z: (p.z - z) / d };
    const from = { x, y: y + 0.7, z };
    const hit = raycastWorld(this.map, from, dir, d);
    return !hit || hit.kind === "ground";
  }

  private setUpright(v: Vehicle): void {
    const { state } = v;
    state.q = yawQuat(headingOf(state.q));
    state.y = standingHeight(this.map, state.x, state.z, state.y) + VEHICLES[v.kind].ride + 0.5;
    state.v = { x: 0, y: 0, z: 0 };
    state.w = { x: 0, y: 0, z: 0 };
    v.rest = 0;
  }

  // -- Driving -------------------------------------------------------------------

  /** Apply one input from someone in a seat. Returns true when they fired. */
  control(s: Soldier, ride: Ride, input: Input): boolean {
    const { vehicle } = ride;
    const pressed = input.buttons & ~s.body.buttons;
    if (has(pressed, Button.Handbrake)) this.takeWheel(s, ride);
    const { v } = vehicle.state;
    const driving = vehicle.seats[0] === s.id;
    const fired = stepRider(s.body, s.role, input, Math.hypot(v.x, v.z), driving);
    if (driving && s.controller !== NOBODY) {
      vehicle.idle = 0;
      this.advance(vehicle, driveFrom(input));
    }
    return fired;
  }

  private advance(v: Vehicle, drive: Drive): void {
    const usable = v.status !== VehicleStatus.Wreck;
    const driver = (v.driver = this.driverOf(v) ?? v.driver);
    const ram: Ram | undefined = driver
      ? (box, at, velocity, mass) => this.hooks.ram(box, at, velocity, mass, driver)
      : undefined;
    const knock = stepVehicle(this.map, v.state, v.kind, usable ? drive : PARKED, ram);
    if (knock > 7) this.damage(v, (knock - 7) * 45, null);
  }

  /** Run after every soldier has moved. */
  step(): void {
    this.tick++;
    for (const v of this.vehicles) {
      const driven = v.seats[0] !== null && this.soldiers[v.seats[0]].controller !== NOBODY;
      if (v.idle++ > (driven ? COAST_AFTER_TICKS : 0) && v.rest < REST_TICKS) this.advance(v, PARKED);
      const { v: speed, w: turn } = v.state;
      const moving = Math.hypot(speed.x, speed.y, speed.z) > 0.2 || Math.hypot(turn.x, turn.y, turn.z) > 0.1;
      v.rest = moving || (driven && v.idle <= 1) ? 0 : v.rest + 1;
      if (v.status === VehicleStatus.Burning && --v.burning <= 0) this.explode(v);
    }
    this.crash();
    for (const v of this.vehicles) {
      this.hitPeople(v);
      v.seats.forEach((id, seat) => id !== null && this.seatRider(this.soldiers[id], v, seat));
    }
  }

  private crash(): void {
    for (const [i, a] of this.vehicles.entries()) {
      for (const b of this.vehicles.slice(i + 1)) {
        if (a.rest >= REST_TICKS && b.rest >= REST_TICKS) continue;
        const knock = collideVehicles(a.state, a.kind, b.state, b.kind);
        if (knock > 0.3) a.rest = b.rest = 0;
        if (knock > 5) {
          this.damage(a, (knock - 5) * 45, this.driverOf(b));
          this.damage(b, (knock - 5) * 45, this.driverOf(a));
        }
      }
    }
  }

  private driverOf(v: Vehicle): Soldier | null {
    return v.seats[0] === null ? null : this.soldiers[v.seats[0]];
  }

  private seatRider(s: Soldier, v: Vehicle, seat: number): void {
    const p = seatPoint(v.state, v.kind, seat);
    Object.assign(s.body, { x: p.x, y: p.y, z: p.z, vx: 0, vy: 0, vz: 0, stance: Stance.Crouch, lean: 0, stagger: 0, knock: 0, poise: 1, coverX: 0, coverZ: 0 });
  }

  /** Move someone on foot out of any vehicle they are touching. */
  keepClear(b: Body): void {
    for (const v of this.vehicles) pushClear(b, v.state, v.kind);
  }

  private hitPeople(v: Vehicle): void {
    const { v: speed } = v.state;
    if (Math.hypot(speed.x, speed.z) < 2.5) return;
    const driver = this.driverOf(v);
    for (const s of this.soldiers) {
      if (s.life !== Life.Active || v.seats.includes(s.id) || this.rideOf(s.id)) continue;
      const { x, z } = s.body;
      if (!pushClear(s.body, v.state, v.kind)) continue;
      const { nx, nz } = outline(v.state, v.kind, x, z);
      const at = velocityAt(v.state, { x: x - v.state.x, y: 0, z: z - v.state.z });
      const closing = at.x * nx + at.z * nz;
      if (closing < 2) continue;
      s.body.vx = at.x + nx;
      s.body.vz = at.z + nz;
      if (!driver || driver.team === s.team || (this.runOver.get(s.id) ?? 0) > this.tick) continue;
      this.runOver.set(s.id, this.tick + RUN_OVER_COOLDOWN);
      const push = {
        at: { x: x - nx * 0.2, y: s.body.y + 0.9, z: z - nz * 0.2 },
        dir: { x: at.x / closing, y: 0, z: at.z / closing },
        force: Math.min(5, closing * 0.5),
      };
      this.hooks.hurt(s, (closing - 1) * 15, driver, push);
    }
  }

  // -- Damage --------------------------------------------------------------------

  /** Nearest bodywork along a ray. Riders shoot past their own vehicle. */
  raycast(o: Vec3, d: Vec3, max: number, shooter: Soldier, poses: readonly Pose[]): { t: number; vehicle: Vehicle } | null {
    let best: { t: number; vehicle: Vehicle } | null = null;
    for (const vehicle of this.vehicles) {
      if (vehicle.seats.includes(shooter.id)) continue;
      const t = rayVehicle(o, d, poses[vehicle.id] ?? vehicle.state, vehicle.kind, max);
      if (t < (best?.t ?? max)) best = { t, vehicle };
    }
    return best;
  }

  shot(v: Vehicle, damage: number, by: Soldier): void {
    if (v.team !== by.team) this.damage(v, damage * 0.5, by);
  }

  /** Shove and damage vehicles near an explosion. */
  shock(at: Vec3, radius: number, damage: number, by: Soldier): void {
    for (const v of this.vehicles) {
      if (v.status === VehicleStatus.Wreck) continue;
      const d = Math.hypot(v.state.x - at.x, v.state.y - at.y, v.state.z - at.z);
      if (d > radius + 2) continue;
      const near = 1 - d / (radius + 2);
      const push = VEHICLES[v.kind].mass * near * 5;
      const dir = { x: (v.state.x - at.x) / (d || 1), z: (v.state.z - at.z) / (d || 1) };
      v.rest = 0;
      applyImpulse(v.state, v.kind, { ...v.state, y: v.state.y - 0.3 }, { x: dir.x * push, y: push * 0.6, z: dir.z * push });
      this.damage(v, near * damage * 4, by);
    }
  }

  private damage(v: Vehicle, amount: number, by: Soldier | null): void {
    if (v.status !== VehicleStatus.Fine) return;
    v.hp = Math.max(0, v.hp - amount);
    if (by) v.attacker = by;
    if (v.hp > 0) return;
    v.status = VehicleStatus.Burning;
    v.burning = BURN_TICKS;
    v.rest = 0;
  }

  private explode(v: Vehicle): void {
    const by = v.attacker ?? v.driver ?? this.soldiers[0];
    v.status = VehicleStatus.Wreck;
    v.rest = 0;
    const { state } = v;
    const at = { x: state.x, y: state.y, z: state.z };
    // Thrown from below and off centre, so the wreck jumps and rolls.
    const lift = VEHICLES[v.kind].mass * 5.5;
    applyImpulse(state, v.kind, { x: at.x + 0.35, y: at.y - 0.4, z: at.z + 0.5 }, { x: 0, y: lift, z: 0 });
    // Nobody aboard gets away with it, however far their seat is from the engine.
    for (const id of v.seats) {
      if (id === null) continue;
      const s = this.soldiers[id];
      this.hooks.hurt(s, MAX_HP, by, { at: { ...at }, dir: { x: 0, y: 1, z: 0 }, force: 5 });
      this.eject(s);
    }
    this.hooks.explode(at, by);
  }

  // -- Snapshots -------------------------------------------------------------------

  poses(): Pose[] {
    return this.vehicles.map(({ state: { x, y, z, q } }) => ({ x, y, z, q: { ...q } }));
  }

  rows(): VehicleRow[] {
    return this.vehicles.map(({ id, kind, state: s, hp, status, seats }) => [
      id,
      VEHICLE_KINDS.indexOf(kind),
      round(s.x, 3),
      round(s.y, 3),
      round(s.z, 3),
      round(s.q.x, 4),
      round(s.q.y, 4),
      round(s.q.z, 4),
      round(s.q.w, 4),
      round(s.steer, 2),
      round(hp / VEHICLES[kind].hp, 2),
      status,
      [...seats],
    ]);
  }

  /** Exact state for the player at the wheel, who predicts it. */
  carOf(soldier: number): VehicleState | null {
    const v = this.vehicles.find((o) => o.seats[0] === soldier);
    return v ? cloneVehicle(v.state) : null;
  }
}

export const driveFrom = (input: Input): Drive => ({
  throttle: clamp(input.mz, -1, 1),
  steer: clamp(input.mx, -1, 1),
  handbrake: has(input.buttons, Button.Handbrake),
});

/** Nearest vehicle someone on foot could get into, by the same rules as the server. */
export function boardable(rows: readonly VehicleRow[], at: { x: number; y: number; z: number }): VehicleRow | null {
  let best: VehicleRow | null = null;
  let bestGap = BOARD_RANGE;
  for (const row of rows) {
    const p = poseOf(row);
    if (row[11] !== VehicleStatus.Fine || distance2d(p, at) > 6 || Math.abs(p.y - at.y) > 2.5) continue;
    const { gap } = outline(p, VEHICLE_KINDS[row[1]], at.x, at.z);
    if (gap < bestGap) {
      best = row;
      bestGap = gap;
    }
  }
  return best;
}

export const poseOf = (r: VehicleRow): Pose => ({
  x: r[2],
  y: r[3],
  z: r[4],
  q: { x: r[5], y: r[6], z: r[7], w: r[8] },
});
