import * as THREE from "three";

const STEP = 1 / 120;
const GRAVITY = 9.81;
/** How fast swinging dies down, per second. */
const DRAG = 1.3;
/** How fast a foot dragged over the ground is slowed, per second. */
const FRICTION = 14;
/** Further than this in one frame is a jump to another place, not a swing. In metres. */
const JUMP = 3;

export interface Hang {
  /** Shoulder or hip in the world. */
  root: THREE.Vector3;
  /** Where the front of the body is, and the side this limb is on. */
  front: THREE.Vector3;
  out: THREE.Vector3;
  /** Height that the end can't go below. */
  floor: number;
}

/** An arm or leg without strength: two rods and two weights that swing from the body as it moves. */
export class Dangle {
  /** Elbow or knee, and wrist or ankle, in the world. */
  readonly mid = new THREE.Vector3();
  readonly end = new THREE.Vector3();
  private readonly midWas = new THREE.Vector3();
  private readonly endWas = new THREE.Vector3();
  private readonly root = new THREE.Vector3();
  private readonly push = new THREE.Vector3();
  private owed = 0;
  private hanging = false;

  /** Elbows bend with the joint behind the limb (-1), knees with it in front (1). */
  constructor(
    private readonly upper: number,
    private readonly lower: number,
    private readonly bends: 1 | -1,
  ) {}

  /** Take over from wherever the limb is drawn. */
  start(root: THREE.Vector3, mid: THREE.Vector3, end: THREE.Vector3): void {
    if (this.hanging) return;
    this.hanging = true;
    this.owed = 0;
    this.root.copy(root);
    this.midWas.copy(this.mid.copy(mid));
    this.endWas.copy(this.end.copy(end));
  }

  stop(): void {
    this.hanging = false;
  }

  /** Give it a jolt, in metres per second. */
  jolt(v: THREE.Vector3): void {
    this.push.add(v);
  }

  update(dt: number, { root, front, out, floor }: Hang): void {
    const moved = root.clone().sub(this.root);
    if (moved.length() > JUMP) {
      for (const p of [this.root, this.mid, this.midWas, this.end, this.endWas]) p.add(moved);
      moved.set(0, 0, 0);
    }
    this.midWas.addScaledVector(this.push, -STEP * 0.5);
    this.endWas.addScaledVector(this.push, -STEP);
    this.push.set(0, 0, 0);
    this.owed = Math.min(this.owed + dt, 0.1);
    const steps = Math.floor(this.owed / STEP);
    this.owed -= steps * STEP;
    if (steps === 0) return;
    const from = this.root.clone();
    // The air moves along with the body, or limbs would stream behind anyone in a fast vehicle.
    const along = moved.clone().divideScalar(steps);
    for (let i = 1; i <= steps; i++) {
      this.root.lerpVectors(from, root, i / steps);
      this.swing(this.mid, this.midWas, along);
      this.swing(this.end, this.endWas, along);
      for (let pass = 0; pass < 4; pass++) this.hold(front, out, floor);
      if (this.end.y <= floor + 0.001) {
        const grip = Math.exp(-FRICTION * STEP);
        this.endWas.x = this.end.x - (this.end.x - this.endWas.x) * grip;
        this.endWas.z = this.end.z - (this.end.z - this.endWas.z) * grip;
      }
    }
  }

  private swing(p: THREE.Vector3, was: THREE.Vector3, along: THREE.Vector3): void {
    const step = p.clone().sub(was).sub(along).multiplyScalar(Math.exp(-DRAG * STEP)).add(along);
    was.copy(p);
    p.add(step);
    p.y -= GRAVITY * STEP * STEP;
  }

  /** Keep both rods their length, the joint bent the right way, and all of it out of the body and the ground. */
  private hold(front: THREE.Vector3, out: THREE.Vector3, floor: number): void {
    const { root, mid, end } = this;
    for (const p of [mid, end]) p.addScaledVector(out, Math.max(0, 0.03 - p.clone().sub(root).dot(out)));
    const wrong = -this.bends * mid.clone().sub(root).sub(end.clone().sub(root).multiplyScalar(this.upper / (this.upper + this.lower))).dot(front);
    if (wrong > 0) {
      mid.addScaledVector(front, this.bends * wrong * 0.6);
      end.addScaledVector(front, -this.bends * wrong * 0.4);
    }
    end.y = Math.max(end.y, floor);
    const lower = end.clone().sub(mid);
    const gap = (lower.length() - this.lower) / 2;
    lower.normalize();
    mid.addScaledVector(lower, gap);
    end.addScaledVector(lower, -gap);
    mid.sub(root).setLength(this.upper).add(root);
  }
}
