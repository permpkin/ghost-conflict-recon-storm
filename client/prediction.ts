import type { CoverSolid } from "../shared/cover";
import { Dive } from "../shared/dive";
import { type Emplacement, KITS, stepAside, stepGunner } from "../shared/kits";
import type { Guns } from "../shared/loadout";
import type { GameMap } from "../shared/map";
import { lerp } from "../shared/math";
import type { OwnState } from "../shared/protocol";
import { applyKick, type Body, DT, type Input, stepBody, stepRider } from "../shared/soldier";
import { type Duty, type Pose, pushClear, type VehicleKind } from "../shared/vehicle";

/** Values that are smoothed between ticks and after corrections. */
const EASED = ["x", "y", "z", "lean", "twist", "tilt", "rise", "coverX", "coverZ"] as const;

/** Moves our own soldier immediately, then replays unconfirmed inputs over each server state. */
export class Predictor {
  soldier: number | null = null;
  body: Body | null = null;
  /** Set while in a vehicle seat, where the vehicle moves us. */
  ride: { duty: Duty; speed: number } | null = null;
  /** Vehicles to walk around. */
  obstacles: { pose: Pose; kind: VehicleKind }[] = [];
  /** The same ones as something to take cover behind. */
  covers: readonly CoverSolid[] = [];
  /** Guns to walk around, and the one we are manning. */
  guns: readonly Emplacement[] = [];
  post: { gun: Emplacement; rounds: number } | null = null;
  private previous: Body | null = null;
  private pending: Input[] = [];
  /** Leftover correction, faded out so small errors don't show as jumps. */
  private readonly error = { x: 0, y: 0, z: 0, lean: 0, twist: 0, tilt: 0, rise: 0, coverX: 0, coverZ: 0 };

  constructor(
    private readonly map: GameMap,
    private readonly gunsOf: (id: number) => Guns,
  ) {}

  /** Returns true when the shot should be shown right away. */
  apply(input: Input): boolean {
    if (!this.body || this.soldier === null) return false;
    this.pending.push(input);
    if (this.pending.length > 60) this.pending.shift();
    this.previous = { ...this.body };
    return this.advance(this.body, input);
  }

  private advance(body: Body, input: Input): boolean {
    const guns = this.gunsOf(this.soldier!);
    const { ride, post } = this;
    if (post) {
      const fired = stepGunner(this.map, body, post.gun, post.rounds, input);
      if (fired) body.spread += KITS[post.gun.kind].fires.gun?.kick ?? 0;
      return fired;
    }
    const fired = ride
      ? stepRider(body, guns, input, ride.speed, ride.duty)
      : stepBody(this.map, body, guns, input, this.covers).fired;
    if (!ride) {
      for (const o of this.obstacles) pushClear(body, o.pose, o.kind);
      for (const g of this.guns) stepAside(body, g);
    }
    const turret = ride?.duty.turret;
    if (fired && turret) body.spread += turret.gun.kick;
    else if (fired) applyKick(body, guns);
    return fired;
  }

  /** Returns true when we now control a different soldier. */
  reconcile(state: OwnState | null): boolean {
    if (!state) {
      const changed = this.soldier !== null;
      this.soldier = null;
      this.body = this.previous = null;
      this.pending = [];
      return changed;
    }
    const { id, ack, ...body } = state;
    const changed = id !== this.soldier;
    this.pending = this.pending.filter((i) => i.seq > ack);
    this.soldier = id;
    if (changed || !this.body || !this.previous) {
      this.pending = [];
      this.clearError();
      this.previous = { ...body };
      this.body = body;
      return changed;
    }
    const before = this.body;
    for (const input of this.pending) this.advance(body, input);
    for (const k of EASED) {
      const d = before[k] - body[k];
      this.previous[k] -= d;
      this.error[k] += d;
    }
    if (Math.hypot(this.error.x, this.error.y, this.error.z) > 2.5) {
      this.clearError();
    }
    this.body = body;
    return false;
  }

  private clearError(): void {
    for (const k of EASED) this.error[k] = 0;
  }

  /** Position to draw, `alpha` of the way from the last tick to the current one. */
  view(alpha: number, dt: number): Body | null {
    if (!this.body || !this.previous) return null;
    const fade = Math.exp(-10 * dt);
    const out = { ...this.body };
    for (const k of EASED) {
      this.error[k] *= fade;
      out[k] = lerp(this.previous[k], this.body[k], alpha) + this.error[k];
    }
    if (out.dive !== Dive.None) out.diveTime = Math.max(0, out.diveTime - (1 - alpha) * DT);
    return out;
  }
}
