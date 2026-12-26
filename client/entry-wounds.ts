import * as THREE from "three";
import { seededRandom } from "../shared/math";
import type { SoldierView } from "./soldier-view";

/** Wounds drawn at once. The oldest makes way for the newest. */
const MOST = 256;
/** Seconds until the cloth around a wound is soaked. */
const SOAK = 2.5;

interface EntryWound {
  view: SoldierView;
  bone: THREE.Object3D;
  /** Where it sits on that bone. */
  on: THREE.Matrix4;
  size: number;
  age: number;
}

/** Bullet holes in soldiers. They stick to the bone under them, so they move with the body and with torn limbs. */
export class EntryWounds {
  private readonly mesh: THREE.InstancedMesh;
  private wounds: EntryWound[] = [];
  private readonly matrix = new THREE.Matrix4();
  private readonly scale = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    const patch = new THREE.PlaneGeometry(1, 1, 4, 4);
    const { position } = patch.attributes;
    // Bent a little around the body, so the edges don't stand off a limb.
    for (let i = 0; i < position.count; i++) position.setZ(i, -0.3 * (position.getX(i) ** 2 + position.getY(i) ** 2));
    patch.computeVertexNormals();
    const material = new THREE.MeshLambertMaterial({ map: woundTexture(), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -16 });
    this.mesh = new THREE.InstancedMesh(patch, material, MOST);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    scene.add(this.mesh);
  }

  get count(): number {
    return this.wounds.length;
  }

  /** A shot of this force landed at `at`, going along `dir`. */
  add(view: SoldierView, at: THREE.Vector3, dir: THREE.Vector3, force: number): void {
    const skin = view.skinAt(at, dir);
    if (!skin) return;
    if (this.wounds.length >= MOST) this.wounds.shift();
    const turn = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), skin.normal);
    turn.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.random() * Math.PI * 2));
    const placed = new THREE.Matrix4().compose(skin.at.addScaledVector(skin.normal, 0.004), turn, new THREE.Vector3(1, 1, 1));
    this.wounds.push({ view, bone: skin.bone, on: placed.premultiply(skin.bone.matrixWorld.clone().invert()), size: 0.075 + 0.02 * Math.min(3, force), age: 0 });
  }

  /** Someone was treated, or is somebody new. */
  heal(view: SoldierView): void {
    this.wounds = this.wounds.filter((w) => w.view !== view);
  }

  clear(): void {
    this.wounds = [];
  }

  /** Runs after the soldiers have their pose for this frame. */
  update(dt: number): void {
    if (this.wounds.length === 0 && this.mesh.count === 0) return;
    this.wounds = this.wounds.filter(({ view, bone }) => view.group.parent !== null && view.has(bone));
    for (const view of new Set(this.wounds.map((w) => w.view))) if (view.group.visible) view.group.updateMatrixWorld();
    let count = 0;
    for (const w of this.wounds) {
      w.age += dt;
      if (!w.view.group.visible) continue;
      const size = w.size * (0.45 + 0.55 * Math.sqrt(Math.min(1, w.age / SOAK)));
      this.mesh.setMatrixAt(count++, this.matrix.multiplyMatrices(w.bone.matrixWorld, w.on).scale(this.scale.setScalar(size)));
    }
    this.mesh.count = count;
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}

let texture: THREE.Texture | null = null;

/** A dark hole in torn, bloody cloth. */
function woundTexture(): THREE.Texture {
  if (texture) return texture;
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const g = canvas.getContext("2d")!;
  const random = seededRandom(8);
  const ring = (count: number, out: number, r: number, color: string) => {
    g.fillStyle = color;
    for (let i = 0; i < count; i++) {
      const [a, d] = [(i / count) * Math.PI * 2 + random(), out * (0.7 + random() * 0.6)];
      g.beginPath();
      g.arc(size / 2 + Math.cos(a) * d, size / 2 + Math.sin(a) * d, r * (0.6 + random() * 0.8), 0, Math.PI * 2);
      g.fill();
    }
  };
  ring(14, 15, 7, "rgb(110 14 10 / 0.6)");
  ring(10, 7, 8, "rgb(128 16 11 / 0.95)");
  ring(6, 3, 5, "rgb(52 4 3)");
  ring(4, 1, 3.4, "rgb(12 2 2)");
  texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}
