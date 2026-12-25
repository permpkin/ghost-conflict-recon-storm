import { Hard } from "../../shared/level";
import { BY_SLOPE, type Face, type LevelSource } from "../../shared/level-source";
import { surfaceId } from "../../shared/surface";
import type { EditMesh } from "./mesh";

/** Ready-made shapes to build a level from. */

type Corner = readonly [x: number, y: number, z: number];
export interface Measures {
  width: number;
  depth: number;
  height: number;
  /** Squares along each side of the ground, steps of stairs, or sides of a pillar. */
  count: number;
}
type Measure = keyof Measures;
type Draw = (add: (look: string, ...corners: Corner[]) => void, m: Measures) => void;

export interface PieceKind {
  label: string;
  /** What can be set, with its usual value, and what the count is called. */
  usual: Partial<Measures>;
  counts?: string;
  draw: Draw;
}

/** An upright block. Its bottom is left out when nobody will see it. */
function block(add: Parameters<Draw>[0], [x0, y0, z0]: Corner, [x1, y1, z1]: Corner, look: string, top = look, bottom: string | null = look): void {
  add(top, [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]);
  if (bottom) add(bottom, [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]);
  add(look, [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]);
  add(look, [x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]);
  add(look, [x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]);
  add(look, [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]);
}

const THICK = 0.25;
const DOOR = { width: 1.5, height: 2.2 };

export const PIECES = {
  ground: {
    label: "Ground", usual: { width: 80, depth: 80, count: 20 }, counts: "Squares a side",
    draw(add, { width: w, depth: d, count }) {
      const n = Math.max(1, Math.min(120, Math.round(count)));
      const at = (i: number, k: number): Corner => [(i / n - 0.5) * w, 0, (k / n - 0.5) * d];
      for (let k = 0; k < n; k++) for (let i = 0; i < n; i++) add("own:grass", at(i, k + 1), at(i + 1, k + 1), at(i + 1, k), at(i, k));
    },
  },
  floor: {
    label: "Slab", usual: { width: 6, depth: 6, height: 0.2 },
    draw: (add, { width: w, depth: d, height: h }) => block(add, [-w / 2, 0, -d / 2], [w / 2, h, d / 2], "own:concrete"),
  },
  wall: {
    label: "Wall", usual: { width: 6, depth: THICK, height: 3 },
    draw: (add, { width: w, depth: d, height: h }) => block(add, [-w / 2, 0, -d / 2], [w / 2, h, d / 2], "own:brick", "own:concrete", null),
  },
  box: {
    label: "Block", usual: { width: 2, depth: 2, height: 1.1 },
    draw: (add, { width: w, depth: d, height: h }) => block(add, [-w / 2, 0, -d / 2], [w / 2, h, d / 2], "own:planks", "own:planks", null),
  },
  room: {
    label: "Room with a door", usual: { width: 8, depth: 6, height: 3 },
    draw(add, { width, depth, height: h }) {
      const [w, d, door] = [width / 2, depth / 2, Math.min(DOOR.width, width - 1) / 2];
      const lintel = Math.min(DOOR.height, h - 0.2);
      const wall = (a: Corner, b: Corner, bottom: string | null = null) => block(add, a, b, "own:plaster", "own:plaster", bottom);
      add("own:planks", [-w, 0.02, d], [w, 0.02, d], [w, 0.02, -d], [-w, 0.02, -d]);
      wall([-w, 0, -d], [w, h, -d + THICK]);
      wall([-w, 0, -d + THICK], [-w + THICK, h, d - THICK]);
      wall([w - THICK, 0, -d + THICK], [w, h, d - THICK]);
      wall([-w, 0, d - THICK], [-door, h, d]);
      wall([door, 0, d - THICK], [w, h, d]);
      wall([-door, lintel, d - THICK], [door, h, d], "own:plaster");
      block(add, [-w, h, -d], [w, h + 0.2, d], "own:concrete");
    },
  },
  stairs: {
    label: "Stairs", usual: { width: 2, depth: 5, height: 3, count: 12 }, counts: "Steps",
    draw(add, { width, depth: d, height: h, count }) {
      const n = Math.max(1, Math.min(60, Math.round(count)));
      const [w, look] = [width / 2, "own:concrete"];
      const [z, y] = [(i: number) => d / 2 - (i / n) * d, (i: number) => (i / n) * h];
      for (let i = 0; i < n; i++) {
        add(look, [-w, y(i), z(i)], [w, y(i), z(i)], [w, y(i + 1), z(i)], [-w, y(i + 1), z(i)]);
        add(look, [-w, y(i + 1), z(i)], [w, y(i + 1), z(i)], [w, y(i + 1), z(i + 1)], [-w, y(i + 1), z(i + 1)]);
        add(look, [w, 0, z(i)], [w, 0, z(i + 1)], [w, y(i + 1), z(i + 1)], [w, y(i + 1), z(i)]);
        add(look, [-w, 0, z(i + 1)], [-w, 0, z(i)], [-w, y(i + 1), z(i)], [-w, y(i + 1), z(i + 1)]);
      }
      add(look, [w, 0, z(n)], [-w, 0, z(n)], [-w, h, z(n)], [w, h, z(n)]);
    },
  },
  ramp: {
    label: "Ramp", usual: { width: 3, depth: 6, height: 2 },
    draw(add, { width, depth, height: h }) {
      const [w, d, look] = [width / 2, depth / 2, "own:concrete"];
      add(look, [-w, 0, d], [w, 0, d], [w, h, -d], [-w, h, -d]);
      add(look, [w, 0, d], [w, 0, -d], [w, h, -d]);
      add(look, [-w, 0, -d], [-w, 0, d], [-w, h, -d]);
      add(look, [w, 0, -d], [-w, 0, -d], [-w, h, -d], [w, h, -d]);
    },
  },
  pillar: {
    label: "Pillar", usual: { width: 1, height: 3, count: 8 }, counts: "Sides",
    draw(add, { width, height: h, count }) {
      const n = Math.max(3, Math.min(48, Math.round(count)));
      const at = (i: number, y: number): Corner => [Math.cos((i / n) * Math.PI * 2) * (width / 2), y, -Math.sin((i / n) * Math.PI * 2) * (width / 2)];
      const ring = Array.from({ length: n }, (_, i) => i);
      add("own:concrete", ...ring.map((i) => at(i, h)));
      for (const i of ring) add("own:concrete", at(i, 0), at(i + 1, 0), at(i + 1, h), at(i, h));
    },
  },
} satisfies Record<string, PieceKind>;
export type PieceName = keyof typeof PIECES;
export const MEASURES: Record<Measure, readonly [least: number, most: number]> = { width: [0.05, 400], depth: [0.05, 400], height: [0.05, 100], count: [1, 120] };

/** The game's own looks, with the metres that each picture covers and how the surface sounds. */
export const OWN_LOOKS: Record<string, { label: string; tile: number; surface: number }> = {
  grass: { label: "Grass", tile: 5, surface: surfaceId("grass") },
  sand: { label: "Sand", tile: 5, surface: surfaceId("sand") },
  mud: { label: "Mud", tile: 5, surface: surfaceId("mud") },
  street: { label: "City ground", tile: 5, surface: surfaceId("tarmac") },
  rock: { label: "Rock", tile: 3, surface: surfaceId("rock") },
  concrete: { label: "Concrete", tile: 3, surface: surfaceId("tarmac") },
  plaster: { label: "Plaster", tile: 2.5, surface: 0 },
  brick: { label: "Brick", tile: 1.6, surface: 0 },
  planks: { label: "Planks", tile: 1.6, surface: Hard.Wood },
  logs: { label: "Logs", tile: 2, surface: Hard.Wood },
  metal: { label: "Metal", tile: 2, surface: Hard.Metal },
  roof: { label: "Roof metal", tile: 2, surface: Hard.Metal },
  water: { label: "Water", tile: 6, surface: 0 },
};
/** How a face with one of the game's looks starts out. */
export const ownLook = (name: string) => OWN_LOOKS[name.slice(4)];

/** Add a piece with its middle on a spot. Returns its faces. `lookNumber` finds or adds a look by name. */
export function addPiece(mesh: EditMesh<unknown>, kind: PieceName, measures: Measures, [ox, oy, oz]: Corner, lookNumber: (name: string) => number): number[] {
  const known = new Map<string, number>();
  const point = ([x, y, z]: Corner) => {
    const key = [x, y, z].map((v) => Math.round(v * 1e4)).join();
    if (!known.has(key)) known.set(key, mesh.addPoint(x + ox, y + oy, z + oz));
    return known.get(key)!;
  };
  const out: number[] = [];
  PIECES[kind].draw((look, ...corners) => {
    const { tile, surface } = ownLook(look);
    const face: Face = { corners: corners.map(point), look: lookNumber(look), part: BY_SLOPE, surface, tile, uv: null, over: null, glow: null };
    out.push(mesh.addFace(face));
  }, measures);
  return out;
}

export const emptySource = (): LevelSource => ({ base: null, looks: [], points: [], faces: [], scatter: true });
