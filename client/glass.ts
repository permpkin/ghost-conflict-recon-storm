import * as THREE from "three";

const MAX_SHARDS = 360;
const LIFETIME = 9;
const FADE = 1;
const GRAVITY = 9.81;

let pane: THREE.Material | null = null;

/** Intact windows, on buildings and vehicles alike. */
export const glassMaterial = (): THREE.Material =>
  (pane ??= new THREE.MeshPhongMaterial({
    color: 0x8fb0b4,
    specular: 0xffe2b8,
    shininess: 90,
    transparent: true,
    opacity: 0.3,
    side: THREE.DoubleSide,
    depthWrite: false,
  }));

interface Shard {
  p: THREE.Vector3;
  v: THREE.Vector3;
  q: THREE.Quaternion;
  axis: THREE.Vector3;
  spin: number;
  size: number;
  age: number;
}

/** Falling pieces of window. Each browser drops its own, because shards never block anything. */
export class GlassShards {
  private readonly mesh: THREE.InstancedMesh;
  private readonly shards: Shard[] = [];
  private readonly matrix = new THREE.Matrix4();
  private readonly scale = new THREE.Vector3();
  private readonly turn = new THREE.Quaternion();

  constructor(
    scene: THREE.Scene,
    /** Live terrain height, so shards land in craters too. */
    private readonly groundAt: (x: number, z: number, y: number) => number,
  ) {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute([-0.5, -0.35, 0, 0.55, -0.2, 0, -0.05, 0.6, 0], 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1], 3));
    const material = new THREE.MeshPhongMaterial({
      color: 0xc4dcdc,
      specular: 0xffffff,
      shininess: 60,
      transparent: true,
      opacity: 0.7,
      side: THREE.DoubleSide,
    });
    this.mesh = new THREE.InstancedMesh(g, material, MAX_SHARDS);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    scene.add(this.mesh);
  }

  /** Drop a pane centred on `at`. It lies in the XY plane turned by `turn`, and `push` is its velocity in m/s. */
  shatter(at: THREE.Vector3, width: number, height: number, turn: THREE.Quaternion, push: THREE.Vector3): void {
    const count = Math.min(48, Math.max(10, Math.round(width * height * 60)));
    this.shards.splice(0, Math.max(0, this.shards.length + count - MAX_SHARDS));
    const size = Math.sqrt((width * height) / count) * 1.3;
    const any = () => Math.random() - 0.5;
    for (let i = 0; i < count; i++) {
      this.shards.push({
        p: new THREE.Vector3(any() * width, any() * height, 0).applyQuaternion(turn).add(at),
        // Pieces near the hit fly, others mostly drop out of the frame.
        v: push.clone().multiplyScalar(0.3 + Math.random() * 0.9).add(new THREE.Vector3(any(), any() * 0.8, any())),
        q: turn.clone(),
        axis: new THREE.Vector3(any(), any(), any()).normalize(),
        spin: any() * 16,
        size: size * (0.55 + Math.random() * 0.9),
        age: 0,
      });
    }
  }

  update(dt: number): void {
    if (this.shards.length === 0 && this.mesh.count === 0) return;
    for (let i = this.shards.length - 1; i >= 0; i--) {
      const s = this.shards[i];
      s.age += dt;
      if (s.age > LIFETIME) this.shards.splice(i, 1);
      else if (s.spin !== 0) this.fall(s, dt);
    }
    this.shards.forEach((s, i) => {
      this.scale.setScalar(s.size * Math.min(1, (LIFETIME - s.age) / FADE));
      this.mesh.setMatrixAt(i, this.matrix.compose(s.p, s.q, this.scale));
    });
    this.mesh.count = this.shards.length;
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  private fall(s: Shard, dt: number): void {
    s.v.y -= GRAVITY * dt;
    s.p.addScaledVector(s.v, dt);
    s.q.premultiply(this.turn.setFromAxisAngle(s.axis, s.spin * dt));
    const floor = this.groundAt(s.p.x, s.p.z, s.p.y) + 0.015;
    if (s.p.y > floor) return;
    s.p.y = floor;
    if (s.v.y < -2) {
      s.v.set(s.v.x * 0.4, -s.v.y * 0.2, s.v.z * 0.4);
      return;
    }
    // Come to rest lying flat.
    s.spin = 0;
    s.q.setFromEuler(new THREE.Euler(-Math.PI / 2, 0, Math.random() * Math.PI * 2));
  }
}
