import * as THREE from "three";
import { type GameMap, raycastWorld, terrainHeight } from "../../shared/map";
import { aimDirection, angleDelta, clamp, damp, pointAlong, type Vec3 } from "../../shared/math";
import { headingOf } from "../../shared/quat";
import { Button, Life, RIDER_CAMERA_RISE, sideOf, sightOrigin } from "../../shared/soldier";
import type { SoldierState } from "../soldier-view";

export const CAMERAS = { follow: "Follow", orbit: "Orbit", overhead: "Overhead", free: "Free" } as const;
export type CameraKind = keyof typeof CAMERAS;

/** Metres from the soldier: closest, usual and farthest. */
const REACH: Record<Exclude<CameraKind, "free">, readonly [number, number, number]> = {
  follow: [1.2, 2.8, 12],
  orbit: [1.5, 6, 40],
  overhead: [8, 28, 90],
};
/** Metres per second in free flight, and with Shift. */
const FLY = [2, 9, 60] as const;
const FAST = 3;
const TURN = 0.0045;

/** The view during a replay. Dragging turns it, the wheel goes closer, and WASD flies the free camera. */
export class ReplayCamera {
  kind: CameraKind = "follow";
  private yaw = 0;
  private pitch = -0.25;
  private side = 1;
  private readonly reach = { follow: REACH.follow[1], orbit: REACH.orbit[1], overhead: REACH.overhead[1] };
  private pace: number = FLY[1];
  private readonly keys = new Set<string>();
  /** The soldier's place when last seen, for when there is nothing to see. */
  private readonly focus = new THREE.Vector3();
  /** Go straight to where the camera belongs instead of gliding there. */
  private cut = true;

  constructor(
    canvas: HTMLCanvasElement,
    private readonly camera: THREE.PerspectiveCamera,
    active: () => boolean,
  ) {
    canvas.addEventListener("pointerdown", (e) => {
      if (active()) canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener("pointermove", (e) => {
      if (!active() || !canvas.hasPointerCapture(e.pointerId)) return;
      this.yaw -= e.movementX * TURN;
      this.pitch = clamp(this.pitch - e.movementY * TURN, -1.5, 1.5);
    });
    canvas.addEventListener("wheel", (e) => {
      if (!active() || e.deltaY === 0) return;
      const step = e.deltaY > 0 ? 1.15 : 1 / 1.15;
      if (this.kind === "free") this.pace = clamp(this.pace / step, FLY[0], FLY[2]);
      else this.reach[this.kind] = clamp(this.reach[this.kind] * step, REACH[this.kind][0], REACH[this.kind][2]);
    }, { passive: true });
    addEventListener("keyup", (e) => this.keys.delete(e.code));
    addEventListener("blur", () => this.keys.clear());
  }

  /** A key went down that may move the camera. */
  press(code: string): void {
    this.keys.add(code);
  }

  /** Free flight starts from the current view. */
  choose(kind: CameraKind): void {
    if (kind === "free") {
      const turn = new THREE.Euler().setFromQuaternion(this.camera.quaternion, "YXZ");
      [this.yaw, this.pitch] = [turn.y, turn.x];
    } else if (kind === "orbit") {
      this.pitch = -0.3;
    }
    this.kind = kind;
    this.cut = true;
  }

  /** Watch someone else, or another moment. */
  jump(): void {
    this.cut = true;
  }

  /** Returns the place that matters most in this view, for shadows. */
  place(dt: number, map: GameMap, s: SoldierState | undefined): Vec3 {
    if (this.kind === "free") return this.fly(dt, map);
    if (s && !s.hidden) this.focus.set(s.x, s.y, s.z);
    if (this.kind === "overhead") {
      const from = { x: this.focus.x, y: this.focus.y + this.reach.overhead, z: this.focus.z };
      this.look(from, this.yaw, -Math.PI / 2 + 0.001);
    } else if (this.kind === "follow" && s && !s.hidden && s.life === Life.Active) {
      this.follow(dt, map, s);
    } else {
      // Nobody aims from the ground, so go round whoever fell.
      const start = { x: this.focus.x, y: this.focus.y + 1, z: this.focus.z };
      this.back(map, start, this.yaw, Math.min(this.pitch, 0.2), Math.max(this.reach[this.kind], this.kind === "follow" ? 4 : 0));
    }
    this.cut = false;
    return this.focus;
  }

  /** Over the shoulder, as when playing. */
  private follow(dt: number, map: GameMap, s: SoldierState): void {
    const riding = s.ride !== undefined;
    const [yaw, pitch] = riding && s.ride!.driving ? [headingOf(s.ride!.q), -0.12] : [s.yaw, s.pitch];
    const ease = this.cut ? 1 : 1 - Math.exp(-14 * dt);
    this.yaw += angleDelta(this.yaw, yaw) * ease;
    this.pitch += (pitch - this.pitch) * ease;
    this.side = this.cut ? sideOf(s.buttons) : damp(this.side, sideOf(s.buttons), 12, dt);
    const start = sightOrigin(map, { ...s, yaw: this.yaw, buttons: s.buttons & ~Button.FirstPerson }, this.side, riding ? RIDER_CAMERA_RISE : undefined);
    this.back(map, start, this.yaw, this.pitch, this.reach.follow * (riding ? 2.4 : 1));
  }

  /** Look along a direction from some way behind a point, in front of any wall in between. */
  private back(map: GameMap, start: Vec3, yaw: number, pitch: number, reach: number): void {
    const forward = aimDirection(yaw, pitch);
    const back = { x: -forward.x, y: -forward.y, z: -forward.z };
    const wall = raycastWorld(map, start, back, reach + 0.25);
    this.look(pointAlong(start, back, wall ? Math.max(0, wall.t - 0.25) : reach), yaw, pitch);
  }

  private fly(dt: number, map: GameMap): Vec3 {
    const axis = (plus: string, minus: string) => (this.keys.has(plus) ? 1 : 0) - (this.keys.has(minus) ? 1 : 0);
    const move = new THREE.Vector3(axis("KeyD", "KeyA"), 0, axis("KeyS", "KeyW")).applyEuler(new THREE.Euler(this.pitch, this.yaw, 0, "YXZ"));
    move.y += axis("KeyE", "KeyQ");
    const speed = this.pace * (this.keys.has("ShiftLeft") ? FAST : 1);
    const p = this.camera.position.clone().addScaledVector(move.clampLength(0, 1), speed * dt);
    const edge = map.size / 2 + 40;
    [p.x, p.z] = [clamp(p.x, -edge, edge), clamp(p.z, -edge, edge)];
    // Levels have rooms below ground.
    p.y = clamp(p.y, map.level ? -100 : terrainHeight(map, p.x, p.z) + 0.3, 150);
    this.look(p, this.yaw, this.pitch);
    return pointAlong(p, aimDirection(this.yaw, this.pitch), 12);
  }

  private look(from: Vec3, yaw: number, pitch: number): void {
    this.camera.position.set(from.x, from.y, from.z);
    this.camera.rotation.set(pitch, yaw, 0, "YXZ");
    this.camera.updateMatrixWorld();
  }
}
