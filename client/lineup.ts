import * as THREE from "three";
import { type Outfits, SQUAD_ROLES } from "../shared/loadout";
import type { Biome, GameMap } from "../shared/map";
import { buildMap } from "../shared/map-build";
import { sketch } from "../shared/maps/sketch";
import { damp } from "../shared/math";
import type { Team } from "../shared/protocol";
import { Button, GRENADES, Life, Stance } from "../shared/soldier";
import { Physics } from "./physics";
import { type SoldierState, SoldierView } from "./soldier-view";

const GAP = 1.05;
/** How far the chosen soldier stands in front of the others. */
const FORWARD = 1;

/** The squad on parade, drawn like in a match but on a stage of its own. */
export class Lineup {
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(34, 1, 0.1, 40);
  private readonly physics: Physics;
  private readonly map: GameMap;
  private readonly views: SoldierView[] = [];
  private readonly forward = SQUAD_ROLES.map(() => 0);
  private readonly focus = new THREE.Vector3(0, 0.95, 0);
  /** How far the chosen soldier was turned by hand. */
  turn = 0;
  chosen = 0;
  /** Show the sidearm in the chosen soldier's hands. */
  sidearm = false;

  constructor(biome: Biome, private readonly side: { team: Team; versus: boolean }) {
    const spawn = { x: 0, z: 0, yaw: 0 };
    const file = sketch({ name: "Stage", biome, hour: 12, size: 120, relief: 4, water: null, height: () => 0, zones: [], spawns: [spawn, spawn], vehicles: [] });
    this.map = buildMap(file);
    this.physics = new Physics(this.map);
    this.scene.background = new THREE.Color(0x1a2329);
    this.scene.fog = new THREE.Fog(0x1a2329, 7, 15);
    this.scene.add(new THREE.HemisphereLight(0xdfe8ee, 0x5a5348, 1.7));
    const sun = new THREE.DirectionalLight(0xfff0d8, 2.6);
    sun.position.set(3, 6, -5);
    sun.castShadow = true;
    sun.shadow.mapSize.setScalar(1024);
    Object.assign(sun.shadow.camera, { left: -4, right: 4, top: 4, bottom: -4 });
    const floor = new THREE.Mesh(new THREE.CircleGeometry(20, 48).rotateX(-Math.PI / 2), new THREE.MeshLambertMaterial({ color: 0x4a4d4a }));
    floor.receiveShadow = true;
    this.scene.add(sun, floor);
  }

  /** Dress one soldier, or everyone. */
  dress(outfits: Outfits, only?: number): void {
    SQUAD_ROLES.forEach((role, i) => {
      if (only !== undefined && only !== i) return;
      const old = this.views[i];
      if (old) this.scene.remove(old.group);
      old?.dispose();
      this.views[i] = new SoldierView({ id: i, role, outfit: outfits[role], team: this.side.team, name: "" }, this.map, this.physics, this.side.versus);
      this.scene.add(this.views[i].group);
    });
  }

  /** `covered` is how much of the left of the screen the panel takes, in pixels. */
  draw(renderer: THREE.WebGLRenderer, dt: number, covered: number): void {
    const wide = Math.max(1, innerWidth - covered);
    this.views.forEach((view, i) => {
      const mine = i === this.chosen;
      this.forward[i] = damp(this.forward[i], mine ? FORWARD : 0, 7, dt);
      view.update(dt, standing(this.placeOf(i), -this.forward[i], mine ? this.turn : 0, mine && this.sidearm));
      view.settle();
    });
    this.focus.x = damp(this.focus.x, this.placeOf(this.chosen) * 0.8, 6, dt);
    this.camera.aspect = innerWidth / innerHeight;
    // Room for the whole body, however narrow the free part of the screen is.
    const back = 4.6 * Math.max(1, 0.75 / (wide / innerHeight));
    this.camera.position.set(this.focus.x, 1.35, -FORWARD - back);
    this.camera.lookAt(this.focus);
    this.camera.setViewOffset(innerWidth, innerHeight, -covered / 2, 0, innerWidth, innerHeight);
    renderer.render(this.scene, this.camera);
  }

  /** The camera looks at their faces, so the first one stands on its left. */
  private placeOf(i: number): number {
    return ((SQUAD_ROLES.length - 1) / 2 - i) * GAP;
  }

  dispose(): void {
    for (const view of this.views) view.dispose();
    this.physics.dispose();
    this.scene.traverse((o) => {
      if (o instanceof THREE.DirectionalLight) o.dispose();
    });
  }
}

const standing = (x: number, z: number, yaw: number, sidearm: boolean): SoldierState => ({
  hidden: false, grip: 0, injured: 0, grenades: GRENADES, x, y: 0, z, yaw, pitch: 0, stance: Stance.Stand, life: Life.Active, buttons: sidearm ? Button.Sidearm : 0, reloading: false,
  lean: 0, twist: 0, tilt: 0, rise: 0, stagger: 0, knock: 0, fall: 0, hp: 1, dive: 0, diveTime: 0, coverX: 0, coverZ: 0,
});
