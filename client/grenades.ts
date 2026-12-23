import * as THREE from "three";
import { stepGrenade, throwGrenade } from "../shared/grenade";
import type { GameMap } from "../shared/map";
import type { GrenadeRow } from "../shared/protocol";
import type { Body } from "../shared/soldier";
import type { CarState } from "./vehicle-view";

const MAX_POINTS = 64;

/** Grenades in flight, and the arc shown while winding up a throw. */
export class GrenadeView {
  private readonly shell = new THREE.IcosahedronGeometry(0.065, 1).scale(0.9, 1.25, 0.9);
  private readonly material = new THREE.MeshLambertMaterial({ color: 0x4a5232 });
  private readonly live = new Map<number, THREE.Mesh>();
  private readonly arc: THREE.Line;
  private readonly landing: THREE.Mesh;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly map: GameMap,
  ) {
    const path = new THREE.BufferGeometry();
    path.setAttribute("position", new THREE.BufferAttribute(new Float32Array(MAX_POINTS * 3), 3));
    this.arc = new THREE.Line(
      path,
      new THREE.LineBasicMaterial({ color: 0xe8c530, transparent: true, opacity: 0.75, fog: false }),
    );
    this.arc.frustumCulled = false;
    this.landing = new THREE.Mesh(
      new THREE.RingGeometry(0.2, 0.28, 20).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xe8c530, side: THREE.DoubleSide, fog: false, depthTest: false, transparent: true }),
    );
    this.arc.visible = this.landing.visible = false;
    scene.add(this.arc, this.landing);
  }

  /** `aiming` is our own body while it holds a throw. */
  update(dt: number, rows: readonly GrenadeRow[], aiming: Body | null, cars: readonly CarState[]): void {
    const seen = new Set<number>();
    for (const [id, x, y, z] of rows) {
      seen.add(id);
      let mesh = this.live.get(id);
      if (!mesh) {
        mesh = new THREE.Mesh(this.shell, this.material);
        mesh.castShadow = true;
        mesh.position.set(x, y, z);
        this.live.set(id, mesh);
        this.scene.add(mesh);
      }
      const moved = Math.hypot(x - mesh.position.x, y - mesh.position.y, z - mesh.position.z);
      mesh.position.set(x, y, z);
      if (dt > 0) mesh.rotateX(moved * 5).rotateZ(moved * 2);
    }
    for (const [id, mesh] of this.live) {
      if (seen.has(id)) continue;
      this.scene.remove(mesh);
      this.live.delete(id);
    }
    this.preview(aiming, cars);
  }

  private preview(body: Body | null, cars: readonly CarState[]): void {
    this.arc.visible = this.landing.visible = body !== null;
    if (!body) return;
    const g = throwGrenade(this.map, body, body.windup);
    const vehicles = cars.map((c) => ({ state: c, kind: c.kind }));
    const points = this.arc.geometry.attributes.position as THREE.BufferAttribute;
    let n = 0;
    while (g.fuse > 0 && n < MAX_POINTS) {
      points.setXYZ(n++, g.p.x, g.p.y, g.p.z);
      stepGrenade(this.map, g, vehicles);
      stepGrenade(this.map, g, vehicles);
    }
    points.needsUpdate = true;
    this.arc.geometry.setDrawRange(0, n);
    this.landing.position.set(g.p.x, g.p.y + 0.04, g.p.z);
  }
}
