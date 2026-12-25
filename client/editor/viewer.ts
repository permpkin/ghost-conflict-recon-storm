import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { type GameMap, terrainHeight } from "../../shared/map";
import { Scenery } from "../../shared/scenery";
import { createVehicle } from "../../shared/vehicle";
import { addCrates } from "../arsenal-view";
import { dressFor } from "../originals";
import type { LevelFiles } from "../level-view";
import { buildScene, disposeScene, moveSun } from "../scene";
import { SceneryView } from "../scenery-view";
import { VehicleView } from "../vehicle-view";

/** The map as the game draws it, seen from a camera you can swing around. Built only when asked for. */
export class Viewer {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly camera = new THREE.PerspectiveCamera(50, 1, 0.5, 900);
  private readonly controls: OrbitControls;
  private stage: { scene: THREE.Scene; sun: THREE.DirectionalLight; view: SceneryView } | null = null;
  private queued = false;

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
    this.renderer.shadowMap.enabled = true;
    this.camera.position.set(46, 58, 104);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.maxPolarAngle = 1.5;
    this.controls.minDistance = 6;
    this.controls.addEventListener("change", () => this.draw());
    new ResizeObserver(() => this.draw()).observe(canvas);
  }

  /** Free everything that was built. */
  clear(): void {
    if (!this.stage) return;
    this.stage.view.physics.dispose();
    disposeScene(this.stage.scene);
    this.stage = null;
  }

  /** Converted levels come with files to draw them. */
  show(map: GameMap, files?: LevelFiles): void {
    this.clear();
    dressFor(map);
    const { scene, sun, zones } = buildScene(map, files);
    const view = new SceneryView(scene, zones, new Scenery(map), files?.trees);
    // The game's fog would hide the ground from up here.
    const fog = scene.fog as THREE.Fog;
    fog.near *= 4;
    fog.far *= 4;
    // Shadows only cover the area around a player in the game. Here they cover more, less sharply.
    const c = sun.shadow.camera;
    const spread = Math.max(1, map.size / 240);
    this.controls.maxDistance = 260 * spread;
    c.left = c.bottom = -map.size * 0.6;
    c.right = c.top = map.size * 0.6;
    c.near = -200 * spread;
    c.far = 300 * spread;
    sun.shadow.mapSize.setScalar(2048);
    moveSun(sun, 0, terrainHeight(map, 0, 0), 0);
    map.vehicles.forEach((v) => {
      const car = new VehicleView(v.kind, map);
      const { x, y, z, q } = createVehicle(map, v.kind, v.x, v.z, v.yaw, v.y);
      car.group.position.set(x, y, z);
      car.group.quaternion.set(q.x, q.y, q.z, q.w);
      scene.add(car.group);
    });
    addCrates(zones, map);
    this.stage = { scene, sun, view };
    this.draw();
  }

  /** Look at a place from nearby. */
  lookAt(x: number, y: number, z: number): void {
    const move = new THREE.Vector3(x, y, z).sub(this.controls.target);
    this.controls.target.add(move);
    this.camera.position.add(move);
    this.controls.update();
    this.draw();
  }

  private draw(): void {
    if (this.queued) return;
    this.queued = true;
    requestAnimationFrame(() => {
      this.queued = false;
      const { clientWidth: w, clientHeight: h } = this.canvas;
      if (!this.stage || w === 0 || h === 0) return;
      this.renderer.setSize(w, h, false);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.render(this.stage.scene, this.camera);
    });
  }
}
