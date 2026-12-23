import type { Vec3 } from "./math";

export interface Quat {
  x: number;
  y: number;
  z: number;
  w: number;
}

export const yawQuat = (yaw: number): Quat => ({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) });

export function rotate(q: Quat, v: Vec3): Vec3 {
  const tx = 2 * (q.y * v.z - q.z * v.y);
  const ty = 2 * (q.z * v.x - q.x * v.z);
  const tz = 2 * (q.x * v.y - q.y * v.x);
  return {
    x: v.x + q.w * tx + q.y * tz - q.z * ty,
    y: v.y + q.w * ty + q.z * tx - q.x * tz,
    z: v.z + q.w * tz + q.x * ty - q.y * tx,
  };
}

/** Rotate by the inverse of `q`. */
export const unrotate = (q: Quat, v: Vec3): Vec3 => rotate({ x: -q.x, y: -q.y, z: -q.z, w: q.w }, v);

/** Turn `q` in place by angular velocity `w` (world space) over `dt`. */
export function spin(q: Quat, w: Vec3, dt: number): void {
  const h = dt / 2;
  const { x, y, z, w: s } = q;
  q.x += h * (w.x * s + w.y * z - w.z * y);
  q.y += h * (w.y * s + w.z * x - w.x * z);
  q.z += h * (w.z * s + w.x * y - w.y * x);
  q.w -= h * (w.x * x + w.y * y + w.z * z);
  const len = Math.hypot(q.x, q.y, q.z, q.w) || 1;
  q.x /= len;
  q.y /= len;
  q.z /= len;
  q.w /= len;
}

/** Compass heading of the body's front (-Z), using the same yaw as soldiers. */
export function headingOf(q: Quat): number {
  const f = rotate(q, { x: 0, y: 0, z: -1 });
  return Math.atan2(-f.x, -f.z);
}
