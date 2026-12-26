import * as THREE from "three";
import { type GameMap, raycastWorld, terrainHeight, type WorldHit } from "../shared/map";
import { seededRandom } from "../shared/math";
import type { Area } from "../shared/scenery";

const MAX_DROPS = 480;
const GRAVITY = 9.81;
/** Seconds that a drop is drawn at most. */
const LIFETIME = 2;
/** Different stains of each kind, and how many of each there are before the oldest is reused. */
const SHAPES = 2;
const MOST = 90;
const LIFT = 0.012;
/** Flat enough to carry a stain. The rest is drawn rounder or thinner than its solid. */
const FLAT = new Set<WorldHit["kind"]>(["ground", "wall", "roof", "metal", "crate", "brick", "fence", "supply"]);
const X = new THREE.Vector3(1, 0, 0);
const UP = new THREE.Vector3(0, 1, 0);
const Z = new THREE.Vector3(0, 0, 1);

/** Drips have a sheet of their own, or a long trail would push out the larger stains. */
type Kind = "wall" | "floor" | "drip";
/** Smaller than this it is a drip. */
const DRIP = 0.22;

interface Drop {
  p: THREE.Vector3;
  v: THREE.Vector3;
  size: number;
  age: number;
  floor: number;
  /** Width of the stain it leaves, or 0 for one that just falls. */
  stain: number;
}

interface Stain {
  at: THREE.Vector3;
  normal: THREE.Vector3;
  turn: THREE.Quaternion;
  size: number;
  /** From 0 to 1, and how much of it is added per second. */
  spread: number;
  speed: number;
}

/** A sheet of stains that are drawn in one go. The oldest makes way for the newest. */
class Sheet {
  readonly mesh: THREE.InstancedMesh;
  private readonly stains: (Stain | null)[] = [];
  private next = 0;
  private readonly matrix = new THREE.Matrix4();
  private readonly scale = new THREE.Vector3();
  private readonly growing = new Set<number>();

  constructor(map: THREE.Texture) {
    // Drawn over what they are on, which is at the same distance.
    const material = new THREE.MeshLambertMaterial({ map, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
    this.mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), material, MOST);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
  }

  add(stain: Stain): void {
    const i = this.next;
    this.next = (i + 1) % MOST;
    this.stains[i] = stain;
    this.mesh.count = this.stains.length;
    this.growing.add(i);
    this.draw(i);
  }

  update(dt: number): void {
    for (const i of this.growing) {
      const s = this.stains[i];
      if (s) s.spread = Math.min(1, s.spread + dt * s.speed);
      if (!s || s.spread >= 1) this.growing.delete(i);
      this.draw(i);
    }
  }

  removeIf(is: (s: Stain) => boolean): void {
    this.stains.forEach((s, i) => {
      if (!s || !is(s)) return;
      this.stains[i] = null;
      this.draw(i);
    });
  }

  get count(): number {
    return this.stains.filter((s) => s).length;
  }

  private draw(i: number): void {
    const s = this.stains[i];
    if (s) this.matrix.compose(s.at, s.turn, this.scale.setScalar(s.size * Math.sqrt(s.spread)));
    else this.matrix.makeScale(0, 0, 0);
    this.mesh.setMatrixAt(i, this.matrix);
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}

/** Flying blood, and the stains it leaves on walls and the ground. Visual only, so every browser makes its own. */
export class Blood {
  private readonly drops: Drop[] = [];
  private readonly mesh: THREE.InstancedMesh;
  private readonly sheets: Record<Kind, Sheet[]>;
  private readonly matrix = new THREE.Matrix4();
  private readonly turn = new THREE.Quaternion();
  private readonly scale = new THREE.Vector3();

  constructor(
    scene: THREE.Scene,
    private readonly map: GameMap,
  ) {
    this.mesh = new THREE.InstancedMesh(new THREE.OctahedronGeometry(0.5), new THREE.MeshLambertMaterial({ color: 0x7a0f0b }), MAX_DROPS);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    const sheets = (kind: Kind) => Array.from({ length: SHAPES }, (_, i) => new Sheet(stainTexture(kind, i)));
    this.sheets = { wall: sheets("wall"), floor: sheets("floor"), drip: sheets("drip") };
    scene.add(this.mesh, ...this.all.map((s) => s.mesh));
  }

  private get all(): Sheet[] {
    return [...this.sheets.wall, ...this.sheets.floor, ...this.sheets.drip];
  }

  get stainCount(): number {
    return this.all.reduce((sum, s) => sum + s.count, 0);
  }

  /** Throw `count` drops along `velocity`, spread out by `wide` metres per second. `stains` of them leave a mark. */
  spray(at: THREE.Vector3, velocity: THREE.Vector3, wide: number, count: number, stains: number, stain = 0.4): void {
    const any = () => (Math.random() + Math.random() - 1) * wide;
    const floor = terrainHeight(this.map, at.x, at.z, at.y);
    this.drops.splice(0, Math.max(0, this.drops.length + count - MAX_DROPS));
    for (let i = 0; i < count; i++) {
      const v = velocity.clone().multiplyScalar(0.5 + Math.random() * 0.7);
      this.drops.push({
        p: at.clone(),
        v: v.add(new THREE.Vector3(any(), any(), any())),
        size: 0.012 + Math.random() * 0.022,
        age: 0,
        floor,
        stain: i < stains ? stain * (0.6 + Math.random() * 0.8) : 0,
      });
    }
  }

  /** A puddle that spreads out under a body. */
  pool(at: THREE.Vector3): void {
    const hit = this.probe(at, new THREE.Vector3(0, -1, 0), 1.2);
    if (hit) this.stain(hit, 0.8 + Math.random() * 0.5, 0.16);
  }

  private probe(from: THREE.Vector3, dir: THREE.Vector3, max: number): { at: THREE.Vector3; normal: THREE.Vector3 } | null {
    const hit = raycastWorld(this.map, from, dir, max);
    if (!hit || !FLAT.has(hit.kind)) return null;
    const at = from.clone().addScaledVector(dir, hit.t);
    return { at, normal: facing(this.map, hit, at) };
  }

  private stain({ at, normal }: { at: THREE.Vector3; normal: THREE.Vector3 }, wanted: number, speed: number): void {
    if (this.map.water !== null && at.y < this.map.water) return;
    const kind: Kind = Math.abs(normal.y) < 0.6 ? "wall" : wanted < DRIP ? "drip" : "floor";
    const across = kind === "wall" ? UP.clone().cross(normal).normalize() : X.clone().addScaledVector(normal, -normal.x).normalize();
    const turn = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(across, normal.clone().cross(across), normal));
    // Blood runs down a wall, but lies any way round on the ground.
    turn.multiply(new THREE.Quaternion().setFromAxisAngle(Z, kind === "wall" ? (Math.random() - 0.5) * 0.4 : Math.random() * Math.PI * 2));
    const size = [1, 0.6, 0.35].map((s) => s * wanted).find((s) => this.fits(at, normal, turn, s));
    if (size === undefined) return;
    const sheets = this.sheets[kind];
    sheets[Math.floor(Math.random() * sheets.length)].add({ at: at.clone().addScaledVector(normal, LIFT), normal, turn, size, spread: 0.15, speed });
  }

  /** Whether there is surface behind every corner, so that nothing hangs over an edge. */
  private fits(at: THREE.Vector3, normal: THREE.Vector3, turn: THREE.Quaternion, size: number): boolean {
    const inward = normal.clone().negate();
    return [[-1, -1], [1, -1], [-1, 1], [1, 1]].every(([x, y]) => {
      const corner = new THREE.Vector3(x, y, 0).multiplyScalar(size * 0.36).applyQuaternion(turn).add(at).addScaledVector(normal, 0.07);
      return raycastWorld(this.map, corner, inward, 0.13) !== null;
    });
  }

  /** Something broke or the ground sank here. Stains go with what they were on. */
  mapChanged({ minX, maxX, minZ, maxZ }: Area): void {
    const near = 0.6;
    for (const sheet of this.all) {
      sheet.removeIf(({ at, normal }) => {
        if (at.x < minX - near || at.x > maxX + near || at.z < minZ - near || at.z > maxZ + near) return false;
        return raycastWorld(this.map, at.clone().addScaledVector(normal, 0.05), normal.clone().negate(), 0.12) === null;
      });
    }
  }

  clear(): void {
    this.drops.length = 0;
    for (const sheet of this.all) sheet.removeIf(() => true);
  }

  update(dt: number): void {
    for (const sheet of this.all) sheet.update(dt);
    if (this.drops.length === 0 && this.mesh.count === 0) return;
    for (let i = this.drops.length - 1; i >= 0; i--) if (!this.fly(this.drops[i], dt)) this.drops.splice(i, 1);
    this.drops.forEach((d, i) => {
      const speed = d.v.length();
      this.turn.setFromUnitVectors(Z, d.v.clone().divideScalar(speed || 1));
      this.scale.set(d.size, d.size, d.size * (1 + Math.min(6, speed * 0.7)));
      this.mesh.setMatrixAt(i, this.matrix.compose(d.p, this.turn, this.scale));
    });
    this.mesh.count = this.drops.length;
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  /** Returns false once the drop is gone. */
  private fly(d: Drop, dt: number): boolean {
    d.age += dt;
    d.v.y -= GRAVITY * dt;
    const step = d.v.clone().multiplyScalar(dt);
    if (d.stain > 0) {
      const length = step.length();
      const hit = length > 0 && raycastWorld(this.map, d.p, step.clone().divideScalar(length), length);
      if (hit) {
        const at = d.p.clone().addScaledVector(step, hit.t / length);
        if (FLAT.has(hit.kind)) this.stain({ at, normal: facing(this.map, hit, at) }, d.stain, 9);
        return false;
      }
    } else if (d.p.y < d.floor) return false;
    d.p.add(step);
    return d.age < LIFETIME;
  }
}

/** Which way the surface at a hit faces. */
export function facing(map: GameMap, { box, normal }: WorldHit, { x, y, z }: THREE.Vector3Like): THREE.Vector3 {
  if (normal) return new THREE.Vector3().copy(normal);
  if (box) {
    const [a, b, c] = [(x - box.x) / box.hx, (y - box.y) / box.hy, (z - box.z) / box.hz];
    // The face it is on is the one it is nearest to, whatever the proportions of the box.
    const gaps = [(1 - Math.abs(a)) * box.hx, (1 - Math.abs(b)) * box.hy, (1 - Math.abs(c)) * box.hz];
    const least = gaps.indexOf(Math.min(...gaps));
    return new THREE.Vector3(...[a, b, c].map((v, i) => (i === least ? Math.sign(v) : 0)));
  }
  const e = 0.25;
  const slope = (dx: number, dz: number) => terrainHeight(map, x - dx, z - dz) - terrainHeight(map, x + dx, z + dz);
  return new THREE.Vector3(slope(e, 0), 2 * e, slope(0, e)).normalize();
}

const textures = new Map<string, THREE.Texture>();

function stainTexture(kind: Kind, shape: number): THREE.Texture {
  const key = `${kind}:${shape}`;
  const old = textures.get(key);
  if (old) return old;
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const g = canvas.getContext("2d")!;
  const random = seededRandom(shape * 97 + (kind === "wall" ? 11 : 5));
  const spot = (x: number, y: number, r: number, stretch = 1, turn = 0) => {
    g.beginPath();
    g.ellipse(x, y, r * stretch, r, turn, 0, Math.PI * 2);
    g.fill();
  };
  // Dark in the middle where it is thick, redder where it is thin.
  for (const [color, share] of [["rgb(92 12 9 / 0.85)", 1], ["rgb(58 5 4 / 0.75)", 0.72]] as const) {
    const again = seededRandom(shape * 31 + 3);
    for (let i = 0; i < 9; i++) {
      const [a, d] = [again() * Math.PI * 2, again() * size * 0.13];
      g.fillStyle = color;
      spot(size / 2 + Math.cos(a) * d, size * 0.46 + Math.sin(a) * d, (size * 0.07 + again() * size * 0.07) * share);
    }
  }
  g.fillStyle = "rgb(84 10 8 / 0.9)";
  for (let i = 0; i < 34; i++) {
    const a = random() * Math.PI * 2;
    const d = size * (0.17 + random() ** 1.6 * 0.26);
    spot(size / 2 + Math.cos(a) * d, size * 0.46 + Math.sin(a) * d, 0.7 + random() * 2.6, 1 + random() * 1.6, a);
  }
  if (kind === "wall") {
    for (let i = 0; i < 5; i++) {
      const [x, y, length] = [size * (0.38 + random() * 0.24), size * 0.5, size * (0.12 + random() * 0.3)];
      const width = 1.6 + random() * 1.6;
      g.fillRect(x - width / 2, y, width, length);
      spot(x, y + length, width * 0.9);
    }
  }
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  textures.set(key, t);
  return t;
}
