/** Physics for things that move but stay rooted: bending trees, and props that rock on their base. */

const STEP = 1 / 480;
const SEGMENTS = 5;
/** Below this much movement (metres, or metres per second) a tree goes back to sleep. */
const REST = 0.002;

/**
 * A trunk as a chain of masses held straight by bending stiffness, clamped at the ground, with a
 * heavy crown on top. Tall trees are thicker, so the same hit moves them less. A hit moves the part it lands on first and the bend then travels along the trunk.
 */
export class TreeSway {
  /** Sideways offset of each node, ground first. */
  readonly x = new Float32Array(SEGMENTS + 1);
  readonly z = new Float32Array(SEGMENTS + 1);
  private readonly vx = new Float32Array(SEGMENTS + 1);
  private readonly vz = new Float32Array(SEGMENTS + 1);
  private readonly mass = new Float32Array(SEGMENTS + 1);
  private readonly stiffness: number;
  /** Size compared with a 5 m tree. */
  readonly bulk: number;
  private owed = 0;
  awake = false;

  constructor(
    readonly height: number,
    crown = true,
  ) {
    this.bulk = (height / 5) ** 2;
    for (let i = 1; i <= SEGMENTS; i++) this.mass[i] = (14 - i * 1.5) * this.bulk;
    if (crown) this.mass[SEGMENTS] += 9 * this.bulk;
    // Mass grows with height and this doesn't, so tall trees swing slower than short ones.
    this.stiffness = 45_000;
  }

  /** `up` is metres above the ground. Impulse is in newton seconds. */
  strike(up: number, ix: number, iz: number): void {
    // The stiff foot of the trunk would hide low hits, so those act a little higher up.
    const at = Math.min(Math.max((up / this.height) * SEGMENTS, 1.6), SEGMENTS);
    const low = Math.floor(at);
    for (const [i, share] of [
      [low, 1 - (at - low)],
      [low + 1, at - low],
    ]) {
      if (i < 1 || i > SEGMENTS) continue;
      this.vx[i] += (ix * share) / this.mass[i];
      this.vz[i] += (iz * share) / this.mass[i];
    }
    this.awake = true;
  }

  update(dt: number): void {
    if (!this.awake) return;
    this.owed = Math.min(this.owed + dt, 0.1);
    for (; this.owed >= STEP; this.owed -= STEP) {
      this.bend(this.x, this.vx);
      this.bend(this.z, this.vz);
    }
    let most = 0;
    for (let i = 1; i <= SEGMENTS; i++) {
      most = Math.max(most, Math.abs(this.x[i]), Math.abs(this.z[i]), Math.abs(this.vx[i]), Math.abs(this.vz[i]));
    }
    if (most > REST) return;
    this.awake = false;
    for (const a of [this.x, this.z, this.vx, this.vz]) a.fill(0);
  }

  /** One step of a discrete beam: each joint resists curvature, and curvature changing damps it. */
  private bend(q: Float32Array, v: Float32Array): void {
    const k = this.stiffness;
    const c = k * 0.0006;
    const at = (a: Float32Array, i: number) => (i < 1 ? 0 : a[i]);
    const force = [0, 0, 0, 0, 0, 0, 0];
    for (let i = 0; i < SEGMENTS; i++) {
      const curve = at(q, i - 1) - 2 * at(q, i) + at(q, i + 1);
      const rate = at(v, i - 1) - 2 * at(v, i) + at(v, i + 1);
      const m = k * curve + c * rate;
      if (i > 0) force[i - 1] -= m;
      force[i] += 2 * m;
      force[i + 1] -= m;
    }
    const drag = Math.exp(-0.5 * STEP);
    for (let i = 1; i <= SEGMENTS; i++) {
      v[i] = (v[i] + (force[i] / this.mass[i]) * STEP) * drag;
      q[i] += v[i] * STEP;
      // A trunk can lean about this far before it would snap.
      const limit = 0.09 * this.height * (i / SEGMENTS) ** 1.6;
      if (Math.abs(q[i]) > limit) {
        q[i] = Math.sign(q[i]) * limit;
        v[i] *= -0.2;
      }
    }
  }

  /** Offset at a fraction of the height, 0 to 1. */
  offset(fraction: number): { x: number; z: number } {
    const at = Math.min(Math.max(fraction, 0), 1) * SEGMENTS;
    const i = Math.min(Math.floor(at), SEGMENTS - 1);
    const t = at - i;
    return { x: this.x[i] + (this.x[i + 1] - this.x[i]) * t, z: this.z[i] + (this.z[i + 1] - this.z[i]) * t };
  }

  /** Slope at the top, for tilting the crown. */
  get tip(): { x: number; z: number } {
    const n = SEGMENTS;
    const length = this.height / n;
    return { x: (this.x[n] - this.x[n - 1]) / length, z: (this.z[n] - this.z[n - 1]) / length };
  }
}

/** A box that tips on its bottom edge and drops back, or a fence that shakes across its thin side. */
export class Rocker {
  /** Lean toward +x and +z, in radians. */
  x = 0;
  z = 0;
  awake = false;
  private vx = 0;
  private vz = 0;
  private owed = 0;

  constructor(
    private readonly halfX: number,
    private readonly halfZ: number,
    private readonly height: number,
    private readonly mass: number,
    /** Fixed in the ground: springs back instead of rocking on an edge. */
    private readonly planted: boolean,
  ) {}

  strike(up: number, ix: number, iz: number): void {
    const inertia = (this.mass * this.height ** 2) / 3;
    const arm = Math.min(Math.max(up, 0.2), this.height);
    // Planted panels can only bend across their thin side.
    if (!this.planted || this.halfX < this.halfZ) this.vx += (ix * arm) / inertia;
    if (!this.planted || this.halfZ < this.halfX) this.vz += (iz * arm) / inertia;
    this.awake = true;
  }

  update(dt: number): void {
    if (!this.awake) return;
    this.owed = Math.min(this.owed + dt, 0.1);
    for (; this.owed >= STEP; this.owed -= STEP) {
      [this.x, this.vx] = this.swing(this.x, this.vx, this.halfX);
      [this.z, this.vz] = this.swing(this.z, this.vz, this.halfZ);
    }
    if (Math.abs(this.x) + Math.abs(this.z) > 0.0015 || Math.abs(this.vx) + Math.abs(this.vz) > 0.03) return;
    this.x = this.z = this.vx = this.vz = 0;
    this.awake = false;
  }

  private swing(angle: number, speed: number, half: number): [number, number] {
    const max = 0.3;
    let v = speed;
    if (this.planted) {
      v += (-420 * angle - 5 * v) * STEP;
    } else {
      // Gravity acts at the centre and the pivot is the edge being tipped over.
      const pull = (1.5 * 9.81 * half * 2) / (half * half * 4 + this.height ** 2);
      v -= Math.sign(angle) * pull * STEP;
      v *= Math.exp(-0.6 * STEP);
    }
    let a = angle + v * STEP;
    // Landing flat again costs most of the energy.
    if (!this.planted && angle !== 0 && a * angle < 0) v *= 0.45;
    if (Math.abs(a) > max) {
      a = Math.sign(a) * max;
      v *= -0.2;
    }
    return [a, v];
  }

  /** How far tipping lifts the middle of the base. */
  get lift(): number {
    if (this.planted) return 0;
    return Math.sin(Math.abs(this.x)) * this.halfX + Math.sin(Math.abs(this.z)) * this.halfZ;
  }
}
