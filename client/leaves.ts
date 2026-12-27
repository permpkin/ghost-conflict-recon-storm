import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { type Biome, type Foliage, type GameMap, terrainHeight, type TreeKind } from "../shared/map";
import type { Vec3 } from "../shared/math";
import type { Piece, Scenery } from "../shared/scenery";
import { BUSH } from "./scene";
import { GRASS } from "./textures";

const MAX = { leaf: 260, twig: 40 };
/** Seconds that a piece lies on the ground, the last of them shrinking away. */
const REST = 4;
/** Nobody can make out a falling leaf from further away. */
const FAR = 70;
/** Plants that one bullet can knock pieces off, and pieces from each. */
const PLANTS = 3;
const PIECES = 4;

/** Single leaves are a little lighter than the plant, or they would vanish against it. */
const PALE = 1.6;

/** Colours match the textures in `textures.ts`. `size` is width and length in metres. */
interface Shed {
  colors: readonly string[];
  size: [number, number];
  /** Chance of a small branch from each hit. */
  twigs: number;
}

const SHED: Record<TreeKind, Shed> = {
  oak: { colors: ["#46522c", "#566234", "#666f3e"], size: [0.13, 0.21], twigs: 0.14 },
  pine: { colors: ["#2f3d26", "#3c4c2e", "#4a5a36"], size: [0.06, 0.28], twigs: 0.2 },
  cypress: { colors: ["#4a5534", "#5a6340", "#7d8464"], size: [0.09, 0.26], twigs: 0.14 },
  palm: { colors: ["#5c6433", "#454d28"], size: [0.05, 0.4], twigs: 0 },
  dead: { colors: [], size: [0, 0], twigs: 0.6 },
};

/** Rough shape of each crown as shares of the tree's height: middle above the top of the trunk, width and height. */
const CROWN: Record<TreeKind, { up: number; wide: number; tall: number }> = {
  oak: { up: 0.05, wide: 0.42, tall: 0.3 },
  pine: { up: -0.35, wide: 0.18, tall: 0.42 },
  cypress: { up: -0.15, wide: 0.25, tall: 0.28 },
  palm: { up: -0.08, wide: 0.4, tall: 0.14 },
  dead: { up: 0.15, wide: 0.28, tall: 0.32 },
};

const shedFrom = (kind: Foliage["kind"], biome: Biome): Shed => {
  if (kind === "grass") return { colors: GRASS[biome], size: [0.025, 0.3], twigs: 0 };
  const tint = new THREE.Color(BUSH[biome]);
  return { ...SHED.oak, colors: SHED.oak.colors.map((c) => `#${new THREE.Color(c).multiply(tint).getHexString()}`) };
};

interface Plant {
  middle: Vec3;
  /** Half the width along x and z, and half the height. */
  reach: Vec3;
  shed: Shed;
  /** The tree, whose crown is gone once it is cut. */
  tree?: Piece;
  /** The bush or grass it is otherwise. */
  low?: Foliage;
}

interface Bit {
  p: THREE.Vector3;
  v: THREE.Vector3;
  q: THREE.Quaternion;
  size: THREE.Vector3;
  color: THREE.Color;
  /** Where it is in its side-to-side drift. */
  phase: number;
  /** Fastest fall in m/s. Leaves float, branches drop. */
  sink: number;
  /** Seconds since it landed. */
  rested: number;
}

/** Share of the way from `from` to `to` where a line enters and leaves an ellipsoid, or null when it misses. */
export function crossing(middle: Vec3, reach: Vec3, from: Vec3, to: Vec3): [number, number] | null {
  let [a, b, c] = [0, 0, -1];
  for (const axis of ["x", "y", "z"] as const) {
    const o = (from[axis] - middle[axis]) / reach[axis];
    const d = (to[axis] - from[axis]) / reach[axis];
    a += d * d;
    b += o * d;
    c += o * o;
  }
  const inside = b * b - a * c;
  if (inside <= 0) return null;
  const root = Math.sqrt(inside);
  const [enter, leave] = [Math.max(0, (-b - root) / a), Math.min(1, (-b + root) / a)];
  return enter < leave ? [enter, leave] : null;
}

/** Leaves, blades and small branches that bullets knock loose. Visual only, so every browser drops its own. */
export class Leaves {
  private plants: Plant[] = [];
  private readonly sheds: Record<Foliage["kind"], Shed>;
  private readonly kinds: Record<"leaf" | "twig", { mesh: THREE.InstancedMesh; bits: Bit[] }>;
  private readonly matrix = new THREE.Matrix4();
  private readonly scale = new THREE.Vector3();
  private readonly turn = new THREE.Quaternion();
  private readonly map: GameMap;

  constructor(scene: THREE.Scene, scenery: Scenery) {
    const map = (this.map = scenery.map);
    this.sheds = { grass: shedFrom("grass", map.biome), bush: shedFrom("bush", map.biome) };
    this.grow(map.foliage, scenery.pieces);

    const make = (geometry: THREE.BufferGeometry, most: number) => {
      const mesh = new THREE.InstancedMesh(geometry, litFromAbove(), most);
      mesh.setColorAt(0, new THREE.Color());
      mesh.count = 0;
      mesh.frustumCulled = false;
      scene.add(mesh);
      return { mesh, bits: [] };
    };
    this.kinds = { leaf: make(leafShape(), MAX.leaf), twig: make(twigShape(), MAX.twig) };
  }

  /** Have bullets shake these too from now on. */
  grow(foliage: readonly Foliage[], pieces: readonly Piece[]): void {
    const trees = pieces.filter((p) => p.whole.kind === "trunk").map((tree): Plant => {
      const { x, y, z, hy, look } = tree.whole;
      const kind = (look ?? "palm") as TreeKind;
      const { up, wide, tall } = CROWN[kind];
      const height = hy * 2;
      return {
        middle: { x, y: y + hy + up * height, z },
        reach: { x: wide * height, y: tall * height, z: wide * height },
        shed: SHED[kind],
        tree,
      };
    });
    const low = foliage.map((f): Plant => ({
      middle: { x: f.x, y: (f.y ?? terrainHeight(this.map, f.x, f.z)), z: f.z },
      reach: { x: f.rx, y: f.h * 1.1, z: f.rz },
      shed: this.sheds[f.kind],
      low: f,
    }));
    this.plants.push(...low, ...trees);
  }

  forget(foliage: readonly Foliage[], pieces: readonly Piece[]): void {
    this.plants = this.plants.filter(({ low, tree }) => !(low && foliage.includes(low)) && !(tree && pieces.includes(tree)));
  }

  /**
   * A bullet flew past. An enemy's shot leaves the plant they fire from alone (`foe`), so nothing lies around
   * to mark where someone hides.
   */
  shot(from: THREE.Vector3, to: THREE.Vector3, eye: THREE.Vector3, foe: boolean): void {
    const length = from.distanceTo(to);
    const hits: { plant: Plant; enter: number; leave: number }[] = [];
    for (const plant of this.plants) {
      if (plant.tree?.broken.includes(1)) continue;
      const span = crossing(plant.middle, plant.reach, from, to);
      if (!span || (foe && span[0] === 0)) continue;
      if (Math.hypot(plant.middle.x - eye.x, plant.middle.z - eye.z) > FAR) continue;
      hits.push({ plant, enter: span[0], leave: span[1] });
    }
    hits.sort((a, b) => a.enter - b.enter);
    for (const { plant, enter, leave } of hits.slice(0, PLANTS)) {
      const spot = () => from.clone().lerp(to, enter + Math.random() * (leave - enter));
      const { colors, size, twigs } = plant.shed;
      if (colors.length > 0) {
        // Shed less as the air fills up, so automatic fire doesn't replace what is still falling.
        const room = 1 - this.kinds.leaf.bits.length / MAX.leaf;
        const count = Math.ceil(Math.min(PIECES, 1 + (leave - enter) * length) * room);
        for (let i = 0; i < count; i++) {
          const grow = 0.75 + Math.random() * 0.6;
          const color = colors[Math.floor(Math.random() * colors.length)];
          this.drop("leaf", spot(), new THREE.Vector3(size[0] * grow, 1, size[1] * grow), color, 0.8 + Math.random() * 0.6);
        }
      }
      if (Math.random() < twigs) {
        this.drop("twig", spot(), new THREE.Vector3().setScalar(0.25 + Math.random() * 0.3), "#4a3f33", 7);
      }
    }
  }

  private drop(kind: "leaf" | "twig", p: THREE.Vector3, size: THREE.Vector3, color: string, sink: number): void {
    const { bits } = this.kinds[kind];
    if (bits.length >= MAX[kind]) return;
    const any = () => Math.random() - 0.5;
    bits.push({
      p,
      v: new THREE.Vector3(any() * 2, any() + 0.4, any() * 2),
      q: new THREE.Quaternion().random(),
      size,
      color: new THREE.Color(color).multiplyScalar(kind === "leaf" ? PALE : 1),
      phase: Math.random() * Math.PI * 2,
      sink,
      rested: 0,
    });
  }

  update(dt: number): void {
    for (const { mesh, bits } of Object.values(this.kinds)) {
      if (bits.length === 0 && mesh.count === 0) continue;
      for (let i = bits.length - 1; i >= 0; i--) {
        const b = bits[i];
        if (b.rested === 0) this.fall(b, dt);
        else if ((b.rested += dt) > REST) bits.splice(i, 1);
      }
      bits.forEach((b, i) => {
        this.scale.copy(b.size).multiplyScalar(Math.min(1, REST - b.rested));
        mesh.setMatrixAt(i, this.matrix.compose(b.p, b.q, this.scale));
        mesh.setColorAt(i, b.color);
      });
      mesh.count = bits.length;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor!.needsUpdate = true;
    }
  }

  private fall(b: Bit, dt: number): void {
    const light = b.sink < 2;
    b.phase += dt * 3.2;
    b.v.y = Math.max(-b.sink, b.v.y - 9.81 * dt);
    // The first push dies away quickly. After that, leaves sway from side to side.
    const drag = Math.exp(-(light ? 2.5 : 0.4) * dt);
    b.v.x *= drag;
    b.v.z *= drag;
    b.p.addScaledVector(b.v, dt);
    if (light) {
      b.p.x += Math.cos(b.phase) * 0.55 * dt;
      b.p.z += Math.sin(b.phase * 0.7) * 0.55 * dt;
    }
    this.turn.setFromAxisAngle(this.scale.set(Math.cos(b.phase), 0.6, Math.sin(b.phase)).normalize(), (light ? 2.6 : 5) * dt);
    b.q.premultiply(this.turn);
    const floor = Math.max(terrainHeight(this.map, b.p.x, b.p.z, b.p.y), this.map.water ?? -Infinity) + 0.02;
    if (b.p.y > floor) return;
    b.p.y = floor;
    b.q.setFromAxisAngle(this.scale.set(0, 1, 0), b.phase);
    b.rested = dt;
  }
}

/** Lit like the plants, whichever way a piece is turned. Otherwise half of them would look black. */
function litFromAbove(): THREE.Material {
  const material = new THREE.MeshLambertMaterial();
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace(
      "#include <defaultnormal_vertex>",
      "vec3 transformedNormal = normalMatrix * vec3(0.0, 1.0, 0.0);",
    );
  };
  return material;
}

/** A pointed oval lying flat, 1 m wide and long before scaling. */
function leafShape(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  const corners = [0, 0, -0.5, 0.5, 0, -0.05, 0.3, 0, 0.3, 0, 0, 0.5, -0.3, 0, 0.3, -0.5, 0, -0.05];
  g.setAttribute("position", new THREE.Float32BufferAttribute(corners, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
  const top = [0, 5, 1, 1, 5, 2, 2, 5, 4, 2, 4, 3];
  g.setIndex([...top, ...top.toReversed()]);
  return g;
}

/** A forked stick lying flat, 1 m long before scaling. */
function twigShape(): THREE.BufferGeometry {
  const stick = (length: number, thick: number, turn: number, x: number, z: number) =>
    new THREE.CylinderGeometry(thick * 0.5, thick, length, 4).rotateX(Math.PI / 2).rotateY(turn).translate(x, 0, z);
  return mergeGeometries([stick(1, 0.025, 0, 0, 0), stick(0.45, 0.016, 0.7, 0.14, 0.12), stick(0.35, 0.014, -0.8, -0.12, 0.28)]);
}
