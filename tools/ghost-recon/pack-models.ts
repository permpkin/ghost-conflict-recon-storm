import { Glb } from "./glb.ts";
import type { Character, Shape } from "./model.ts";
import type { Picture } from "./texture.ts";

export type FindPicture = (texture: string) => Picture;

type Matrix = number[][];
/** From Z up and Y ahead, like weapons and scenery, to Y up and Z back. */
export const PROP: Matrix = [[1, 0, 0], [0, 0, 1], [0, -1, 0]];
/** Vehicles have X ahead and Y to the left. */
export const VEHICLE: Matrix = [[0, -1, 0], [0, 0, 1], [-1, 0, 0]];
/** Characters face the other way, and are in centimetres. */
const PERSON: Matrix = [[-0.01, 0, 0], [0, 0, 0.01], [0, 0.01, 0]];

const apply = (m: Matrix, v: readonly number[]) => m.map((row) => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]);
const unit = (v: number[]) => {
  const length = Math.hypot(...v) || 1;
  return v.map((x) => x / length);
};

/** Triangles grouped by picture, with one vertex for each different corner. */
export function primitives(glb: Glb, shape: Shape, axes: Matrix, picture: FindPicture, weights?: { joints: number[][]; shares: number[][] }): object[] {
  const byTexture = Map.groupBy(shape.parts.filter((p) => p.texture), (p) => p.texture!);
  return [...byTexture].map(([texture, parts]) => {
    const seen = new Map<string, number>();
    const [position, normal, uv, joints, shares, index]: number[][] = [[], [], [], [], [], []];
    parts.forEach((part, k) => {
      part.points.forEach((point, i) => {
        const corner = part.corners[i];
        const key = `${k},${point},${corner}`;
        let at = seen.get(key);
        if (at === undefined) {
          seen.set(key, (at = seen.size));
          position.push(...apply(axes, shape.points[point]));
          normal.push(...unit(apply(axes, part.normals[corner])));
          uv.push(...part.uvs[corner]);
          if (weights) {
            joints.push(...weights.joints[point]);
            shares.push(...weights.shares[point]);
          }
        }
        index.push(at);
      });
    });
    if (seen.size > 65535) throw new Error(`${shape.name} has too many corners`);
    return {
      material: glb.material(texture, () => picture(texture)),
      indices: glb.data("SCALAR", index, { whole: true }),
      attributes: {
        POSITION: glb.data("VEC3", position, { bounds: true }),
        NORMAL: glb.data("VEC3", normal),
        TEXCOORD_0: glb.data("VEC2", uv),
        ...(weights ? { JOINTS_0: glb.data("VEC4", joints, { whole: true }), WEIGHTS_0: glb.data("VEC4", shares) } : {}),
      },
    };
  });
}

/** Weapons, scenery and parts of vehicles, one node each. Named places become nodes under it. */
export function packShapes(shapes: Map<string, Shape>, picture: FindPicture, axes = PROP): Uint8Array {
  const glb = new Glb();
  for (const [name, shape] of shapes) {
    const node = glb.node({ name, mesh: glb.mesh(name, primitives(glb, shape, axes, picture)) });
    for (const [joint, [...m]] of shape.joints) {
      const [x, y, z, at] = [0, 3, 6, 9].map((i) => apply(axes, m.slice(i, i + 3)));
      glb.node({ name: `${name}:${joint}`, matrix: [...unit(x), 0, ...unit(y), 0, ...unit(z), 0, ...at, 1] }, node);
    }
  }
  return glb.pack();
}

type Placed = { axes: Matrix; at: number[] };
const turned = ([x, y, z, w]: number[]): Matrix => [
  [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
  [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
  [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
];
const flip = (m: Matrix): Matrix => [0, 1, 2].map((i) => [0, 1, 2].map((k) => m[k][i]));
const product = (a: Matrix, b: Matrix): Matrix => flip(flip(b).map((column) => apply(a, column)));

/**
 * Soldiers with their arms out and hips at the origin. The skin's matrices lead from there into each bone.
 * All share one skeleton, so its nodes only carry the names.
 */
export function packCharacters(characters: Map<string, Character>, picture: FindPicture): Uint8Array {
  const glb = new Glb();
  for (const [name, character] of characters) {
    const placed = new Map<string, Placed>();
    for (const { name: bone, parent, move, turn } of character.bones) {
      const on = parent === null ? { axes: PERSON.map((r) => r.map((v) => v * 100)), at: [0, 0, 0] } : placed.get(parent)!;
      const offset = apply(on.axes, move.map((v) => v * 0.01));
      placed.set(bone, { axes: product(on.axes, turned(turn)), at: on.at.map((v, i) => v + offset[i]) });
    }
    const names = character.bones.map((b) => b.name);
    const inverses = names.flatMap((bone) => {
      const { axes, at } = placed.get(bone)!;
      const back = flip(axes);
      const [x, y, z] = apply(back, at).map((v) => -v);
      return [back[0][0], back[1][0], back[2][0], 0, back[0][1], back[1][1], back[2][1], 0, back[0][2], back[1][2], back[2][2], 0, x, y, z, 1];
    });
    const weights = character.weights.map((list) => {
      // The same bone can be listed more than once. Four at most can carry a point.
      const sums = new Map<number, number>();
      for (const [bone, share] of list) {
        const i = names.indexOf(bone);
        if (i < 0) throw new Error(`${name} has no bone ${bone}`);
        sums.set(i, (sums.get(i) ?? 0) + share);
      }
      const top = [...sums].sort((a, b) => b[1] - a[1]).slice(0, 4);
      const total = top.reduce((sum, [, share]) => sum + share, 0);
      if (total <= 0) return [[0, 1]];
      return top.map(([i, share]) => [i, share / total]);
    });
    const four = (k: 0 | 1) => weights.map((w) => [0, 1, 2, 3].map((i) => w[i]?.[k] ?? 0));
    const mesh = glb.mesh(name, primitives(glb, character, PERSON, picture, { joints: four(0), shares: four(1) }));
    const root = glb.node({ name });
    const joints = names.map((bone) => glb.node({ name: `${name}:${bone}` }, root));
    glb.skins.push({ joints, inverseBindMatrices: glb.data("MAT4", inverses) });
    glb.node({ name: `${name}:body`, mesh, skin: glb.skins.length - 1 }, root);
  }
  return glb.pack();
}
