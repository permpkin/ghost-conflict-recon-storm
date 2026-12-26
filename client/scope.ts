import * as THREE from "three";
import type { Vec3 } from "../shared/math";
import { find } from "./dom";
import { loadLocalPicture } from "./local-files";

/** Diameter of the scope, as a share of the height of the screen. `--scope` in style.css is the same. */
const SHARE = 0.64;
/** Layer of marks for getting around, which would be in the way of a shot. */
export const NOT_IN_SCOPE = 1;
const HALF = Math.PI / 360;

/**
 * The round picture in the middle of the screen while aiming through a scope. The world is drawn a second time for it,
 * close up. Things in it are as large as they would be on a whole screen with the gun's `aimFov`.
 */
export class Scope {
  private readonly frame = find("scope");
  private readonly target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
  private readonly eye = new THREE.PerspectiveCamera(10, 1, 0.08, 900);
  private readonly stage = new THREE.Scene();
  private readonly flat = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly disc = new THREE.Mesh(
    new THREE.CircleGeometry(SHARE, 72),
    new THREE.MeshBasicMaterial({ map: this.target.texture, depthTest: false, depthWrite: false, toneMapped: false }),
  );

  constructor() {
    this.stage.add(this.disc);
    this.disc.frustumCulled = false;
  }

  /** Add the rings of the original's sniper sight, if they were converted. It has no lines, so ours stay. */
  async dress(): Promise<void> {
    const picture = await loadLocalPicture("scope");
    if (!picture) return;
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [picture.width, picture.height];
    const g = canvas.getContext("2d")!;
    // Pictures are loaded upside down, the way textures need them.
    g.scale(1, -1);
    g.drawImage(picture, 0, -picture.height);
    this.frame.replaceChildren(canvas);
  }

  hide(): void {
    this.frame.hidden = true;
  }

  /** Draw it over the picture that is already on the canvas. `aim` is where the gun points. */
  draw(renderer: THREE.WebGLRenderer, scene: THREE.Scene, from: Vec3, aim: { yaw: number; pitch: number; roll: number }, aimFov: number): void {
    this.frame.hidden = false;
    const { width, height } = renderer.getDrawingBufferSize(new THREE.Vector2());
    const side = Math.max(1, Math.round(height * SHARE));
    if (this.target.width !== side) this.target.setSize(side, side);
    this.eye.fov = Math.atan(Math.tan(aimFov * HALF) * SHARE) / HALF;
    this.eye.updateProjectionMatrix();
    this.eye.position.set(from.x, from.y, from.z);
    this.eye.rotation.set(aim.pitch, aim.yaw, aim.roll, "YXZ");
    this.flat.right = width / height;
    this.flat.left = -this.flat.right;
    this.flat.updateProjectionMatrix();

    const { autoClear } = renderer;
    const { autoUpdate } = renderer.shadowMap;
    // The shadows are the ones that were just drawn for the whole screen.
    renderer.shadowMap.autoUpdate = false;
    renderer.setRenderTarget(this.target);
    renderer.render(scene, this.eye);
    renderer.setRenderTarget(null);
    renderer.autoClear = false;
    renderer.render(this.stage, this.flat);
    renderer.autoClear = autoClear;
    renderer.shadowMap.autoUpdate = autoUpdate;
  }
}
