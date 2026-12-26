import * as THREE from "three";
import { beforeAll, describe, expect, it } from "vitest";
import { BulletHoles } from "../client/bullet-holes";
import { SceneryView } from "../client/scenery-view";
import { VehicleView } from "../client/vehicle-view";
import { Zones } from "../client/zones";
import { type ItemKind, usualItem } from "../shared/items";
import { buildMap } from "../shared/map-build";
import { raycastWorld } from "../shared/map";
import { sketch } from "../shared/maps/sketch";
import { Scenery } from "../shared/scenery";

beforeAll(() => {
  const paint: object = new Proxy({}, { get: (_, key) => (key === "getImageData" || key === "createImageData" ? () => ({ data: new Uint8ClampedArray(4 * 256 * 256) }) : () => paint), set: () => true });
  Object.assign(globalThis, { document: { createElement: () => ({ getContext: () => paint, width: 1, height: 1 }) } });
});

function range(kind?: ItemKind) {
  const file = sketch({
    name: "Range", biome: "desert", hour: 12, size: 120, relief: 20, water: null, height: () => 5,
    zones: [], spawns: [{ x: 0, z: 50, yaw: 0 }, { x: 0, z: -50, yaw: 0 }], vehicles: [],
  });
  const map = buildMap({ ...file, items: kind ? [usualItem(kind, 0, 0)] : [] });
  const [scene, scenery] = [new THREE.Scene(), new Scenery(map)];
  const zones = new Zones(scene, map.size, 100);
  const holes = new BulletHoles(zones, scenery, new SceneryView(scene, zones, scenery));
  scenery.listen((area, change) => change !== "reload" && holes.mapChanged(area));
  /** Shoot level at the middle of the map, or down at the ground. */
  const shoot = (down = 0) => {
    const from = new THREE.Vector3(0.03, 5.45, 12);
    const dir = new THREE.Vector3(0, -down, -1).normalize();
    const hit = raycastWorld(map, from, dir, 100)!;
    holes.shot(from, from.clone().addScaledVector(dir, hit.t), hit.kind, []);
    return hit;
  };
  return { holes, scenery, scene, shoot };
}

const placesOf = (scene: THREE.Object3D) => {
  const out: THREE.Vector3[] = [];
  scene.traverse((o) => {
    if (!(o instanceof THREE.InstancedMesh) || !o.geometry.getAttribute("cell")) return;
    const m = new THREE.Matrix4();
    for (let i = 0; i < o.count; i++) {
      o.getMatrixAt(i, m);
      if (m.determinant() !== 0) out.push(new THREE.Vector3().setFromMatrixPosition(m));
    }
  });
  return out;
};

describe("bullet holes", () => {
  it.each(["wall", "brickwall", "crate", "fence", "sandbags", "rock", "barrel", "pine", "oak", "supply"] as ItemKind[])("show in %s", (kind) => {
    const { holes, scene, shoot } = range(kind);
    expect(shoot().kind).not.toBe("ground");
    expect(holes.count).toBe(1);
    expect(placesOf(scene)).toHaveLength(1);
  });

  it("show in the ground, and stay through more than a sheet has room for at first", () => {
    const { holes, scene, shoot } = range();
    for (let i = 0; i < 100; i++) expect(shoot(0.1).kind).toBe("ground");
    expect(holes.count).toBe(100);
    const places = placesOf(scene);
    expect(places).toHaveLength(100);
    for (const p of places) expect(p.y).toBeCloseTo(5, 1);
  });

  it("go with the wall they are in, and stay when a round restores the map", () => {
    const { holes, scenery, scene, shoot } = range("brickwall");
    const { box } = shoot();
    shoot(0.1);
    scenery.load([], []);
    expect(holes.count).toBe(2);
    scenery.blast(new THREE.Vector3(0, 5.5, 0), 6, 5000);
    expect(box).toBeDefined();
    expect(holes.count).toBeLessThan(2);
    expect(placesOf(scene)).toHaveLength(holes.count);
  });

  it("move with the vehicle they are in", () => {
    const { holes, scene } = range();
    const car = new VehicleView("jeep", buildMap(sketch({
      name: "Range", biome: "desert", hour: 12, size: 120, relief: 20, water: null, height: () => 5,
      zones: [], spawns: [{ x: 0, z: 50, yaw: 0 }, { x: 0, z: -50, yaw: 0 }], vehicles: [],
    })));
    scene.add(car.group);
    car.group.position.set(0, 6, 0);
    holes.shot(new THREE.Vector3(10, 6, 0), new THREE.Vector3(0.9, 6, 0), "metal", [car]);
    const [before] = placesOf(car.group);
    expect(before).toBeDefined();
    expect(holes.count).toBe(0);
    holes.forgetCars();
    expect(placesOf(car.group)).toEqual([]);
  });
});
