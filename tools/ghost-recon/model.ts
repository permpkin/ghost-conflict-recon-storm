import { Reader } from "./reader.ts";

/** Triangles that share a texture. Every corner has its own normal and place on the texture. */
export interface Part {
  texture: string | null;
  /** For each corner, which of the shape's points it is. */
  points: number[];
  /** For each corner, which entry of `normals` and `uvs` it uses. */
  corners: number[];
  normals: number[][];
  uvs: number[][];
  /** The picture laid over the first one, such as the grain of the ground or the light that falls on a wall. */
  over: { texture: string; is: "detail" | "light"; uvs: number[][] } | null;
  /** Light on each entry, for parts without a picture of it. */
  colors: number[][];
  /** Whether it shines by itself, and how much can be seen through it, from 0 to 1. */
  glows: boolean;
  opacity: number;
}

export interface Shape {
  name: string;
  points: number[][];
  parts: Part[];
  /** Named places, such as the end of a barrel: X, Y and Z axes, then the position. */
  joints: Map<string, number[]>;
}

export interface Bone {
  name: string;
  parent: string | null;
  move: number[];
  turn: number[];
}

export interface Character extends Shape {
  bones: Bone[];
  /** For each point, the bones that carry it and how much. */
  weights: [bone: string, share: number][][];
}

/** The newest version of the format, which nearly every file uses. */
export const SHAPE_VERSION = 8;
export const Section = { Shape: 3, Room: 4, Shapes: 7, Materials: 8, Objects: 10, Use: 46, Object: 47, Pivot: 50 };

/** What the materials and textures of a file look like. */
export interface Looks {
  opacities: number[];
  textures: { name: string; glows: boolean }[];
}

export function readLooks(file: Reader): Looks {
  const { id, end } = file.section();
  if (id !== Section.Materials) throw new Error("Expected the materials first");
  const opacities: number[] = [];
  for (let n = file.count(60); n > 0; n--) {
    file.section();
    opacities.push(file.float());
    // A mode, thirteen numbers for the colours, which are all the same, and whether both sides show.
    file.skip(57);
  }
  const textures: Looks["textures"] = [];
  for (let n = file.count(30); n > 0; n--) {
    const { version } = file.section();
    if (version >= 2) file.skip(1);
    const name = file.text().toLowerCase();
    file.skip(8);
    textures.push({ name, glows: file.float() >= 0.99 });
  }
  file.at = end;
  return { opacities, textures };
}

export function readShape(file: Reader, name: string, { opacities, textures }: Looks): Shape {
  file.skip(2);
  const list = (count: number, size: number) => Array.from({ length: count }, () => file.floats(size));
  const looks = (count: number, size: number) => Array.from({ length: count }, () => file.looseFloats(size));
  const points = list(file.count(12), 3);
  const parts = Array.from({ length: file.count(39) }, (): Part => {
    file.skip(3);
    const opacity = opacities[file.int()] ?? 1;
    const layers = Array.from({ length: file.count(4) }, () => textures[file.int()]);
    file.skip(4);
    const light = textures[file.int()];
    file.skip(16);
    const faces = file.count(28);
    // A plane for each face, which its corners give away as well.
    file.skip(faces * 16);
    const corner = file.shorts(faces * 3);
    const entry = file.shorts(faces * 3);
    const entries = file.count(12);
    const maps = file.int();
    const normals = looks(entries, 3);
    // The picture of the light comes before the textures.
    const laid = Array.from({ length: Math.min(maps, 3) }, () => looks(entries, 2));
    file.skip(Math.max(0, maps - 3) * entries * 8);
    const lightUvs = light ? laid.shift() : undefined;
    const uvs = laid[0] ?? lightUvs ?? normals.map(() => [0, 0]);
    const colors = looks(entries, 4);
    const over = light && lightUvs ? { texture: light.name, is: "light" as const, uvs: lightUvs }
      : layers[1] && laid[1] ? { texture: layers[1].name, is: "detail" as const, uvs: laid[1] } : null;
    if (corner.some((i) => i >= points.length) || entry.some((i) => i >= entries)) throw new Error("A face has no corner");
    return {
      texture: layers[0]?.name ?? null, points: corner, corners: entry, normals, uvs, colors, opacity,
      over,
      glows: layers[0]?.glows ?? false,
    };
  });
  return { name, points, parts, joints: readJoints(file) };
}

function readJoints(file: Reader): Shape["joints"] {
  const joints: Shape["joints"] = new Map();
  for (let n = file.count(52); n > 0; n--) joints.set(file.text(), file.floats(12));
  return joints;
}

/** Where each shape of a vehicle belongs, in the model's own space. Wheels, tracks and turrets are kept around their own middle. */
function readPlaces(file: Reader): Map<string, number[]> {
  const places = new Map<string, number[]>();
  const readNode = (on: number[], depth: number): void => {
    if (depth > 16) throw new Error("Too many parts inside each other");
    const { id, name, end } = file.section();
    if (id === Section.Use) {
      places.set(name, on);
      file.at = end;
      return;
    }
    if (id !== Section.Object && id !== Section.Pivot) throw new Error(`Expected a part of the vehicle, not ${id}`);
    file.text();
    const turn = file.floats(9);
    if (turn.some((v, i) => Math.abs(v - (i % 4 === 0 ? 1 : 0)) > 0.01)) throw new Error(`${name} is turned`);
    const at = file.floats(3).map((v, i) => v + on[i]);
    file.at = end;
    for (let n = file.count(24); n > 0; n--) readNode(at, depth + 1);
  };
  if (file.text() !== "EndModel") throw new Error("Expected the end of the model");
  if (file.section().id !== Section.Objects) throw new Error("Expected the list of objects");
  for (let n = file.count(24); n > 0; n--) {
    file.section();
    readNode([0, 0, 0], 0);
  }
  return places;
}

function readModel(file: Reader): Shape[] {
  let kind = file.text();
  if (kind === "BeginPOB") {
    file.skip(8);
    kind = file.text();
  }
  if (kind.startsWith("BeginMap")) file.skip(4);
  else if (kind !== "BeginModel") throw new Error("Not a model");
  const looks = readLooks(file);
  const list = file.section();
  if (list.id !== Section.Shapes) throw new Error("Expected the shapes");
  const shapes: Shape[] = [];
  for (let n = file.count(24); n > 0; n--) {
    const outer = file.section();
    // Rooms are the level itself, which is of no use here.
    if (outer.id === Section.Room) {
      file.at = outer.end;
      continue;
    }
    // Vehicles and scenery wrap each shape in a second section.
    const inner = outer.id === Section.Shape ? outer : file.section();
    if (inner.version !== SHAPE_VERSION) throw new Error(`Version ${inner.version} of the format is not supported`);
    const shape = readShape(file, outer.name, looks);
    shapes.push(shape);
    file.at = outer.end;
  }
  return shapes;
}

/** Every shape in a .qob or .pob file, or the scenery of a .map file, in metres with Z up. */
export const parseModel = (bytes: Uint8Array): Shape[] => readModel(new Reader(bytes));

/** The shapes of a vehicle in a .pob file, and where each one belongs. */
export function parseVehicle(bytes: Uint8Array): { shape: Shape; at: number[] }[] {
  const file = new Reader(bytes);
  const shapes = readModel(file);
  const places = readPlaces(file);
  return shapes.flatMap((shape) => {
    const at = places.get(shape.name);
    return at ? [{ shape, at }] : [];
  });
}

/** A soldier in a .chr file, in centimetres with Z up, arms out to the sides. */
export function parseCharacter(bytes: Uint8Array): Character {
  const file = new Reader(bytes);
  if (file.float() !== 1) throw new Error("Not a character");
  const [shape] = readModel(file);
  if (file.text() !== "EndModel") throw new Error("Expected the end of the model");

  const bones: Bone[] = [];
  const readBone = (parent: string | null): void => {
    if (bones.length > 64) throw new Error("Too many bones");
    file.int();
    if (file.text() !== "Version") throw new Error("Expected a bone");
    file.int();
    const name = file.text();
    bones.push({ name, parent, move: file.floats(3), turn: file.floats(4) });
    file.int();
    for (let n = file.count(50); n > 0; n--) readBone(name);
  };
  readBone(null);

  if (file.text() !== "Skin") throw new Error("Expected the skin");
  file.int();
  file.text();
  const weights: Character["weights"] = shape.points.map(() => []);
  for (let n = file.count(8); n > 0; n--) {
    const at = file.int();
    if (at >= weights.length) throw new Error("The skin has too many points");
    weights[at] = Array.from({ length: file.count(8) }, () => [file.text(), file.float()]);
  }
  return { ...shape, bones, weights };
}
