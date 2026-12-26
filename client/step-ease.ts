import { damp } from "../shared/math";

/** Steeper than this, or faster than falling onto a step, and it is a step rather than a slope. */
const SLOPE = 1.2;

/**
 * Height to draw someone at. Slopes are followed exactly, and only the jump onto a step or off it is spread out.
 * The camera and the soldier both use it, so neither moves against the other.
 */
export class StepEase {
  private last: { x: number; y: number; z: number } | null = null;
  private left = 0;

  update(at: { x: number; y: number; z: number }, dt: number): number {
    if (this.last) {
      const { x, y, z } = this.last;
      const jump = at.y - y;
      const plain = Math.hypot(at.x - x, at.z - z) * SLOPE + 0.01;
      if (Math.abs(jump) > 1.5) this.left = 0;
      else if (Math.abs(jump) > plain) this.left -= jump - Math.sign(jump) * plain;
    }
    this.last = { x: at.x, y: at.y, z: at.z };
    this.left = damp(this.left, 0, 14, dt);
    return at.y + this.left;
  }

  reset(): void {
    this.last = null;
    this.left = 0;
  }
}
