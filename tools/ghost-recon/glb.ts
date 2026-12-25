import { hasHoles, type Picture, toPng } from "./texture.ts";

const FLOAT = 5126;
const SHORT = 5123;
const SIZES = { SCALAR: 1, VEC3: 3, VEC2: 2, VEC4: 4, MAT4: 16 } as const;

/** Collects the parts of a binary glTF 2.0 file. */
export class Glb {
  readonly nodes: Record<string, unknown>[] = [];
  /** Nodes that don't belong to another one. */
  readonly roots: number[] = [];
  readonly animations: object[] = [];
  readonly skins: object[] = [];
  private readonly meshes: object[] = [];
  private readonly accessors: object[] = [];
  private readonly bufferViews: object[] = [];
  private readonly images: object[] = [];
  private readonly materials: object[] = [];
  private readonly known = new Map<string, number>();
  private readonly pictures = new Map<string, number>();
  private readonly blocks: Uint8Array[] = [];
  private size = 0;

  private block(bytes: Uint8Array): number {
    this.bufferViews.push({ buffer: 0, byteOffset: this.size, byteLength: bytes.length });
    const padded = new Uint8Array(Math.ceil(bytes.length / 4) * 4);
    padded.set(bytes);
    this.blocks.push(padded);
    this.size += padded.length;
    return this.bufferViews.length - 1;
  }

  /** Store a list of numbers. `bounds` is required for places and for the times of an animation. */
  data(type: keyof typeof SIZES, values: number[], { whole = false, bounds = false } = {}): number {
    const array = whole ? new Uint16Array(values) : new Float32Array(values);
    const size = SIZES[type];
    const range = (pick: (...v: number[]) => number, from: number) => {
      const out = Array<number>(size).fill(from);
      array.forEach((v, i) => (out[i % size] = pick(out[i % size], v)));
      return out;
    };
    this.accessors.push({
      bufferView: this.block(new Uint8Array(array.buffer)),
      componentType: whole ? SHORT : FLOAT,
      count: values.length / size,
      type,
      ...(bounds ? { min: range(Math.min, Infinity), max: range(Math.max, -Infinity) } : {}),
    });
    return this.accessors.length - 1;
  }

  /** Number of a picture, which is stored once. */
  private image(name: string, p: Picture): number {
    const known = this.pictures.get(name);
    if (known !== undefined) return known;
    this.pictures.set(name, this.images.push({ bufferView: this.block(toPng(p)), mimeType: "image/png" }) - 1);
    return this.images.length - 1;
  }

  /**
   * A material that shows one picture, with another laid over it by the second set of places on the texture. Asking
   * again by the same name returns the same one.
   */
  material(name: string, picture: () => Picture, over?: { name: string; picture: Picture }, extras?: { lit: string; opacity: number }): number {
    const known = this.known.get(name);
    if (known !== undefined) return known;
    const p = picture();
    const texture = this.image(name.split("|")[0], p);
    const holes = hasHoles(p) ? { alphaMode: "MASK", alphaCutoff: 0.4 } : {};
    const material = {
      name, pbrMetallicRoughness: { baseColorTexture: { index: texture }, metallicFactor: 0 }, ...holes,
      // Water is seen from below as well, and leaves from everywhere.
      doubleSided: hasHoles(p) || (extras?.opacity ?? 1) < 1,
      // The format has no slot for this, so it takes the one for light.
      ...(over ? { emissiveTexture: { index: this.image(over.name, over.picture), texCoord: 1 } } : {}),
      ...(extras ? { extras } : {}),
    };
    this.known.set(name, this.materials.push(material) - 1);
    return this.materials.length - 1;
  }

  mesh(name: string, primitives: object[]): number {
    return this.meshes.push({ name, primitives }) - 1;
  }

  node(node: Record<string, unknown>, parent?: number): number {
    const index = this.nodes.push(node) - 1;
    if (parent === undefined) this.roots.push(index);
    else this.nodes[parent].children = [...((this.nodes[parent].children as number[]) ?? []), index];
    return index;
  }

  pack(): Uint8Array {
    // The format doesn't allow empty lists.
    const lists = {
      nodes: this.nodes, meshes: this.meshes, skins: this.skins, animations: this.animations, materials: this.materials,
      images: this.images, textures: this.images.map((_, source) => ({ source })),
      accessors: this.accessors, bufferViews: this.bufferViews,
    };
    const text = new TextEncoder().encode(JSON.stringify({
      asset: { version: "2.0", generator: "ghost-conflict converter" },
      scene: 0,
      scenes: [{ nodes: this.roots }],
      buffers: [{ byteLength: this.size }],
      ...Object.fromEntries(Object.entries(lists).filter(([, list]) => list.length > 0)),
    }));
    const textSize = Math.ceil(text.length / 4) * 4;
    const out = new Uint8Array(28 + textSize + this.size).fill(0x20, 20, 20 + textSize);
    const view = new DataView(out.buffer);
    [0x46546c67, 2, out.length, textSize, 0x4e4f534a].forEach((v, i) => view.setUint32(i * 4, v, true));
    out.set(text, 20);
    view.setUint32(20 + textSize, this.size, true);
    view.setUint32(24 + textSize, 0x004e4942, true);
    let at = 28 + textSize;
    for (const block of this.blocks) {
      out.set(block, at);
      at += block.length;
    }
    return out;
  }
}
