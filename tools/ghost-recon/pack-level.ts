import { ZONE } from "../../shared/level.ts";
import { Glb } from "./glb.ts";
import { type Converted, isWatery, placed, upright } from "./levels.ts";
import type { GameLevel } from "./map.ts";
import type { Part, Shape } from "./model.ts";
import { type FindPicture, primitives, PROP } from "./pack-models.ts";
import { type Picture, solid } from "./texture.ts";

/** Corners that share a look and a square of the level or a kind of tree. */
interface Chunk {
  /** Name of what it belongs to. */
  owner: string;
  material: number;
  corners: Map<string, number>;
  position: number[];
  normal: number[];
  uv: number[];
  over: number[];
  color: number[];
  index: number[];
}

/**
 * How a part is lit: by a picture of the light that falls on it, by the light at its corners, or by itself. The
 * ground has its light painted in, and a picture of its grain laid over.
 */
export type Lit = "light" | "corners" | "self" | "detail";

/** How much of the ground a sheet of water hides, going by its picture, or null for anything else. */
function waterOpacity(texture: string, { pixels }: Picture): number | null {
  if (!isWatery(texture)) return null;
  const seen = pixels.filter((_, i) => i % 4 === 3);
  // Splashes and drops have solid spots.
  if (seen.some((v) => v > 245)) return null;
  // Some are so clear that nobody would notice them.
  return Math.max(0.2, seen.reduce((sum, v) => sum + v, 0) / seen.length / 255);
}

/** Everything to draw of a level, cut into the squares that the game shows and hides. */
export function packLevelModel({ level, shift, trees, bushes }: Converted, source: GameLevel, sky: readonly Shape[], picture: FindPicture): Uint8Array {
  const glb = new Glb();
  const { size } = level.info;
  const perSide = Math.ceil(size / ZONE);
  const square = (v: number) => Math.min(perSide - 1, Math.max(0, Math.floor((v + size / 2) / ZONE)));
  const chunks = new Map<string, Chunk>();

  /** Without an owner, it goes to the square it lies in. */
  const lay = (shape: Shape, part: Part, matrix: readonly number[] | null, owner?: string) => {
    const { texture, over } = part;
    if (!texture) return;
    const lit: Lit = part.glows ? "self" : (over?.is ?? "corners");
    const top = lit === "light" || lit === "detail" ? over! : null;
    const water = waterOpacity(texture, picture(texture));
    const opacity = water === null ? part.opacity : Math.min(part.opacity, water);
    const material = glb.material(
      [texture, top?.texture ?? "", lit, opacity].join("|"), () => (water === null ? picture(texture) : solid(picture(texture))),
      top ? { name: top.texture, picture: picture(top.texture) } : undefined, { lit, opacity },
    );
    const spots = shape.points.map((p) => upright(matrix ? placed(matrix, p) : p, owner ? undefined : shift));
    const origin = matrix ? placed(matrix, [0, 0, 0]) : [0, 0, 0];
    const normals = part.normals.map((n) => {
      const v = matrix ? placed(matrix, n).map((c, i) => c - origin[i]) : n;
      const length = Math.hypot(...v) || 1;
      return [v[0] / length, v[2] / length, -v[1] / length];
    });
    for (let i = 0; i < part.points.length; i += 3) {
      const three = [i, i + 1, i + 2];
      const middle = (axis: "x" | "z") => three.reduce((sum, k) => sum + spots[part.points[k]][axis], 0) / 3;
      const into = owner ?? `zone:${square(middle("z")) * perSide + square(middle("x"))}`;
      let key = `${into},${material}`;
      // Numbers of corners have to fit in sixteen bits.
      for (let more = 1; (chunks.get(key)?.corners.size ?? 0) > 65_000; more++) key = `${into},${material},${more}`;
      const chunk: Chunk = chunks.get(key) ?? { owner: into, material, corners: new Map(), position: [], normal: [], uv: [], over: [], color: [], index: [] };
      chunks.set(key, chunk);
      for (const k of three) {
        const [{ x, y, z }, entry] = [spots[part.points[k]], part.corners[k]];
        const values = [x, y, z, ...normals[entry], ...part.uvs[entry], ...(top ? top.uvs[entry] : []), ...(lit === "corners" ? part.colors[entry].slice(0, 3) : [])];
        const name = values.map((v) => v.toFixed(3)).join();
        let at = chunk.corners.get(name);
        if (at === undefined) {
          chunk.corners.set(name, (at = chunk.corners.size));
          chunk.position.push(x, y, z);
          chunk.normal.push(...normals[entry]);
          chunk.uv.push(...part.uvs[entry]);
          if (top) chunk.over.push(...top.uvs[entry]);
          if (lit === "corners") chunk.color.push(...part.colors[entry].slice(0, 3));
        }
        chunk.index.push(at);
      }
    }
  };

  // Triangles that aren't seen stay in the file, because some only stop people.
  for (const room of source.rooms) room.parts.forEach((part) => lay(room, part, null));
  for (const { shape, matrix } of source.things) source.props.get(shape)?.parts.forEach((part) => lay(source.props.get(shape)!, part, matrix));
  for (const { shape, matrix } of bushes) source.props.get(shape)?.parts.forEach((part) => lay(source.props.get(shape)!, part, matrix));
  trees.forEach((name, i) => source.props.get(name)!.parts.forEach((part) => lay(source.props.get(name)!, part, null, `tree:${i}`)));

  const owners = new Map<string, object[]>();
  for (const c of chunks.values()) {
    const attributes = {
      POSITION: glb.data("VEC3", c.position, { bounds: true }),
      NORMAL: glb.data("VEC3", c.normal),
      TEXCOORD_0: glb.data("VEC2", c.uv),
      ...(c.over.length > 0 ? { TEXCOORD_1: glb.data("VEC2", c.over) } : {}),
      ...(c.color.length > 0 ? { COLOR_0: glb.data("VEC3", c.color) } : {}),
    };
    const list = owners.get(c.owner) ?? [];
    owners.set(c.owner, list);
    list.push({ material: c.material, indices: glb.data("SCALAR", c.index, { whole: true }), attributes });
  }
  for (const [name, list] of owners) glb.node({ name, mesh: glb.mesh(name, list) });
  for (const shape of sky) if (shape.parts.some((p) => p.texture)) glb.node({ name: "sky", mesh: glb.mesh("sky", primitives(glb, shape, PROP, picture)) });
  return glb.pack();
}
