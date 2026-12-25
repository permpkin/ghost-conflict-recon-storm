import { describe, expect, it } from "vitest";
import { type Drawn, importLevel } from "../client/level-editor/import";
import { EditMesh } from "../client/level-editor/mesh";
import { addPiece, emptySource, type Measures, type PieceName, PIECES } from "../client/level-editor/pieces";
import { connect, connected, duplicate, extrude, flatNeighbours, flip, join, pointsOf, ringOf, splitSide, subdivide, weld } from "../client/level-editor/shape";
import { toHeightmap } from "../client/level-editor/to-heightmap";
import { coverSpot } from "../shared/cover";
import { type LevelInfo, levelMap, packLevel, parseLevel, Part } from "../shared/level";
import { buildLevel } from "../shared/level-build";
import { BY_SLOPE, type Face, type LevelSource, normalOf, packMade, parseMade, triangulate } from "../shared/level-source";
import { hasLineOfSight, raycastWorld } from "../shared/map";
import { buildMap, mapProblems } from "../shared/map-build";
import { parseMapFile } from "../shared/map-file";
import { navFor } from "../shared/nav";
import { World } from "../shared/world";
import { tunnelPieces } from "./tunnel";

const face = (corners: number[], more: Partial<Face> = {}): Face => ({ corners, look: 0, part: BY_SLOPE, surface: 0, tile: 1, uv: null, over: null, glow: null, ...more });
/** Two squares side by side on the ground. */
const pair = () => new EditMesh({
  points: [0, 0, 1, 1, 0, 1, 1, 0, 0, 0, 0, 0, 2, 0, 1, 2, 0, 0],
  faces: [face([0, 1, 2, 3], { uv: [0, 0, 1, 0, 1, 1, 0, 1] }), face([1, 4, 5, 2])],
}, null);
const area = (mesh: EditMesh, i: number) => {
  const { corners } = mesh.face(i);
  const cut = triangulate(mesh.points, corners);
  let sum = 0;
  for (let k = 0; k < cut.length; k += 3) {
    const [a, b, c] = [0, 1, 2].map((j) => mesh.at(corners[cut[k + j]]));
    sum += Math.abs((b[0] - a[0]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[0] - a[0])) / 2;
  }
  return sum;
};
const info: LevelInfo = {
  name: "Made", hour: 12, sight: 1, size: 0, fog: { color: 0x99aabb, near: 20, far: 200 }, spawns: [{ x: 0, y: 0, z: 30, yaw: 0 }, { x: 0, y: 0, z: -30, yaw: Math.PI }],
  guards: [], routes: [], entries: [], foliage: [], boxes: [], covers: [], points: 0, triangles: 0, walk: { n: 0, cell: 0.5, places: 0 },
};
const scene = (...pieces: [PieceName, [number, number, number], Partial<Measures>?][]) => {
  const mesh = new EditMesh(emptySource(), null);
  const looks: string[] = [];
  const look = (name: string) => (looks.includes(name) ? looks.indexOf(name) : looks.push(name) - 1);
  const made = pieces.map(([kind, at, more]) => mesh.change(() => addPiece(mesh, kind, { ...{ width: 1, depth: 1, height: 1, count: 1 }, ...PIECES[kind].usual, ...more }, at, look)));
  return { mesh, made, source: (): LevelSource => ({ ...emptySource(), looks, ...mesh.toSource() }) };
};

describe("editing polygons", () => {
  it("bends every face at a point that moves, and undoes it", () => {
    const mesh = pair();
    mesh.change(() => mesh.movePoint(1, 1, 2, 1));
    expect([0, 1].map((i) => normalOf(mesh.points, mesh.face(i).corners).y < 0.99)).toEqual([true, true]);
    mesh.undo();
    expect(mesh.at(1)).toEqual([1, 0, 1]);
    mesh.redo();
    expect(mesh.at(1)).toEqual([1, 2, 1]);
  });

  it("splits a side in every face there, and cuts a face from point to point", () => {
    const mesh = pair();
    const [middle, far] = mesh.change(() => [splitSide(mesh, 1, 2, 0.25), splitSide(mesh, 0, 3)]);
    expect(mesh.at(middle)).toEqual([1, 0, 0.75]);
    expect([0, 1].map((i) => mesh.face(i).corners.length)).toEqual([6, 5]);
    // The picture keeps its place: 0.25 of the way from one corner to the next.
    const at = mesh.face(0).corners.indexOf(middle);
    expect(mesh.face(0).uv!.slice(at * 2, at * 2 + 2)).toEqual([1, 0.25]);
    expect(mesh.change(() => connect(mesh, new Set([middle, far])))).toBe(1);
    expect([...mesh.live()].reduce((sum, i) => sum + area(mesh, i), 0)).toBeCloseTo(2);
    expect([...mesh.live()].every((i) => normalOf(mesh.points, mesh.face(i).corners).y > 0.99)).toBe(true);
    // Together again, with the points in the middle left in.
    mesh.change(() => expect(join(mesh, [0, mesh.faces.length - 1])).toBe(true));
    expect(area(mesh, 0)).toBeCloseTo(1);
  });

  it("splits a face into pieces without leaving a gap to its neighbour", () => {
    const mesh = pair();
    const pieces = mesh.change(() => subdivide(mesh, [0]));
    expect(pieces).toHaveLength(4);
    expect(pieces.map((i) => area(mesh, i))).toEqual([0.25, 0.25, 0.25, 0.25]);
    expect(pieces.every((i) => mesh.face(i).corners.length === 4 && mesh.face(i).uv!.length === 8)).toBe(true);
    expect(mesh.face(1).corners).toHaveLength(5);
    mesh.undo();
    expect([...mesh.live()]).toEqual([0, 1]);
  });

  it("pulls faces out with sides that face outward", () => {
    const mesh = pair();
    const sides = mesh.change(() => extrude(mesh, [0, 1], 3));
    expect(sides).toHaveLength(6);
    const middle = [1, 1.5, 0.5];
    for (const i of sides) {
      const n = normalOf(mesh.points, mesh.face(i).corners);
      const [x, , z] = mesh.at(mesh.face(i).corners[0]);
      expect((x - middle[0]) * n.x + (z - middle[2]) * n.z).toBeGreaterThan(0);
    }
    expect(connected(mesh, [0]).size).toBe(8);
    expect([...flatNeighbours(mesh, [0])].sort()).toEqual([0, 1]);
  });

  it("copies, flips, welds and fills", () => {
    const mesh = pair();
    const [copy] = mesh.change(() => duplicate(mesh, [0]));
    mesh.change(() => flip(mesh, [copy]));
    expect(normalOf(mesh.points, mesh.face(copy).corners).y).toBeCloseTo(-1);
    mesh.change(() => weld(mesh, [4, 5]));
    expect(mesh.face(1).corners).toHaveLength(3);
    expect(mesh.at(4)).toEqual([2, 0, 0.5]);
    mesh.change(() => weld(mesh, [0, 1, 2]));
    expect(mesh.faces[0]).toBeNull();
    const ring = ringOf(pair(), [2, 0, 3, 1], { x: 0, y: 9, z: 0 });
    expect(normalOf(pair().points, ring).y).toBeCloseTo(1);
  });

  it("cuts bent-in shapes into triangles that cover them exactly", () => {
    const l = new EditMesh({ points: [0, 0, 0, 0, 0, 3, 1, 0, 3, 1, 0, 1, 3, 0, 1, 3, 0, 0], faces: [face([0, 1, 2, 3, 4, 5])] }, null);
    expect(area(l, 0)).toBeCloseTo(5);
  });

  it("leaves everything as it was when a change fails", () => {
    const mesh = pair();
    expect(() => mesh.change(() => {
      extrude(mesh, [0], 1);
      throw new Error("no");
    })).toThrow("no");
    expect([...mesh.live()]).toEqual([0, 1]);
    expect(mesh.face(0).corners).toEqual([0, 1, 2, 3]);
    expect(mesh.canUndo).toBe(false);
  });
});

describe("ready-made pieces", () => {
  it.each(Object.keys(PIECES) as PieceName[])("%s is closed or flat, and faces outward", (kind) => {
    const { mesh, made: [faces] } = scene([kind, [0, 0, 0]]);
    // Everything stands on the ground, and what faces up lies above what faces down.
    expect(Math.min(...[...pointsOf(mesh, faces)].map((p) => mesh.at(p)[1]))).toBeGreaterThanOrEqual(0);
    const volume = faces.reduce((sum, i) => {
      const { corners } = mesh.face(i);
      const cut = triangulate(mesh.points, corners).map((k) => mesh.at(corners[k]));
      for (let k = 0; k < cut.length; k += 3) {
        const [a, b, c] = cut.slice(k, k + 3);
        sum += (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
      }
      return sum;
    }, 0);
    expect(volume).toBeGreaterThanOrEqual(0);
    if (kind !== "ground") expect(volume).toBeGreaterThan(0.1);
  });
});

describe("building a level", () => {
  // A yard with a room, stairs up to a slab, and a low wall.
  const yard = scene(
    ["ground", [0, 0, 0]], ["room", [10, 0, 0]], ["wall", [-10, 0, 10], { width: 6, height: 1.1 }],
    ["stairs", [-20, 0, 0]], ["floor", [-20, 2.8, -5.5]],
  );
  const built = buildLevel(yard.source(), { ...info }, null);
  const level = built.level!;
  const map = levelMap(level);

  it("can be walked, up the stairs and into the room, but not through its walls", () => {
    expect(built.problems).toEqual([]);
    const nav = navFor(map);
    expect(nav.findPath({ x: 0, y: 0, z: 30 }, { x: -20, y: 3, z: -6 })!.at(-1)!.y).toBeCloseTo(3);
    const inside = nav.findPath({ x: 10, y: 0, z: -10 }, { x: 10, y: 0, z: 0 })!;
    expect(inside.some((p) => p.z > 2.5)).toBe(true);
    expect(nav.walkable({ x: 10, y: 0, z: -10 }, { x: 10, z: 0 })).toBe(false);
  });

  it("stops bullets and sight, and offers cover", () => {
    expect(raycastWorld(map, { x: -10, y: 0.5, z: 20 }, { x: 0, y: 0, z: -1 }, 50)).toMatchObject({ t: expect.closeTo(9.875), kind: "wall" });
    expect(hasLineOfSight(map, { x: 10, y: 1.5, z: -10 }, { x: 10, y: 1.5, z: 0 })).toBe(false);
    expect(hasLineOfSight(map, { x: 10, y: 1.5, z: 10 }, { x: 10, y: 1.5, z: 0 })).toBe(true);
    expect(coverSpot(map, { x: -10, y: 0, z: 10.7 }, { x: -10, z: 5 }, 2)!.top).toBeCloseTo(1.1);
  });

  it("spreads enemies out and can be played", () => {
    expect(level.info.guards.length).toBeGreaterThan(3);
    const world = new World("coop", () => 0.5, map);
    world.addPlayer(1, "Test");
    for (let i = 0; i < 60; i++) world.step();
    expect(world.soldiers.filter((s) => s.team === 1)).toHaveLength(level.info.guards.length);
  });

  it("says what is wrong", () => {
    const { mesh, source } = scene(["ground", [0, 0, 0]]);
    expect(buildLevel(emptySource(), info, null).problems[0]).toContain("nothing to stand on");
    expect(buildLevel(source(), { ...info, spawns: [{ ...info.spawns[0], x: 90 }, info.spawns[1]] }, null).problems[0]).toContain("no floor");
    // A trench all the way across.
    mesh.change(() => [...mesh.live()].filter((i) => Math.abs(mesh.at(mesh.face(i).corners[0])[2]) < 5).forEach((i) => mesh.setFace(i, null)));
    expect(buildLevel(source(), info, null).problems[0]).toContain("Team 2");
  });

  it("survives being saved, and refuses anything broken", () => {
    const bytes = packMade({ stamp: 7, level: packLevel(level), source: yard.source() });
    const again = parseMade(bytes.buffer);
    expect(again.stamp).toBe(7);
    expect(again.source.faces).toEqual(yard.source().faces.map((f) => ({ ...f, tile: Math.fround(f.tile) })));
    expect(parseLevel("x", again.level).info).toEqual(JSON.parse(JSON.stringify(level.info)));
    expect(() => parseMade(bytes.slice(0, -400).buffer)).toThrow();
    expect(() => parseMade(new Uint8Array(500).buffer)).toThrow("isn't a level");
  });
});

describe("editing a converted level", () => {
  const guards = [{ x: 2, y: 0, z: -25, yaw: 0 }, { x: -5, y: 4, z: 0, yaw: 0 }];
  const original = tunnelPieces().level({ guards });
  const { points, corners } = original.mesh;
  // Everything is drawn but the outer walls, as in a level that has some that only stop people.
  const drawn: Drawn = { look: "stone", position: points, uv: new Float32Array(points.length), over: null, glow: null, index: corners.slice(0, -30) };
  const source = importLevel(original, [drawn]);

  it("joins what is drawn with what stops people, two triangles to a face", () => {
    expect(source.faces).toHaveLength(original.parts.length / 2);
    expect(source.faces.filter((f) => f.look < 0)).toHaveLength(5);
    expect(source.faces.every((f) => f.corners.length === 4)).toBe(true);
    expect(source.points.length).toBeLessThan(points.length);
    const same = buildLevel(source, original.info, original).level!;
    expect(same.floors.size).toBe(original.floors.size);
    expect(same.info.guards).toEqual(guards);
    expect(same.walk.heights.length).toBe(original.walk.heights.length);
  });

  it("moves people along with the floor, and closes ways that were built over", () => {
    const mesh = new EditMesh(source, null);
    const top = [...mesh.live()].filter((i) => mesh.face(i).part & Part.Floor && mesh.face(i).corners.some((c) => mesh.at(c)[1] === 4));
    mesh.change(() => {
      for (const p of pointsOf(mesh, top)) if (mesh.at(p)[1] === 4) mesh.movePoint(p, mesh.at(p)[0], 4.5, mesh.at(p)[2]);
    });
    const raised = buildLevel({ ...source, ...mesh.toSource() }, original.info, original);
    expect(raised.level!.info.guards.map((g) => g.y)).toEqual([0, 4.5]);
    // The way over the hill is still there.
    mesh.change(() => addPiece(mesh, "wall", { width: 40, depth: 0.3, height: 9, count: 1 }, [0, 0, 5], () => 0));
    const closed = buildLevel({ ...source, ...mesh.toSource() }, original.info, original);
    expect(closed.problems[0]).toContain("Team 2");
  });

  it("makes a heightmap of the ground, with or without what is on top", () => {
    const [under, over] = (["lowest", "highest"] as const).map((pick) => toHeightmap(original, pick));
    for (const file of [under, over]) expect(parseMapFile(file)).toHaveProperty("file");
    const height = (file: typeof under, x: number, z: number) => {
      const map = buildMap(file);
      return map.heights[Math.round((z + map.size / 2) / 2) * map.samples + Math.round((x + map.size / 2) / 2)];
    };
    expect(height(under, 0, 0)).toBeCloseTo(0, 1);
    expect(height(over, 0, 0)).toBeCloseTo(4, 1);
    expect(height(under, -10, 0)).toBeCloseTo(4, 1);
    expect(over.guards).toHaveLength(2);
    expect(mapProblems(over).filter((p) => p.includes("edge"))).toEqual([]);
  });
});
