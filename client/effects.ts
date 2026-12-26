import type { Surface } from "../shared/surface";
import * as THREE from "three";
import type { Puff } from "../shared/smoke";
import { graphics } from "./graphics";
import { SmokeView } from "./smoke-view";

interface Spark {
  sprite: THREE.Sprite;
  velocity: THREE.Vector3;
  age: number;
  life: number;
  grow: number;
  /** Dust goes with the wind, and sparks don't. */
  drifts: boolean;
}

/** Dust thrown up by a bullet or a wheel. */
const DUST: Record<Surface, number> = {
  grass: 0x7d7a50, dirt: 0x8f7354, mud: 0x4f4030, rubble: 0x9c968a, sand: 0xd4b98a, rock: 0x948e86, snow: 0xe8eef2, tarmac: 0x6c6a68,
};

/** Tracers, muzzle flashes, impact puffs and smoke. */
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

  /** Always in the scene, because adding a light later would recompile every material. */
  private readonly flash = new THREE.PointLight(0xffa050, 0, 30, 1.6);
  /** Camera shake left over from explosions, 0 to 1. */
  shake = 0;

  readonly smoking: SmokeView;
  /** One light for all guns. The nearest to the camera has it. */
  private readonly muzzle: THREE.PointLight | null = null;
  private readonly eye = new THREE.Vector3();

  /** `wind` is in metres per second. */
  constructor(
    private readonly scene: THREE.Scene,
    private readonly wind: { x: number; z: number },
  ) {
    this.smoking = new SmokeView(scene, wind);
    scene.add(this.flash);
    if (graphics.flash !== "off") {
      this.muzzle = new THREE.PointLight(0xffb866, 0, 15, 1.4);
      if (graphics.flash === "shadows") {
        const { shadow } = this.muzzle;
        this.muzzle.castShadow = true;
        shadow.mapSize.setScalar(256);
        shadow.bias = -0.01;
        shadow.camera.near = 0.1;
        // Only drawn again for a shot, because it draws everything around six times.
        shadow.autoUpdate = false;
        shadow.needsUpdate = true;
      }
      scene.add(this.muzzle);
    }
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

  /** A silenced shot shows neither a tracer nor a flash. */
  shot(from: THREE.Vector3, to: THREE.Vector3, hit: string, surface: Surface | null = null, silenced = false): void {
    if (!silenced) this.flare(from, to);
    if (hit === "none") return;
    const color = hit === "flesh" ? 0x7c1f16 : hit === "metal" || hit === "roof" ? 0xffd9a0 : surface ? DUST[surface] : 0xb99a70;
    const count = hit === "flesh" ? 3 : 4;
    for (let i = 0; i < count; i++) this.puff(to, color, 0.12 + Math.random() * 0.14, 0.4 + Math.random() * 0.3, 1.5);
  }

  private flare(from: THREE.Vector3, to: THREE.Vector3): void {
    const mesh = new THREE.Mesh(this.beam, this.tracerMaterial);
    mesh.lookAt(from.clone().sub(to).add(mesh.position));
    this.scene.add(mesh);
    this.tracers.push({ mesh, from: from.clone(), to: to.clone(), at: 0 });
    this.puff(from, 0xffd27a, 0.34, 0.05, 0, true);
    this.lightUp(from, to);
  }

  /** Dust thrown up by a wheel. */
  wheelDust(at: THREE.Vector3, strength: number, surface: Surface | null): void {
    this.puff(at, surface ? DUST[surface] : 0xc29c68, 0.4 + strength * 0.5, 0.7 + strength * 0.5, 1.2, false, 2.6);
  }

  /** A small cloud that drifts off for `life` seconds. `dark` is 1 for burning oil and 0 for steam. */
  smoke(at: THREE.Vector3, size: number, life: number, dark = 1): void {
    this.smoking.emit(at, size, life, dark);
  }

  fire(at: THREE.Vector3): void {
    for (let i = 0; i < 2; i++) this.puff(at, i ? 0xff7a1e : 0xffc04a, 0.5 + Math.random() * 0.5, 0.35, 1.4, true, 0, 1.6);
  }

  private lightUp(from: THREE.Vector3, to: THREE.Vector3): void {
    const { muzzle, eye } = this;
    if (!muzzle || (muzzle.intensity > 3 && muzzle.position.distanceTo(eye) < from.distanceTo(eye) - 0.5)) return;
    // A little ahead of the gun, or it would stand in its own light.
    muzzle.position.copy(to).sub(from).setLength(0.35).add(from);
    muzzle.intensity = 14;
    muzzle.shadow.needsUpdate = true;
  }

  /** Fireball, thrown earth and flash. The smoke is in `MatchFeed.puffs`. `distance` is how far away the camera is. */
  explosion(at: THREE.Vector3, distance: number): void {
    this.flash.position.copy(at).setY(at.y + 1);
    this.flash.intensity = 400;
    this.shake = Math.min(1, this.shake + 1.2 / (1 + distance / 7));
    for (let i = 0; i < 12; i++) {
      this.puff(this.near(at, 0.9), i % 2 ? 0xff9a3c : 0xffd27a, 1 + Math.random() * 1.3, 0.3 + Math.random() * 0.25, 5, true);
    }
    for (let i = 0; i < 16; i++) {
      this.puff(this.near(at, 1.4), i % 3 ? 0x4a4038 : 0x8a7354, 1 + Math.random(), 1.4 + Math.random() * 1.6, 3.2);
    }
  }

  /** Dust from masonry coming apart. */
  dust(at: THREE.Vector3, amount: number): void {
    const count = Math.min(8, 1 + amount);
    for (let i = 0; i < count; i++) {
      this.puff(this.near(at, 0.3 + amount * 0.08), 0xb99a70, 0.5 + Math.random() * 0.7, 0.8 + Math.random() * 0.9, 1.6);
    }
  }

  private near(at: THREE.Vector3, spread: number): THREE.Vector3 {
    const r = () => (Math.random() - 0.5) * 2 * spread;
    return new THREE.Vector3(at.x + r(), at.y + r() * 0.6, at.z + r());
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
    this.sparks.push({ sprite, velocity: velocity.multiplyScalar(speed), age: 0, life, grow, drifts: !glow });
  }

  /** `puffs` is the smoke of explosions, and `eye` where it is seen from. */
  update(dt: number, puffs: readonly Puff[], eye: THREE.Vector3): void {
    this.smoking.update(dt, puffs, eye);
    this.flash.intensity *= Math.exp(-14 * dt);
    if (this.muzzle) this.muzzle.intensity *= Math.exp(-26 * dt);
    this.eye.copy(eye);
    this.shake *= Math.exp(-4.5 * dt);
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
      if (s.drifts) {
        const caught = dt * Math.min(1, s.age / 1.5);
        s.sprite.position.x += this.wind.x * caught;
        s.sprite.position.z += this.wind.z * caught;
      }
      s.sprite.scale.addScalar(s.grow * dt);
      s.sprite.material.opacity = 1 - s.age / s.life;
    }
  }
}
