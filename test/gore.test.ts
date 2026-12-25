import * as THREE from "three";
import { beforeAll, describe, expect, it } from "vitest";
import { Blood, facing } from "../client/blood";
import { LIMB_REACH, tearGeometry, WAIST_REACH } from "../client/tear";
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
  /** A closed tube along Y that bends smoothly between two bones. */
  const tube = () => {
    const g = new THREE.CylinderGeometry(0.1, 0.1, 1, 8, 6);
    const { count } = g.attributes.position;
    const share = (i: number) => Math.min(1, Math.max(0, g.attributes.position.getY(i) + 0.5));
    g.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(Array.from({ length: count }, () => [0, 1, 0, 0]).flat(), 4));
    g.setAttribute("skinWeight", new THREE.Float32BufferAttribute(Array.from({ length: count }, (_, i) => [share(i), 1 - share(i), 0, 0]).flat(), 4));
    return g;
  };
  const tear = (gone: number[]) => tearGeometry(tube(), [0, 1], new Map([[1, 0]]), new Set(gone));

  it("share no triangle or bone between pieces, and drop what is gone", () => {
    const { geometry } = tear([]);
    const { skinIndex, skinWeight } = geometry.attributes;
    const bonesOf = (v: number) => [0, 1, 2, 3].filter((k) => skinWeight.getComponent(v, k) > 0).map((k) => skinIndex.getComponent(v, k));
    const index = geometry.index!;
    for (let i = 0; i < index.count; i += 3) {
      expect(new Set([0, 1, 2].flatMap((k) => bonesOf(index.getX(i + k)))).size).toBe(1);
    }
    const half = tear([1]);
    expect(half.geometry.index!.count).toBeLessThan(index.count);
    expect([...(half.geometry.attributes.skinWeight.array as Float32Array)].some((w, i) => w > 0 && half.geometry.attributes.skinIndex.array[i] === 1)).toBe(false);
    expect(half.cuts.map((c) => c.piece)).toEqual([0]);
  });

  it("are closed where they were cut, with the wound in the middle of the cut", () => {
    for (const gone of [[], [1]]) {
      const { geometry, cuts } = tear(gone);
      const { position, skinIndex } = geometry.attributes;
      const index = geometry.index!;
      const seen = new Map<string, number>();
      const name = (v: number) => [skinIndex.getX(v), ...[position.getX(v), position.getY(v), position.getZ(v)].map((n) => Math.round(n * 1e4))].join();
      const pieceName = (v: number, piece: number) => name(v).replace(/^\d+/, String(piece));
      for (let i = 0; i < index.count; i += 3) {
        const corners = [0, 1, 2].map((k) => index.getX(i + k));
        const { skinWeight } = geometry.attributes;
        const piece = [0, 1, 2, 3].map((k) => (skinWeight.getComponent(corners[0], k) > 0 ? skinIndex.getComponent(corners[0], k) : -1)).find((n) => n >= 0)!;
        corners.forEach((v, k) => {
          const [a, b] = [pieceName(v, piece), pieceName(corners[(k + 1) % 3], piece)];
          // Each edge is used once in each direction when nothing is open or inside out.
          seen.set(`${a}>${b}`, (seen.get(`${a}>${b}`) ?? 0) + 1);
        });
      }
      for (const [edge, n] of seen) expect(seen.get(edge.split(">").reverse().join(">"))).toBe(n);
      expect(cuts).toHaveLength(2 - gone.length);
      for (const { centre, radius } of cuts) {
        expect(Math.hypot(centre.x, centre.z)).toBeLessThan(0.02);
        expect(radius).toBeGreaterThan(0.08);
        expect(radius).toBeLessThan(0.15);
      }
    }
  });
});

it("wide wounds are only closed where they are allowed to be", () => {
  const wide = new THREE.CylinderGeometry(0.3, 0.3, 1, 8, 6);
  const { count } = wide.attributes.position;
  const share = (i: number) => Math.min(1, Math.max(0, wide.attributes.position.getY(i) + 0.5));
  wide.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(Array.from({ length: count }, () => [0, 1, 0, 0]).flat(), 4));
  wide.setAttribute("skinWeight", new THREE.Float32BufferAttribute(Array.from({ length: count }, (_, i) => [share(i), 1 - share(i), 0, 0]).flat(), 4));
  const cuts = (reach: number) => tearGeometry(wide, [0, 1], new Map([[1, 0]]), new Set(), () => reach).cuts;
  expect(cuts(LIMB_REACH)).toHaveLength(0);
  expect(cuts(WAIST_REACH)).toHaveLength(2);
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
