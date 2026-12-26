import * as THREE from "three";
import { clamp, lerp, seededRandom } from "../shared/math";
import { carried, type Puff } from "../shared/smoke";

/** Pictures drawn for each cloud of an explosion, and the most drawn in all. */
const CARDS = 2;
const MOST = 700;
/** Small clouds from engines, wrecks and gun barrels. Only looks, so every browser makes its own. */
const MOST_LOOSE = 260;
/** Different pictures of smoke, side by side in one texture. */
const LOOKS = 4;

interface Loose {
  at: THREE.Vector3;
  size: number;
  age: number;
  life: number;
  dark: number;
  seed: number;
}

interface Card {
  x: number;
  y: number;
  z: number;
  size: number;
  turn: number;
  look: number;
  /** Brightness compared with the haze, and opacity. */
  shade: number;
  alpha: number;
  far: number;
}

/** Draws all smoke in one go, the furthest first. It takes its light from the haze, so it is dark at night. */
export class SmokeView {
  private readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private readonly place = new THREE.InstancedBufferAttribute(new Float32Array(MOST * 4), 4);
  private readonly style = new THREE.InstancedBufferAttribute(new Float32Array(MOST * 4), 4);
  private loose: Loose[] = [];

  constructor(
    scene: THREE.Scene,
    private readonly wind: { x: number; z: number },
  ) {
    const quad = new THREE.PlaneGeometry(1, 1);
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.index = quad.index;
    geometry.setAttribute("position", quad.attributes.position);
    geometry.setAttribute("uv", quad.attributes.uv);
    for (const a of [this.place, this.style]) a.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute("place", this.place);
    geometry.setAttribute("style", this.style);
    geometry.instanceCount = 0;
    const material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      fog: true,
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { picture: { value: null }, tint: { value: null } }]),
      vertexShader: `
        #include <fog_pars_vertex>
        attribute vec4 place, style;
        varying vec2 at;
        varying vec2 look;
        void main() {
          float c = cos(style.x), s = sin(style.x);
          vec4 mvPosition = viewMatrix * vec4(place.xyz, 1.0);
          mvPosition.xy += mat2(c, s, -s, c) * position.xy * place.w;
          gl_Position = projectionMatrix * mvPosition;
          at = vec2((uv.x + style.y) / ${LOOKS}.0, uv.y);
          // What is right in front of the camera would cover the screen as one flat sheet.
          look = vec2(style.z, style.w * smoothstep(0.4, 3.0, -mvPosition.z));
          #include <fog_vertex>
        }`,
      fragmentShader: `
        #include <common>
        #include <fog_pars_fragment>
        uniform sampler2D picture;
        uniform vec3 tint;
        varying vec2 at;
        varying vec2 look;
        void main() {
          vec4 own = texture2D(picture, at);
          gl_FragColor = vec4(tint * look.x * own.r, own.a * look.y);
          if (gl_FragColor.a < 0.004) discard;
          #include <colorspace_fragment>
          #include <fog_fragment>
        }`,
    });
    material.uniforms.picture.value = smokeTexture();
    // The colour itself and not a copy, so that smoke follows when the haze changes.
    material.uniforms.tint.value = (scene.fog as THREE.Fog).color;
    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    scene.add(this.mesh);
  }

  /** One small cloud that drifts off. `dark` is 1 for burning oil and 0 for steam. */
  emit(at: THREE.Vector3, size: number, life: number, dark = 1): void {
    if (this.loose.length >= MOST_LOOSE) this.loose.shift();
    this.loose.push({ at: at.clone(), size, age: 0, life: life * (0.8 + Math.random() * 0.4), dark, seed: Math.random() });
  }

  clear(): void {
    this.loose = [];
  }

  update(dt: number, puffs: readonly Puff[], eye: THREE.Vector3): void {
    for (const l of this.loose) l.age += dt;
    this.loose = this.loose.filter((l) => l.age < l.life);
    const cards = [...puffs.flatMap(cardsOf), ...this.loose.map((l) => this.looseCard(l))];
    for (const c of cards) c.far = (c.x - eye.x) ** 2 + (c.y - eye.y) ** 2 + (c.z - eye.z) ** 2;
    cards.sort((a, b) => b.far - a.far);
    // With too many, those furthest off are left out.
    const drawn = cards.slice(-MOST);
    drawn.forEach((c, i) => {
      this.place.setXYZW(i, c.x, c.y, c.z, c.size);
      this.style.setXYZW(i, c.turn, c.look, c.shade, c.alpha);
    });
    this.mesh.geometry.instanceCount = drawn.length;
    this.mesh.visible = drawn.length > 0;
    this.place.needsUpdate = this.style.needsUpdate = true;
  }

  private looseCard({ at, size, age, life, dark, seed }: Loose): Card {
    const [share, gone] = [age / life, carried(age)];
    const climb = (2.2 / (1 + Math.hypot(this.wind.x, this.wind.z) / 8)) * (1 - Math.exp(-age / 3)) * 2;
    return {
      x: at.x + (this.wind.x + (seed - 0.5) * 0.6) * gone,
      y: at.y + climb,
      z: at.z + (this.wind.z + (((seed * 7) % 1) - 0.5) * 0.6) * gone,
      size: size * (1 + 5 * (1 - Math.exp(-age / (life * 0.5)))),
      turn: seed * 6.28 + age * (seed - 0.5) * 0.4,
      look: Math.floor(seed * LOOKS),
      shade: lerp(0.8, 0.22, dark) + share * 0.3,
      alpha: 0.6 * Math.min(1, age / 0.15) * (1 - share) ** 1.3,
      far: 0,
    };
  }
}

/** A cloud of an explosion as crossed pictures that turn slowly, so its outline keeps changing. */
function cardsOf({ x, y, z, r, thick, age, seed }: Puff): Card[] {
  return Array.from({ length: CARDS }, (_, i) => {
    const s = (seed * (i + 1) * 13.7) % 1;
    const off = i === 0 ? 0 : r * 0.35;
    return {
      x: x + Math.cos(s * 6.28) * off,
      y: y + (s - 0.4) * off,
      z: z + Math.sin(s * 6.28) * off,
      size: r * 2.3,
      turn: s * 6.28 + age * (s - 0.5) * 3,
      look: Math.floor(s * LOOKS),
      // Soot at first, which thins out to grey.
      shade: 0.24 + 0.55 * clamp(age * 1.6, 0, 1) + (s - 0.5) * 0.1,
      alpha: 0.95 * thick ** 0.8,
      far: 0,
    };
  });
}

let texture: THREE.Texture | null = null;

/** Lumpy round clouds, lighter on top. */
function smokeTexture(): THREE.Texture {
  if (texture) return texture;
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size * LOOKS;
  canvas.height = size;
  const g = canvas.getContext("2d")!;
  const random = seededRandom(23);
  for (let look = 0; look < LOOKS; look++) {
    for (let i = 0; i < 46; i++) {
      const [a, d] = [random() * Math.PI * 2, Math.sqrt(random()) * size * 0.29];
      const r = size * (0.08 + random() * 0.12);
      const [x, y] = [(look + 0.5) * size + Math.cos(a) * d, size / 2 + Math.sin(a) * d];
      const tone = Math.round(clamp(205 - (y / size - 0.5) * 150 + (random() - 0.5) * 50, 110, 255));
      const lump = g.createRadialGradient(x, y, 0, x, y, r);
      lump.addColorStop(0, `rgb(${tone} ${tone} ${tone} / 0.42)`);
      lump.addColorStop(1, `rgb(${tone} ${tone} ${tone} / 0)`);
      g.fillStyle = lump;
      g.fillRect(x - r, y - r, r * 2, r * 2);
    }
  }
  texture = new THREE.CanvasTexture(canvas);
  return texture;
}
