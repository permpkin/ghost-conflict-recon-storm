import * as THREE from "three";
import { climateOf } from "../shared/conditions";
import type { GameMap } from "../shared/map";
import { seededRandom, type Vec3 } from "../shared/math";
import { windVector } from "../shared/wind";
import { graphics } from "./graphics";
import { Shelter, SPAN } from "./shelter";

interface Fall {
  /** How many at full strength, in a block of air this large around the camera. */
  count: number;
  box: [number, number, number];
  /** Metres per second down, and how much of the wind it takes on. */
  down: number;
  carried: number;
  /** Metres across, and seconds of its way that show as a streak. Without one it is round. */
  size: number;
  streak: number;
  alpha: number;
  /** Brightness compared with the haze. */
  bright: number;
}

const FALLS: Record<"rain" | "snow" | "sand" | "billow", Fall> = {
  rain: { count: 5500, box: [30, 18, 30], down: 15, carried: 0.7, size: 0.006, streak: 0.036, alpha: 0.42, bright: 1.8 },
  snow: { count: 8000, box: [26, 14, 26], down: 1.5, carried: 0.6, size: 0.024, streak: 0, alpha: 0.9, bright: 1.7 },
  sand: { count: 2600, box: [28, 12, 28], down: 0.4, carried: 1.2, size: 0.009, streak: 0.03, alpha: 0.6, bright: 1.5 },
  billow: { count: 46, box: [44, 10, 44], down: 0, carried: 0.9, size: 9, streak: 0, alpha: 0.17, bright: 1.08 },
};
const SPLASHES = 700;
const SPLASH_BOX = 20;

/**
 * Rain, snow and sand around the camera. Each drop stays in a block of air that moves along: what leaves on one side
 * comes in on the other, which the graphics card works out by itself. Under roofs nothing falls.
 */
export class WeatherView {
  private readonly layers: { mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>; speed: THREE.Vector3; box: THREE.Vector3 }[] = [];
  private readonly shelter: Shelter | null;
  private readonly time = { value: 0 };
  private readonly eye = { value: new THREE.Vector3() };
  /** Size of a pixel at a metre away, so that thin things don't flicker. */
  private readonly pixel = { value: 0.0015 };

  constructor(private readonly scene: THREE.Scene, map: GameMap) {
    const { falls } = climateOf(map);
    this.shelter = falls ? new Shelter(map) : null;
    if (!falls) return;
    const amount = falls.amount * (graphics.weather === "thin" ? 0.4 : 1);
    const wind = windVector(map.wind);
    this.add(FALLS[falls.kind], amount, wind);
    if (falls.kind === "sand" && falls.amount > 0.5) this.add(FALLS.billow, 1, wind);
    if (falls.kind === "rain") this.addSplashes(amount);
  }

  /** Whether something overhead keeps the weather off this spot. */
  covers(at: Vec3): boolean {
    return this.shelter?.over(at) ?? false;
  }

  update(dt: number, camera: THREE.PerspectiveCamera, lines: number): void {
    if (!this.shelter) return;
    this.shelter.update(camera.position);
    this.eye.value.copy(camera.position);
    this.time.value = (this.time.value + dt) % 1000;
    this.pixel.value = (2 * Math.tan((camera.fov * Math.PI) / 360)) / lines;
    for (const { mesh, speed, box } of this.layers) {
      const drift = mesh.material.uniforms.drift.value as THREE.Vector3;
      drift.addScaledVector(speed, dt);
      // Small numbers stay exact.
      drift.set(drift.x % box.x, drift.y % box.y, drift.z % box.z);
    }
  }

  /** Look for every roof at once, for a still picture. */
  settle(camera: THREE.PerspectiveCamera, lines: number): void {
    this.shelter?.update(camera.position, SPAN * SPAN);
    this.update(0, camera, lines);
  }

  dispose(): void {
    this.shelter?.dispose();
  }

  private add(fall: Fall, amount: number, wind: { x: number; z: number }): void {
    const speed = new THREE.Vector3(wind.x * fall.carried, -fall.down, wind.z * fall.carried);
    const box = new THREE.Vector3(...fall.box);
    const mesh = this.instances(Math.round(fall.count * amount), {
      box: { value: box },
      drift: { value: new THREE.Vector3() },
      streak: { value: speed.clone().multiplyScalar(fall.streak) },
      size: { value: fall.size },
      alpha: { value: fall.alpha },
      bright: { value: fall.bright },
    }, `
      vec3 at = mod(seed * box + drift - eye + box * 0.5, box) + eye - box * 0.5;
      ${fall.streak === 0 && fall.size < 1 ? "at.xz += 0.25 * sin(time * (1.0 + seed.xy * 2.0) + seed.zx * 40.0);" : ""}
      float top = textureLod(shelter, at.xz / ${SPAN}.0, 0.0).r;
      vec4 mvPosition = viewMatrix * vec4(at, 1.0);
      float away = length(mvPosition.xyz);
      float across = max(size, away * pixel);
      ${fall.streak > 0
        ? "vec3 along = (viewMatrix * vec4(streak, 0.0)).xyz;\n mvPosition.xyz += along * position.y + normalize(cross(along, mvPosition.xyz)) * position.x * across;"
        : "mvPosition.xy += position.xy * across;"}
      vec2 off = abs(at.xz - eye.xz) / box.xz;
      // A flake or drop thinner than a pixel is drawn as wide as one, but fainter.
      show = alpha * smoothstep(${fall.size > 1 ? "2.0, 9.0" : "0.3, 1.4"}, away) * (1.0 - smoothstep(0.36, 0.5, max(off.x, off.y))) * max(0.35, size / across);
      if (at.y < top) show = 0.0;`);
    this.layers.push({ mesh, speed, box });
  }

  /** Where drops land, for as long as each can be seen. */
  private addSplashes(amount: number): void {
    this.instances(Math.round(SPLASHES * amount), { alpha: { value: 0.5 }, bright: { value: 1.7 } }, `
      float cycle = time * (2.6 + seed.x) + seed.y * 7.0;
      float age = fract(cycle);
      vec2 spot = fract(seed.xz + floor(cycle) * vec2(0.618034, 0.754878)) * ${SPLASH_BOX}.0;
      spot = mod(spot - eye.xz + ${SPLASH_BOX / 2}.0, ${SPLASH_BOX}.0) + eye.xz - ${SPLASH_BOX / 2}.0;
      float top = textureLod(shelter, spot / ${SPAN}.0, 0.0).r;
      vec3 at = vec3(spot.x, top + 0.03, spot.y);
      at.xz += position.xy * (0.03 + 0.11 * age);
      at.y += 0.04 * age;
      vec4 mvPosition = viewMatrix * vec4(at, 1.0);
      show = top < -900.0 ? 0.0 : alpha * (1.0 - age) * (1.0 - smoothstep(6.0, 10.0, length(mvPosition.xyz)));`);
  }

  private instances(count: number, own: Record<string, THREE.IUniform>, place: string): THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial> {
    const quad = new THREE.PlaneGeometry(1, 1);
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.index = quad.index;
    geometry.setAttribute("position", quad.attributes.position);
    geometry.instanceCount = count;
    const random = seededRandom(17);
    geometry.setAttribute("seed", new THREE.InstancedBufferAttribute(Float32Array.from({ length: count * 3 }, random), 3));
    const material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        ...own, time: this.time, eye: this.eye, pixel: this.pixel, shelter: { value: this.shelter!.texture },
        // The colour itself and not a copy, so that it follows the haze.
        haze: { value: (this.scene.fog as THREE.Fog).color },
      },
      vertexShader: `
        attribute vec3 seed;
        uniform vec3 eye, box, drift, streak;
        uniform float time, size, alpha, pixel;
        uniform sampler2D shelter;
        varying vec2 on;
        varying float show;
        void main() {
          on = position.xy * 2.0;
          ${place}
          gl_Position = show > 0.0 ? projectionMatrix * mvPosition : vec4(2.0, 2.0, 2.0, 1.0);
        }`,
      fragmentShader: `
        uniform vec3 haze;
        uniform float bright;
        varying vec2 on;
        varying float show;
        void main() {
          gl_FragColor = vec4(haze * bright, show * smoothstep(1.0, 0.2, dot(on, on)));
          #include <colorspace_fragment>
        }`,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 5;
    this.scene.add(mesh);
    return mesh;
  }
}
