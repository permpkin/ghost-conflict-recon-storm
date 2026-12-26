/** Physics for trees, which bend but stay rooted. */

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
