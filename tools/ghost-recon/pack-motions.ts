import { Glb } from "./glb.ts";
import type { Bone } from "./model.ts";
import type { Motion } from "./motion.ts";

/** Frames per second the game played its motions at. */
const RATE = 60;
/** Keys are thinned out to every second frame, which looks the same once blended. */
const THIN = 2;
const CM = 0.01;

type Quat = number[];

const times = ([x, y, z, w]: Quat, [X, Y, Z, W]: Quat): Quat => [
  w * X + x * W + y * Z - z * Y,
  w * Y - x * Z + y * W + z * X,
  w * Z + x * Y - y * X + z * W,
  w * W - x * X - y * Y - z * Z,
];
/** From X ahead, Y left, Z up to X right, Y up, Z back. */
const UPRIGHT: Quat = [-0.5, 0.5, 0.5, 0.5];
const upright = ([x, y, z]: number[]) => [-y * CM, z * CM, -x * CM];

/** The skeleton with one animation per motion. Root motion is kept, so walks really travel. */
export function packMotions(motions: Map<string, Motion>, bones: readonly Bone[]): Uint8Array {
  const glb = new Glb();
  const nodes = new Map<string, number>();
  for (const { name, parent, move } of bones) {
    const node = { name, translation: move.map((v) => v * CM) };
    nodes.set(name, glb.node(node, parent === null ? undefined : nodes.get(parent)));
  }

  for (const [name, motion] of motions) {
    const samplers: object[] = [];
    const channels: object[] = [];
    const add = (node: number, path: "rotation" | "translation", keys: number[][]) => {
      const kept = keys.filter((_, i) => i % THIN === 0 || i === keys.length - 1);
      if (kept.length === 0) return;
      const input = glb.data("SCALAR", kept.map((k) => k[0] / RATE), { bounds: true });
      const output = glb.data(path === "rotation" ? "VEC4" : "VEC3", kept.flatMap((k) => k.slice(1)));
      samplers.push({ input, output, interpolation: "LINEAR" });
      channels.push({ sampler: samplers.length - 1, target: { node, path } });
    };
    for (const { name: bone, moves, turns } of motion.bones) {
      const node = nodes.get(bone);
      if (node === undefined) throw new Error(`${name} moves an unknown bone, ${bone}`);
      const isRoot = bone === bones[0].name;
      if (isRoot) add(node, "translation", moves.map(([frame, ...p]) => [frame, ...upright(p)]));
      let last: Quat = [0, 0, 0, 1];
      const keys = turns.map(([frame, ...q]) => {
        const turned = isRoot ? times(UPRIGHT, q) : q;
        // Both signs mean the same turn. Staying on one side keeps the way between two keys short.
        const sign = turned.reduce((sum, v, i) => sum + v * last[i], 0) < 0 ? -1 : 1;
        last = turned.map((v) => v * sign);
        return [frame, ...last];
      });
      add(node, "rotation", keys);
    }
    glb.animations.push({ name, samplers, channels });
  }
  return glb.pack();
}
