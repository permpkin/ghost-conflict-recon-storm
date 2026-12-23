import * as THREE from "three";
import { driveFrom } from "../shared/fleet";
import type { Scenery } from "../shared/scenery";
import type { Input } from "../shared/soldier";
import { cloneVehicle, type Pose, stepVehicle, type VehicleKind, type VehicleState } from "../shared/vehicle";

/** Moves the vehicle we drive immediately, then replays unconfirmed inputs over each server state. */
export class DrivePredictor {
  private kind: VehicleKind = "jeep";
  private id: number | null = null;
  private state: VehicleState | null = null;
  private previous: VehicleState | null = null;
  private pending: Input[] = [];
  /** Leftover correction, faded out so small errors don't show as jumps. */
  private readonly slip = new THREE.Vector3();
  private readonly twist = new THREE.Quaternion();

  /** Things we expect to have smashed that the server hasn't confirmed yet. */
  private readonly smashed = new Set<number>();

  constructor(private readonly scenery: Scenery) {}

  private step(state: VehicleState, input: Input): void {
    stepVehicle(this.scenery.map, state, this.kind, driveFrom(input), (box, _at, v, mass) => {
      if (box.piece !== undefined && this.smashed.has(box.piece)) return { broke: true, loss: 0 };
      const result = this.scenery.wouldBreak(box, Math.hypot(v.x, v.z), mass);
      if (result.broke && box.piece !== undefined) this.smashed.add(box.piece);
      return result;
    });
  }

  get driving(): number | null {
    return this.id;
  }

  /** Predicted state without smoothing. */
  get current(): VehicleState | null {
    return this.state;
  }

  apply(input: Input): void {
    if (!this.state) return;
    this.pending.push(input);
    if (this.pending.length > 60) this.pending.shift();
    this.previous = cloneVehicle(this.state);
    this.step(this.state, input);
  }

  reconcile(id: number | null, kind: VehicleKind, server: VehicleState | null, ack: number): void {
    if (id === null || !server) {
      this.id = this.state = this.previous = null;
      this.pending = [];
      return;
    }
    const fresh = id !== this.id || !this.state || !this.previous;
    this.id = id;
    this.kind = kind;
    this.pending = fresh ? [] : this.pending.filter((i) => i.seq > ack);
    const next = cloneVehicle(server);
    this.smashed.clear();
    if (fresh) {
      this.state = next;
      this.previous = cloneVehicle(next);
      this.slip.set(0, 0, 0);
      this.twist.identity();
      return;
    }
    const before = this.state!;
    for (const input of this.pending) this.step(next, input);
    const shift = new THREE.Vector3(before.x - next.x, before.y - next.y, before.z - next.z);
    const turn = quat(before).multiply(quat(next).invert());
    this.slip.add(shift);
    this.twist.multiply(turn);
    if (this.slip.length() > 4) {
      this.slip.set(0, 0, 0);
      this.twist.identity();
    }
    const prev = this.previous!;
    prev.x -= shift.x;
    prev.y -= shift.y;
    prev.z -= shift.z;
    const q = turn.invert().multiply(quat(prev));
    prev.q = { x: q.x, y: q.y, z: q.z, w: q.w };
    this.state = next;
  }

  view(alpha: number, dt: number): (Pose & { steer: number }) | null {
    if (!this.state || !this.previous) return null;
    const fade = Math.exp(-9 * dt);
    this.slip.multiplyScalar(fade);
    this.twist.slerp(new THREE.Quaternion(), 1 - fade);
    const at = new THREE.Vector3().copy(this.previous as THREE.Vector3Like).lerp(this.state as THREE.Vector3Like, alpha);
    at.add(this.slip);
    const q = this.twist.clone().multiply(quat(this.previous).slerp(quat(this.state), alpha));
    return { x: at.x, y: at.y, z: at.z, q: { x: q.x, y: q.y, z: q.z, w: q.w }, steer: this.state.steer };
  }
}

export const quat = (p: Pose) => new THREE.Quaternion(p.q.x, p.q.y, p.q.z, p.q.w);
