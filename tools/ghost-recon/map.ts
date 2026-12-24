import { type Looks, readLooks, readShape, Section, type Shape, SHAPE_VERSION } from "./model.ts";
import { Reader } from "./reader.ts";

/** Marks on what bullets and people run into. */
export const Flag = { Passable: 2, Unseen: 4, BulletsPass: 8, Floor: 16, Plant: 128 } as const;

/** Triangles that stop something. */
export interface Solid {
  flags: number;
  /** Number of what it is made of, or -1. */
  surface: number;
  /** Three points for each triangle. */
  corners: number[];
}

export interface MapShape extends Shape {
  /** One for each part, for the triangles that are drawn. */
  seen: Solid[];
  /** Points of the triangles that only stop things, and those triangles. */
  solidPoints: number[][];
  solids: Solid[];
}

/** One of the shapes put somewhere: X, Y and Z axes, then the position. */
export interface Placed {
  shape: string;
  matrix: number[];
}

export interface GameLevel {
  /** The level itself, already in place. */
  rooms: MapShape[];
  /** Shapes that are put in one or more places, by name in lower case. */
  props: Map<string, MapShape>;
  plants: Placed[];
  things: Placed[];
}

const Kind = { Portals: 9, Objects: 10, Occluders: 40, Lights: 13, Fog: 55, Door: 50, Forest: 52 };

function readSolid(file: Reader): Pick<Solid, "flags" | "surface"> {
  file.text();
  return { flags: file.int(), surface: file.int() | 0 };
}

function readMapShape(file: Reader, looks: Looks): MapShape {
  const outer = file.section();
  const inner = file.section();
  if (inner.version !== SHAPE_VERSION) throw new Error(`Version ${inner.version} of the format is not supported`);
  const shape = readShape(file, outer.name, looks);
  if (file.at !== inner.end) throw new Error(`${outer.name} is not understood`);
  const solidPoints = Array.from({ length: file.count(12) }, () => file.floats(3));
  // The planes of the triangles.
  file.skip(file.count(16) * 16);
  file.int();
  const seen = Array.from({ length: file.count(12) }, (_, i) => ({ ...readSolid(file), corners: shape.parts[i]?.points ?? [] }));
  if (seen.length !== shape.parts.length) throw new Error(`${outer.name} doesn't say what stops at it`);
  const solids = Array.from({ length: file.count(16) }, () => {
    const solid = readSolid(file);
    const corners: number[] = [];
    for (let n = file.count(8); n > 0; n--) corners.push(...file.shorts(4).slice(0, 3));
    if (corners.some((i) => i >= solidPoints.length)) throw new Error("A face has no corner");
    return { ...solid, corners };
  });
  file.at = outer.end;
  return { ...shape, seen, solidPoints, solids };
}

function readForest(file: Reader): Placed[] {
  const out: Placed[] = [];
  file.skip(1);
  file.skip(file.int());
  // Its own place, which is always the origin, and its bounds.
  file.skip(48 + 24);
  for (let nodes = file.count(28); nodes > 0; nodes--) {
    file.skip(24);
    for (let n = file.count(52); n > 0; n--) {
      const matrix = file.floats(12);
      // The first of its shapes is the one for close by.
      const shapes = Array.from({ length: file.count(8) }, () => {
        const shape = file.text().toLowerCase();
        file.skip(4);
        return shape;
      });
      if (shapes.length > 0) out.push({ shape: shapes[0], matrix });
    }
  }
  return out;
}

/** The settings of an object come as lines of text. */
function readSettings(file: Reader): Map<string, string> {
  const length = file.int();
  const from = file.skip(length);
  const text = new TextDecoder("latin1").decode(file.bytes.subarray(from, from + length)).replace(/\0.*$/s, "");
  return new Map(text.split(/\r?\n/).map((line) => [line.split("=")[0].trim().toLowerCase(), line.split("=").slice(1).join("=").trim()]));
}

/** Read the rooms, scenery and objects of a .map file, in metres with Z up. */
export function parseMap(bytes: Uint8Array): GameLevel {
  const file = new Reader(bytes);
  if (!file.text().startsWith("BeginMap")) throw new Error("Not a map");
  file.skip(4);
  const looks = readLooks(file);
  const level: GameLevel = { rooms: [], props: new Map(), plants: [], things: [] };
  const list = file.section();
  if (list.id !== Section.Shapes) throw new Error("Expected the shapes");
  for (let n = file.count(24); n > 0; n--) {
    const from = file.at;
    const { id } = file.section();
    file.at = from;
    const shape = readMapShape(file, looks);
    if (id === Section.Room) level.rooms.push(shape);
    else level.props.set(shape.name.toLowerCase(), shape);
  }
  file.at = list.end;
  let section = file.section();
  // Doorways between rooms, what hides what, lights and fog.
  while ([Kind.Portals, Kind.Occluders, Kind.Lights, Kind.Fog].includes(section.id)) {
    file.at = section.end;
    section = file.section();
  }
  if (section.id !== Kind.Objects) throw new Error("Expected the objects");
  for (let n = file.count(24); n > 0; n--) {
    const outer = file.section();
    const inner = file.section();
    if (inner.id === Kind.Forest) level.plants.push(...readForest(file));
    // Doors would need somebody to open them, so they are left out and the ways through stay open.
    else if (inner.id !== Kind.Door && !outer.name.includes("<door>")) {
      const shape = readSettings(file).get("model")?.toLowerCase();
      if (shape) level.things.push({ shape, matrix: file.floats(12) });
    }
    file.at = outer.end;
  }
  return level;
}
