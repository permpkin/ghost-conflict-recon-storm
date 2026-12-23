import * as THREE from "three";

/** Upper and lower segment directions that reach from `root` toward `target`, bending toward `pole`. */
export function solveLimb(
  root: THREE.Vector3,
  target: THREE.Vector3,
  upper: number,
  lower: number,
  pole: THREE.Vector3,
): { mid: THREE.Vector3; end: THREE.Vector3; bend: THREE.Vector3 } {
  const dir = target.clone().sub(root);
  const reach = upper + lower;
  const d = THREE.MathUtils.clamp(dir.length(), Math.abs(upper - lower) + 0.02, reach * 0.999);
  dir.normalize();
  const bend = pole.clone().addScaledVector(dir, -pole.dot(dir));
  if (bend.lengthSq() < 1e-6) bend.set(0, 0, -1).addScaledVector(dir, dir.z);
  bend.normalize();
  const cos = THREE.MathUtils.clamp((upper * upper + d * d - lower * lower) / (2 * upper * d), -1, 1);
  const mid = root
    .clone()
    .addScaledVector(dir, cos * upper)
    .addScaledVector(bend, Math.sqrt(1 - cos * cos) * upper);
  return { mid, end: root.clone().addScaledVector(dir, d), bend };
}

/** Rotation that points a bone's -Y from `a` to `b`, with its front (-Z) turned toward `front`. */
export function pointBone(a: THREE.Vector3, b: THREE.Vector3, front: THREE.Vector3, out: THREE.Quaternion): void {
  const y = a.clone().sub(b).normalize();
  const z = front.clone().negate().addScaledVector(y, front.dot(y)).normalize();
  const x = new THREE.Vector3().crossVectors(y, z);
  out.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
}
