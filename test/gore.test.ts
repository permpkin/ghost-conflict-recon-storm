import * as THREE from "three";
import { beforeAll, describe, expect, it } from "vitest";
import { Blood, facing } from "../client/blood";
import { tearGeometry } from "../client/tear";
import { isBurst, tollOfBlast, tollOfShot } from "../client/wounds";
import { levelMap } from "../shared/level";
import { raycastWorld, terrainHeight } from "../shared/map";
import { seededRandom } from "../shared/math";
import { createDesertMap } from "../shared/maps";
import { Scenery } from "../shared/scenery";
import { tunnelPieces } from "./tunnel";

beforeAll(() => {
  const paint = new Proxy({}, { get: () => () => undefined, set: () => true });
  Object.assign(globalThis, { document: { createElement: () => ({ getContext: () => paint, width: 1, height: 1 }) } });
});

describe("tolls", () => {
  const share = (run: (random: () => number) => boolean) => {
    const random = seededRandom(4);
    return Array.from({ length: 400 }, () => run(random)).filter(Boolean).length / 400;
  };

  it("tear off the limb that was hit, more often the harder the hit", () => {
    const lost = (force: number) => share((r) => tollOfShot("shinL", force, r).off[0] === "shinL");
    expect(lost(2.8)).toBe(1);
    expect(lost(1)).toBeGreaterThan(lost(0.7));
    expect(lost(0.7)).toBeGreaterThan(0.05);
    expect(tollOfShot("chest", 2.8, () => 0)).toEqual({ off: [], gone: [] });
    expect(tollOfShot("footR", 2.8, () => 0).off).toEqual(["shinR"]);
  });

  it("blow people apart up close, and leave them whole at the edge", () => {
    expect(isBurst(tollOfBlast(5.5, seededRandom(1)))).toBe(true);
    const some = tollOfBlast(3.5, seededRandom(1));
    expect(isBurst(some)).toBe(false);
    expect(new Set(some.off).size).toBe(some.off.length);
    expect(some.off.length).toBeGreaterThan(0);
    expect(tollOfBlast(1.5, () => 0).off).toEqual([]);
  });
});

describe("torn models", () => {
  it("share no triangle or bone between pieces, and drop what is gone", () => {
    // A strip along Y that bends smoothly between two bones.
    const strip = new THREE.PlaneGeometry(1, 4, 1, 4);
    const { count } = strip.attributes.position;
    const y = (i: number) => strip.attributes.position.getY(i);
    strip.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(Array.from({ length: count }, () => [0, 1, 0, 0]).flat(), 4));
    strip.setAttribute("skinWeight", new THREE.Float32BufferAttribute(Array.from({ length: count }, (_, i) => [(y(i) + 2) / 4, (2 - y(i)) / 4, 0, 0]).flat(), 4));
    const torn = tearGeometry(strip, [0, 1]);
    expect(torn.index!.count).toBe(strip.index!.count);
    const { skinIndex, skinWeight } = torn.attributes;
    const bonesOf = (v: number) => [0, 1, 2, 3].filter((k) => skinWeight.getComponent(v, k) > 0).map((k) => skinIndex.getComponent(v, k));
    for (let i = 0; i < torn.index!.count; i += 3) {
      expect(new Set([0, 1, 2].flatMap((k) => bonesOf(torn.index!.getX(i + k)))).size).toBe(1);
    }
    const half = tearGeometry(strip, [0, null]);
    expect(half.index!.count).toBeGreaterThan(0);
    expect(half.index!.count).toBeLessThan(strip.index!.count);
  });
});

describe("blood", () => {
  const map = createDesertMap();
  const scenery = new Scenery(map);

  it("stains the wall behind and the ground, until that is gone", () => {
    const wall = map.boxes.find((b) => b.kind === "wall" && b.hx > 1 && b.hy > 1)!;
    const at = new THREE.Vector3(wall.x, wall.y, wall.z + wall.hz + 0.8);
    const dir = { x: 0, y: 0, z: -1 };
    const hit = raycastWorld(map, at, dir, 3)!;
    expect(facing(map, hit, { x: at.x, y: at.y, z: at.z - hit.t }).z).toBe(1);

    const blood = new Blood(new THREE.Scene(), map);
    blood.spray(at, new THREE.Vector3(0, 1, -9), 0.3, 20, 6, 0.3);
    for (let i = 0; i < 60; i++) blood.update(1 / 60);
    expect(blood.stainCount).toBeGreaterThan(0);

    scenery.listen((area) => blood.mapChanged(area));
    scenery.blast(hit.box!, 6, 1e6);
    expect(blood.stainCount).toBe(0);
  });

  it("stains the floor somebody is on, in levels with floors above each other", () => {
    const tunnel = levelMap(tunnelPieces().level());
    const scene = new THREE.Scene();
    const blood = new Blood(scene, tunnel);
    blood.spray(new THREE.Vector3(0, 1.2, 0), new THREE.Vector3(0, 0, 1), 0.3, 12, 6, 0.3);
    for (let i = 0; i < 90; i++) blood.update(1 / 60);
    expect(blood.stainCount).toBeGreaterThan(0);
    const at = new THREE.Matrix4();
    for (const mesh of scene.children.slice(1) as THREE.InstancedMesh[]) {
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, at);
        expect(at.elements[13]).toBeLessThan(0.1);
      }
    }
  });

  it("falls to the ground everywhere, and never outgrows its budget", () => {
    const blood = new Blood(new THREE.Scene(), map);
    const at = new THREE.Vector3(0, terrainHeight(map, 0, 64) + 1.2, 64);
    for (let n = 0; n < 60; n++) {
      blood.spray(at, new THREE.Vector3(2, 1, 0), 2, 40, 10);
      blood.update(1 / 60);
    }
    for (let i = 0; i < 150; i++) blood.update(1 / 60);
    expect(blood.stainCount).toBeGreaterThan(20);
    expect(blood.stainCount).toBeLessThanOrEqual(360);
    blood.clear();
    expect(blood.stainCount).toBe(0);
  });
});
