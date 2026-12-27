import * as THREE from "three";
import { VehicleStatus } from "../shared/fleet";
import { beamOf, HEADLIGHTS, isWhole, LAMPS, TORCH } from "../shared/lamps";
import type { GameMap } from "../shared/map";
import { aimDirection, damp } from "../shared/math";
import { rotate } from "../shared/quat";
import { Button, Life } from "../shared/soldier";
import { isDark } from "../shared/sun";
import { toWorld, VEHICLES } from "../shared/vehicle";
import { graphics } from "./graphics";
import type { SoldierState, SoldierView } from "./soldier-view";
import type { CarState } from "./vehicle-view";

/** Something that could light up what is around it. */
interface Source {
  key: string;
  at: THREE.Vector3;
  toward: THREE.Vector3;
  angle: number;
  reach: number;
  color: number;
  power: number;
  /** Nothing closer than this throws a shadow, such as its own post. */
  clear: number;
  /** Lower goes first when there are more of them than lights. */
  rank: number;
  /** Where its lamps glow, and how large. */
  glows: THREE.Vector3[];
  glow: number;
}

/** Where we point our own torch. */
export interface Aim {
  yaw: number;
  pitch: number;
  /** The end of the barrel as we see it from our own eyes, or null when we look on from behind. */
  gun: THREE.Vector3 | null;
}

const WARM = 0xffc98a;
const COLD = 0xe4eeff;
/** Everyone else's lights come after our own. */
const FIRST = -1000;
/** Lamps are looked at again this often, in seconds, to see whether they still have their glass. */
const CHECK = 0.4;

class Slot {
  readonly light = new THREE.SpotLight(0xffffff, 0, 1, 0.5, 0.55, 1);
  readonly cone: THREE.Mesh<THREE.ConeGeometry, THREE.ShaderMaterial>;
  key: string | null = null;
  private share = 0;

  constructor(scene: THREE.Scene, shape: THREE.ConeGeometry, shadows: boolean) {
    const { light } = this;
    if (shadows) {
      light.castShadow = true;
      light.shadow.mapSize.setScalar(512);
      light.shadow.bias = -0.002;
      light.shadow.normalBias = 0.03;
    }
    this.cone = new THREE.Mesh(shape, beamMaterial());
    this.cone.frustumCulled = false;
    this.cone.renderOrder = 3;
    scene.add(light, light.target, this.cone);
  }

  /** Fade towards what this one shows, or out when that has gone. */
  update(dt: number, source: Source | undefined, haze: number): void {
    this.share = damp(this.share, source ? 1 : 0, 14, dt);
    if (this.share < 0.02 && !source) this.key = null;
    const { light, cone } = this;
    if (source) {
      light.position.copy(source.at);
      light.target.position.copy(source.at).add(source.toward);
      light.target.updateMatrixWorld();
      Object.assign(light, { angle: source.angle, distance: source.reach * 1.35 });
      light.color.set(source.color);
      const { camera } = light.shadow;
      if (camera.near !== source.clear) {
        camera.near = source.clear;
        camera.updateProjectionMatrix();
      }
      light.userData.power = source.power;
      const wide = Math.tan(source.angle * 0.8);
      const long = source.reach * (wide > 1 ? 0.3 : 0.5);
      cone.position.copy(source.at);
      cone.quaternion.setFromUnitVectors(FORWARD, source.toward);
      cone.scale.set(wide * long, wide * long, long);
      cone.material.uniforms.color.value.set(source.color);
    }
    light.intensity = this.key === null ? 0 : (light.userData.power as number) * this.share;
    cone.material.uniforms.strength.value = haze * this.share;
    cone.visible = this.key !== null && haze > 0;
  }
}

const FORWARD = new THREE.Vector3(0, 0, -1);

/**
 * Torches, lamps and headlights. The number of real lights never changes while a map is open, because every change
 * has all materials made again. They go to the sources that matter most, and the others only glow.
 */
export class Lights {
  private readonly slots: Slot[];
  private readonly glows: THREE.Sprite[] = [];
  private readonly glowing = new THREE.SpriteMaterial({ map: glowTexture(), blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
  private readonly dark: boolean;
  private lamps: Source[] = [];
  private lit: Source[] = [];
  private check = 0;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly map: GameMap,
    private readonly far: number,
  ) {
    this.dark = isDark(map);
    const shape = new THREE.ConeGeometry(1, 1, 24, 1, true).translate(0, -0.5, 0).rotateX(Math.PI / 2);
    this.slots = Array.from({ length: Number(graphics.lights) }, (_, i) => new Slot(scene, shape, i === 0 && graphics.lightShadows === "on"));
    this.lampsChanged();
  }

  /** Lamps were put on the map or taken off it. */
  lampsChanged(): void {
    this.lamps = (this.dark ? this.map.lamps : []).map((l, i) => {
      const at = new THREE.Vector3(l.x, l.y, l.z);
      const { angle, reach } = LAMPS[l.kind];
      const toward = new THREE.Vector3().copy(beamOf(l));
      const street = l.kind === "street";
      return { key: `lamp${i}`, at, toward, angle, reach, color: street ? WARM : COLD, power: street ? 22 : 60, clear: 0.9, rank: 0, glows: [at], glow: street ? 1.5 : 2.2 };
    });
    this.check = 0;
  }

  update(dt: number, camera: THREE.Camera, states: readonly SoldierState[], views: readonly SoldierView[], cars: readonly CarState[], mine: number | null, aim: Aim): void {
    const eye = camera.position;
    this.check -= dt;
    if (this.check <= 0) {
      this.check = CHECK;
      this.lit = this.lamps.filter((_, i) => isWhole(this.map, this.map.lamps[i]));
    }
    for (const l of this.lit) l.rank = l.at.distanceTo(eye);
    const sources = [...this.lit, ...this.torches(eye, states, views, mine, aim), ...this.headlights(eye, states, cars)]
      .filter((s) => s.rank - s.reach < this.far)
      .sort((a, b) => a.rank - b.rank);
    this.assign(dt, sources);
    this.drawGlows(sources, eye);
  }

  private torches(eye: THREE.Vector3, states: readonly SoldierState[], views: readonly SoldierView[], mine: number | null, aim: Aim): Source[] {
    return states.flatMap((s, id) => {
      if (!s || s.hidden || s.life !== Life.Active || s.ride || (s.buttons & Button.Torch) === 0 || !views[id]) return [];
      const own = id === mine;
      const at = (own && aim.gun) || views[id].muzzleWorld();
      const { x, y, z } = own ? aimDirection(aim.yaw, aim.pitch) : aimDirection(s.yaw, s.pitch);
      return [{
        key: `torch${id}`, at, toward: new THREE.Vector3(x, y, z), angle: TORCH.angle * 1.15, reach: TORCH.reach, color: COLD, power: 42, clear: 0.15,
        rank: own ? FIRST : at.distanceTo(eye), // It would only shine in our own eyes there.
        glows: own && aim.gun ? [] : [at], glow: 0.7,
      }];
    });
  }

  private headlights(eye: THREE.Vector3, states: readonly SoldierState[], cars: readonly CarState[]): Source[] {
    return cars.flatMap((c, i) => {
      const driver = c?.seats[0];
      if (driver == null || c.status !== VehicleStatus.Fine || ((states[driver]?.buttons ?? 0) & Button.Torch) === 0) return [];
      const { at, half } = VEHICLES[c.kind].hull;
      const front = (x: number) => new THREE.Vector3().copy(toWorld(c, { x, y: at.y + 0.05, z: at.z - half.z - 0.08 }));
      const { tilt, angle, reach } = HEADLIGHTS;
      const toward = new THREE.Vector3().copy(rotate(c.q, { x: 0, y: -Math.sin(tilt), z: -Math.cos(tilt) }));
      const middle = front(0);
      return [{
        key: `car${i}`, at: middle, toward, angle, reach, color: COLD, power: 70, clear: 0.15,
        rank: middle.distanceTo(eye), glows: [front(-half.x * 0.7), front(half.x * 0.7)], glow: 1,
      }];
    });
  }

  private assign(dt: number, sources: Source[]): void {
    const haze = this.dark ? 0.16 : 0;
    // The light with shadows always takes the first.
    const first = this.slots[0].light.castShadow ? sources.slice(0, 1) : [];
    if (first.length > 0) this.slots[0].key = first[0].key;
    const pool = this.slots.slice(this.slots[0].light.castShadow ? 1 : 0);
    const wanted = new Map([...first, ...sources.slice(first.length, first.length + pool.length)].map((s) => [s.key, s]));
    const free = pool.filter((s) => s.key === null);
    for (const s of wanted.values()) {
      if (this.slots.some((slot) => slot.key === s.key)) continue;
      const slot = free.pop();
      if (slot) slot.key = s.key;
    }
    this.slots.forEach((slot, i) => {
      const twice = i > 0 && slot.key === this.slots[0].key;
      slot.update(dt, slot.key === null || twice ? undefined : wanted.get(slot.key), haze);
    });
  }

  private drawGlows(sources: Source[], eye: THREE.Vector3): void {
    let n = 0;
    for (const s of sources) {
      // A light seen from the side is dimmer than one that shines at us.
      const facing = new THREE.Vector3().subVectors(eye, s.at).normalize().dot(s.toward);
      const bright = s.angle > 1 ? 1 : 0.3 + 0.9 * Math.max(0, facing) ** 3;
      for (const at of s.glows) {
        const sprite = (this.glows[n] ??= this.addGlow());
        n++;
        sprite.visible = true;
        sprite.position.copy(at);
        sprite.scale.setScalar(s.glow * bright);
        sprite.material.color.set(s.color);
        sprite.material.opacity = (this.dark ? 0.9 : 0.35) * Math.exp((-1.5 * at.distanceTo(eye)) / this.far);
      }
    }
    for (; n < this.glows.length; n++) this.glows[n].visible = false;
  }

  private addGlow(): THREE.Sprite {
    const sprite = new THREE.Sprite(this.glowing.clone());
    sprite.renderOrder = 4;
    this.scene.add(sprite);
    return sprite;
  }
}

/** Light caught in the air along a beam. */
function beamMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
    uniforms: { color: { value: new THREE.Color() }, strength: { value: 0 } },
    vertexShader: `
      varying vec3 facing, seen;
      varying float along;
      void main() {
        along = -position.z;
        // Across the beam, however much the cone was stretched.
        facing = mat3(modelViewMatrix) * vec3(position.xy, 0.0);
        vec4 at = modelViewMatrix * vec4(position, 1.0);
        seen = at.xyz;
        gl_Position = projectionMatrix * at;
      }`,
    fragmentShader: `
      uniform vec3 color;
      uniform float strength;
      varying vec3 facing, seen;
      varying float along;
      void main() {
        float edge = abs(dot(normalize(facing), normalize(seen)));
        float fade = pow(1.0 - along, 2.0) * smoothstep(0.0, 0.03, along) * edge * edge * smoothstep(0.2, 2.5, length(seen));
        gl_FragColor = vec4(color, strength * fade);
        #include <colorspace_fragment>
      }`,
  });
}

function glowTexture(): THREE.Texture {
  const canvas = Object.assign(document.createElement("canvas"), { width: 64, height: 64 });
  const g = canvas.getContext("2d")!;
  const glow = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  for (const [at, alpha] of [[0, 1], [0.12, 0.85], [0.3, 0.25], [1, 0]]) glow.addColorStop(at, `rgb(255 255 255 / ${alpha})`);
  g.fillStyle = glow;
  g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(canvas);
}
