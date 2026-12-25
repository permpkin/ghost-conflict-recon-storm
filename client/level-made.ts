import * as THREE from "three";
import { parseLevel } from "../shared/level";
import { type Face, normalOf, parseMade, triangulate } from "../shared/level-source";
import { daylight } from "../shared/map-build";
import { baked, type LevelFiles, type LevelModel, type Lit, litBy, loadLevelModel } from "./level-view";
import { fetchMade } from "./made-levels";
import { brickTexture, concreteTexture, groundTexture, metalTexture, plankTexture, rippleTexture, rockTexture, timberTexture, wallTexture } from "./textures";
import { ZONE } from "../shared/level";

/** Draws levels from the 3D level editor, in the game and in the editor itself. */

const OWN: Record<string, () => THREE.Texture> = {
  grass: () => groundTexture("forest"),
  sand: () => groundTexture("desert"),
  mud: () => groundTexture("swamp"),
  street: () => groundTexture("city"),
  rock: () => rockTexture("forest"),
  concrete: concreteTexture,
  plaster: wallTexture,
  brick: brickTexture,
  planks: plankTexture,
  logs: timberTexture,
  metal: () => metalTexture("metal"),
  roof: () => metalTexture("roof"),
  water: () => rippleTexture(1),
};

/** Faces whose sides meet at less than this are lit as if they were round. The cosine of about 40 degrees. */
const ROUND = 0.76;

interface Paint {
  material: THREE.Material;
  /** What each corner needs. Our own looks have none, because lamps light them. */
  lit: Lit | null;
  /** The pictures in converted files lie upside down. */
  down: boolean;
}

/** The materials that faces are drawn with. Made when first needed. */
export class Looks {
  private readonly converted = new Map<string, THREE.MeshStandardMaterial>();
  private readonly paints = new Map<string, Paint>();
  /** Light for faces of a converted level that have none painted. */
  private readonly glow: number;

  constructor(private readonly names: readonly string[], private readonly model: LevelModel | null, hour: number) {
    for (const { from } of model?.pieces ?? []) this.converted.set(from.name, from);
    this.glow = 0.5 * (0.35 + 0.65 * daylight(hour));
  }

  /** Names of the converted level's own. */
  get fromLevel(): string[] {
    return [...this.converted.keys()];
  }

  pictureOf(name: string): THREE.Texture | null {
    return this.converted.get(name)?.map ?? (this.paintOf(name, false).material as THREE.MeshLambertMaterial).map;
  }

  /** How to draw a face, or null when it can't be seen. */
  of(face: Face): { key: string; paint: Paint } | null {
    if (face.look < 0) return null;
    const name = this.names[face.look];
    const from = this.converted.get(name);
    // Without a place on the picture of the light, or the grain, it is lit from the corners.
    const bare = from !== undefined && !face.over && ["light", "detail"].includes(litBy(from));
    return { key: `${face.look}${bare ? "+" : ""}`, paint: this.paintOf(name, bare) };
  }

  private paintOf(name: string, bare: boolean): Paint {
    const key = `${name}${bare ? "+" : ""}`;
    let paint = this.paints.get(key);
    if (!paint) {
      const from = this.converted.get(name);
      if (from && this.model) paint = { material: bare ? baked(from, "corners") : this.model.paint(from), lit: bare ? "corners" : litBy(from), down: true };
      else paint = { material: own(name), lit: null, down: false };
      this.paints.set(key, paint);
    }
    return paint;
  }

  glowOf(up: number): number {
    return this.glow * (0.8 + 0.2 * up);
  }

  dispose(): void {
    for (const { material } of this.paints.values()) {
      (material as THREE.MeshLambertMaterial).map?.dispose();
      material.dispose();
    }
  }
}

function own(name: string): THREE.Material {
  const make = OWN[name.replace(/^own:/, "")] ?? OWN.concrete;
  if (name !== "own:water") return new THREE.MeshLambertMaterial({ map: make() });
  return new THREE.MeshLambertMaterial({ map: make(), color: 0x6d8a86, transparent: true, opacity: 0.75, depthWrite: false, side: THREE.DoubleSide });
}

/** Says how to draw each face. */
export type Painter = Pick<Looks, "of" | "glowOf">;

/** Polygons to draw. */
export interface Polygons {
  points: ArrayLike<number>;
  faces: readonly (Face | null)[];
  facesAt(point: number): Iterable<number>;
}

/** Draw some faces, one mesh for each material. `userData.faces` has the face of every triangle. */
export function drawFaces(all: Polygons, chosen: Iterable<number>, looks: Painter): THREE.Mesh[] {
  const { points, faces } = all;
  const lists = new Map<string, { paint: Paint; position: number[]; normal: number[]; uv: number[]; over: number[]; color: number[]; faces: number[] }>();
  const normals = new Map<number, ReturnType<typeof normalOf>>();
  const normalAt = (i: number) => {
    let n = normals.get(i);
    if (!n) normals.set(i, (n = normalOf(points, faces[i]!.corners)));
    return n;
  };
  for (const i of chosen) {
    const face = faces[i];
    const look = face && looks.of(face);
    if (!face || !look) continue;
    const { paint: { lit, down } } = look;
    const list = lists.get(look.key) ?? { paint: look.paint, position: [], normal: [], uv: [], over: [], color: [], faces: [] };
    lists.set(look.key, list);
    const n = normalAt(i);
    const uv = face.uv ?? laid(points, face, n, down);
    const smooth = lit === null ? face.corners.map((c) => {
      const sum = { x: 0, y: 0, z: 0 };
      for (const o of all.facesAt(c)) {
        const m = normalAt(o);
        if (m.x * n.x + m.y * n.y + m.z * n.z < ROUND) continue;
        sum.x += m.x;
        sum.y += m.y;
        sum.z += m.z;
      }
      const length = Math.hypot(sum.x, sum.y, sum.z) || 1;
      return [sum.x / length, sum.y / length, sum.z / length];
    }) : null;
    const cut = triangulate(points, face.corners);
    for (const [at, k] of cut.entries()) {
      const c = face.corners[k] * 3;
      list.position.push(points[c], points[c + 1], points[c + 2]);
      list.normal.push(...(smooth?.[k] ?? [n.x, n.y, n.z]));
      list.uv.push(uv[k * 2], uv[k * 2 + 1]);
      if (lit === "light" || lit === "detail") list.over.push(face.over![k * 2], face.over![k * 2 + 1]);
      if (lit === "corners") {
        const g = looks.glowOf(n.y);
        list.color.push(...(face.glow?.slice(k * 3, k * 3 + 3) ?? [g, g, g]));
      }
      if (at % 3 === 0) list.faces.push(i);
    }
  }
  return [...lists.values()].map((list) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(list.position, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(list.normal, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(list.uv, 2));
    if (list.over.length > 0) g.setAttribute("uv1", new THREE.Float32BufferAttribute(list.over, 2));
    if (list.color.length > 0) g.setAttribute("color", new THREE.Float32BufferAttribute(list.color, 3));
    const mesh = new THREE.Mesh(g, list.paint.material);
    mesh.userData.faces = list.faces;
    return mesh;
  });
}

/** The picture laid over a face by size: upright on walls, and running on from one face to the next. */
function laid(points: ArrayLike<number>, { corners, tile }: Face, n: { x: number; y: number; z: number }, down: boolean): number[] {
  const [x, y, z] = [Math.abs(n.x), Math.abs(n.y), Math.abs(n.z)];
  return corners.flatMap((c) => {
    const [px, py, pz] = [points[c * 3], points[c * 3 + 1], points[c * 3 + 2]];
    const [u, v] = y > 0.7 || (y >= x && y >= z) ? [px, -pz] : x > z ? [pz * -Math.sign(n.x), py] : [px * Math.sign(n.z), py];
    return [u / tile, (down ? -v : v) / tile];
  });
}

export async function loadMade(id: string): Promise<LevelFiles> {
  const { stamp, level: inside, source } = parseMade(await fetchMade(id));
  const level = Object.assign(parseLevel(id, inside), { stamp });
  const model = source.base === null ? null : await loadLevelModel(source.base);
  const around: number[][] = Array.from({ length: source.points.length / 3 }, () => []);
  source.faces.forEach((f, i) => f.corners.forEach((c) => around[c].push(i)));
  const perSide = Math.ceil(level.info.size / ZONE);
  const square = (v: number) => Math.min(perSide - 1, Math.max(0, Math.floor((v + level.info.size / 2) / ZONE)));
  const zones = Map.groupBy(source.faces.keys(), (i) => {
    const { corners } = source.faces[i];
    const middle = (axis: number) => corners.reduce((sum, c) => sum + source.points[c * 3 + axis], 0) / corners.length;
    return square(middle(2)) * perSide + square(middle(0));
  });
  const looks = new Looks(source.looks, model, level.info.hour);
  const all: Polygons = { points: source.points, faces: source.faces, facesAt: (p) => around[p] };
  const pieces = [...zones].flatMap(([zone, faces]) => drawFaces(all, faces, looks).map((mesh) => ({ zone, mesh })));
  for (const { geometry } of model?.pieces ?? []) geometry.dispose();
  return { level, pieces, trees: model?.trees ?? [], sky: model?.sky ?? [] };
}
