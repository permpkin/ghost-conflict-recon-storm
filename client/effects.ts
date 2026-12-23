import * as THREE from "three";

interface Spark {
  sprite: THREE.Sprite;
  velocity: THREE.Vector3;
  age: number;
  life: number;
  grow: number;
}

/** Tracers, muzzle flashes and impact puffs. */
export class Effects {
  private readonly tracers: { mesh: THREE.Mesh; from: THREE.Vector3; to: THREE.Vector3; at: number }[] = [];
  private readonly sparks: Spark[] = [];
  private readonly soft: THREE.Texture;
  private readonly beam = new THREE.BoxGeometry(0.018, 0.018, 1).translate(0, 0, -0.5);
  private readonly tracerMaterial = new THREE.MeshBasicMaterial({
    color: 0xffdf9a,
    transparent: true,
    opacity: 0.75,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });

  constructor(private readonly scene: THREE.Scene) {
    const c = document.createElement("canvas");
    c.width = c.height = 32;
    const g = c.getContext("2d")!;
    const fade = g.createRadialGradient(16, 16, 0, 16, 16, 16);
    fade.addColorStop(0, "#fff");
    fade.addColorStop(0.5, "rgb(255 255 255 / 0.5)");
    fade.addColorStop(1, "rgb(255 255 255 / 0)");
    g.fillStyle = fade;
    g.fillRect(0, 0, 32, 32);
    this.soft = new THREE.CanvasTexture(c);
  }

  shot(from: THREE.Vector3, to: THREE.Vector3, hit: string): void {
    const mesh = new THREE.Mesh(this.beam, this.tracerMaterial);
    mesh.lookAt(from.clone().sub(to).add(mesh.position));
    this.scene.add(mesh);
    this.tracers.push({ mesh, from: from.clone(), to: to.clone(), at: 0 });
    this.puff(from, 0xffd27a, 0.34, 0.05, 0, true);
    if (hit === "none") return;
    const color = hit === "flesh" ? 0x7c1f16 : hit === "metal" || hit === "roof" ? 0xffd9a0 : 0xb99a70;
    const count = hit === "flesh" ? 3 : 4;
    for (let i = 0; i < count; i++) this.puff(to, color, 0.12 + Math.random() * 0.14, 0.4 + Math.random() * 0.3, 1.5);
  }

  /** Dust thrown up by a wheel. */
  dust(at: THREE.Vector3, strength: number): void {
    this.puff(at, 0xc29c68, 0.4 + strength * 0.5, 0.7 + strength * 0.5, 1.2, false, 2.6);
  }

  smoke(at: THREE.Vector3, size: number): void {
    this.puff(at, 0x2a2622, size, 1.6, 0.8, false, 1.4, 1.8);
  }

  fire(at: THREE.Vector3): void {
    for (let i = 0; i < 2; i++) this.puff(at, i ? 0xff7a1e : 0xffc04a, 0.5 + Math.random() * 0.5, 0.35, 1.4, true, 0, 1.6);
  }

  blast(at: THREE.Vector3): void {
    this.puff(at, 0xffe2a0, 9, 0.16, 0, true);
    for (let i = 0; i < 16; i++) this.puff(at, i % 2 ? 0xff8a2a : 0xffc860, 1.6 + Math.random() * 1.6, 0.5, 9, true, 0, 3);
    for (let i = 0; i < 18; i++) this.puff(at, 0x2e2823, 1.4 + Math.random() * 1.4, 1.6 + Math.random(), 6, false, 2.4, 1.6);
    for (let i = 0; i < 12; i++) this.puff(at, 0xb9925f, 1.2, 1.2, 10, false, 3);
  }

  private puff(
    at: THREE.Vector3,
    color: number,
    size: number,
    life: number,
    speed: number,
    glow = false,
    grow = glow ? 0 : 1.5,
    rise = 0,
  ): void {
    if (this.sparks.length > 220) return;
    const sprite = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.soft,
        color,
        transparent: true,
        depthWrite: false,
        blending: glow ? THREE.AdditiveBlending : THREE.NormalBlending,
      }),
    );
    sprite.position.copy(at);
    sprite.scale.setScalar(size);
    this.scene.add(sprite);
    const velocity = new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.9, Math.random() - 0.5);
    velocity.y += speed > 0 ? rise / speed : 0;
    this.sparks.push({ sprite, velocity: velocity.multiplyScalar(speed), age: 0, life, grow });
  }

  update(dt: number): void {
    for (let i = this.tracers.length - 1; i >= 0; i--) {
      const t = this.tracers[i];
      const length = t.from.distanceTo(t.to);
      const tail = Math.min(length, 9);
      t.at += dt * 420;
      if (t.at > length) {
        this.scene.remove(t.mesh);
        this.tracers.splice(i, 1);
        continue;
      }
      t.mesh.position.lerpVectors(t.from, t.to, t.at / length);
      t.mesh.scale.z = Math.max(0.01, Math.min(tail, length - t.at));
    }
    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const s = this.sparks[i];
      s.age += dt;
      if (s.age >= s.life) {
        this.scene.remove(s.sprite);
        s.sprite.material.dispose();
        this.sparks.splice(i, 1);
        continue;
      }
      s.sprite.position.addScaledVector(s.velocity, dt);
      s.sprite.scale.addScalar(s.grow * dt);
      s.sprite.material.opacity = 1 - s.age / s.life;
    }
  }
}
