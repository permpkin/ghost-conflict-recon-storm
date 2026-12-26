import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { parseCharacter, parseModel, parseVehicle } from "../tools/ghost-recon/model";
import { Library } from "../tools/ghost-recon/library";
import { parseMotion } from "../tools/ghost-recon/motion";
import { packCharacters, packShapes, VEHICLE } from "../tools/ghost-recon/pack-models";
import { packMotions } from "../tools/ghost-recon/pack-motions";
import { vehicleParts } from "../tools/ghost-recon/vehicle";
import { bleach, crop, hasHoles, parseTexture, solid, toPng, trim } from "../tools/ghost-recon/texture";

// Files made up here in the original formats. None of the original ones may be in this repository.
const int = (...v: number[]) => Buffer.from(Uint32Array.from(v).buffer);
const short = (...v: number[]) => Buffer.from(Uint16Array.from(v).buffer);
const float = (...v: number[]) => Buffer.from(Float32Array.from(v).buffer);
const text = (s: string) => Buffer.concat([int(s.length + 1), Buffer.from(`${s}\0`, "latin1")]);
const section = (id: number, version: number, name: string, ...content: Buffer[]) => {
  const body = Buffer.concat(content);
  return Buffer.concat([int(body.length, id), text("Version"), int(version), text(name), body]);
};

/** One triangle with one texture and a joint. */
const shape = section(
  3, 8, "gun",
  short(0), int(3), float(0, 0, 0, 1, 0, 0, 0, 2, 3), int(1),
  Buffer.alloc(3), int(0, 1, 0), Buffer.alloc(24), int(1), Buffer.alloc(16), short(0, 1, 2, 0, 1, 2), int(3, 1),
  float(0, 0, 1, 0, 0, 1, 0, 0, 1), float(0, 0, 1, 0, 0, 1), Buffer.alloc(48),
  int(1), text("MuzzleFlashPoint"), float(1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0.8, 0.1),
);
const model = Buffer.concat([
  text("BeginModel"),
  section(8, 1, "materials", int(0), int(1), section(1, 2, "texture", Buffer.alloc(1), text("Gun.rsb"), Buffer.alloc(12))),
  section(7, 1, "shapes", int(1), shape),
]);
const texture = (pixel: number) => Buffer.concat([int(1, 2, 1, 4, 4, 4, 4), short(pixel, 0xf00f)]);

const contents = (glb: Uint8Array) => {
  const size = new DataView(glb.buffer, glb.byteOffset).getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + size)));
  const floats = (accessor: number) => {
    const { bufferView, count, type } = json.accessors[accessor];
    const { byteOffset } = json.bufferViews[bufferView];
    const n = count * { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[type as "VEC3"];
    return Array.from({ length: n }, (_, i) => new DataView(glb.buffer, glb.byteOffset).getFloat32(28 + size + byteOffset + i * 4, true));
  };
  return { json, floats };
};

describe("converting original files", () => {
  it("reads a model and stands it upright", () => {
    const [gun] = parseModel(model);
    expect(gun.parts[0]).toMatchObject({ texture: "gun.rsb", points: [0, 1, 2] });
    const { json, floats } = contents(packShapes(new Map([["gun", gun]]), () => parseTexture(texture(0xffff))));
    // Ahead was Y and up was Z. Now they are -Z and Y.
    expect(floats(json.meshes[0].primitives[0].attributes.POSITION).slice(6)).toEqual([0, 3, -2]);
    const muzzle = json.nodes.find((n: { name: string }) => n.name === "gun:MuzzleFlashPoint");
    expect(muzzle.matrix[13]).toBeCloseTo(0.1);
    expect(muzzle.matrix[14]).toBeCloseTo(-0.8);
  });

  it("puts the parts of a vehicle where they belong", () => {
    const upright = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    const triangle = (name: string) => {
      const content = shape.subarray(shape.indexOf("gun\0") + 4);
      return section(35, 8, name, section(3, 8, name, content));
    };
    const use = (name: string) => section(46, 1, name, Buffer.alloc(1));
    const part = (id: number, name: string, at: number[], ...inside: Buffer[]) =>
      Buffer.concat([section(id, 1, name, text(""), float(...upright, ...at)), int(inside.length), ...inside]);
    const names = ["<n><leftwheel0>", "<n><rightwheel0>", "<n><body>", "<n><turret>", "humwindow"];
    const vehicle = Buffer.concat([
      text("BeginPOB"), Buffer.alloc(8), text("BeginModel"),
      section(8, 1, "materials", int(0), int(1), section(1, 2, "texture", Buffer.alloc(1), text("Gun.rsb"), Buffer.alloc(12))),
      section(7, 1, "shapes", int(names.length), ...names.map(triangle)),
      text("EndModel"),
      section(10, 5, "ObjectList", int(1), section(47, 1, "car", part(
        47, "car", [0, 0, -1],
        part(47, "wheel", [2, 1, 0.5], use(names[0])), part(47, "wheel", [2, -1, 0.5], use(names[1])),
        part(50, "body", [0, 0, 1], use(names[2]), use(names[4]), part(47, "turret", [-1, 0, 2], use(names[3]))),
      ))),
    ]);
    const parts = vehicleParts(parseVehicle(vehicle), 0.5, 0.25);
    expect([...parts.keys()].sort()).toEqual(["body", "turret", "wheel0", "wheel1"]);
    const { json, floats } = contents(packShapes(parts, () => parseTexture(texture(0xffff)), VEHICLE));
    const at = (name: string) => json.nodes.find((n: { name: string }) => n.name === `${name}:at`).matrix.slice(12, 15);
    // Ahead was X and left was Y. The wheels stand on the ground, half as far apart, and all of it is a little further back.
    expect(at("wheel0")).toEqual([-0.5, 0, -0.75]);
    expect(at("wheel1")).toEqual([0.5, 0, -0.75]);
    expect(at("turret")).toEqual([-0, 1.25, 0.75].map((v) => expect.closeTo(v)));
    const body = json.meshes.find((m: { name: string }) => m.name === "body").primitives[0].attributes.POSITION;
    expect(floats(body).slice(3, 6)).toEqual([-0, 0.25, -0.5].map((v) => expect.closeTo(v)));
  });

  it("reads a character with its bones and weights", () => {
    const bone = (name: string, z: number, children: Buffer[]) =>
      Buffer.concat([int(0), text("Version"), int(1), text(name), float(0, 0, z, 0, 0, 0, 1), int(0, children.length), ...children]);
    const skin = Buffer.concat([0, 1, 2].map((i) => Buffer.concat([int(i, 2), text("Root"), float(0.25), text("Head"), float(0.75)])));
    const file = Buffer.concat([float(1), model, text("EndModel"), bone("Root", 0, [bone("Head", 60, [])]), text("Skin"), int(1), text("x"), int(3), skin]);
    const character = parseCharacter(file);
    expect(character.bones.map((b) => [b.name, b.parent])).toEqual([["Root", null], ["Head", "Root"]]);
    const { json, floats } = contents(packCharacters(new Map([["a", character]]), () => parseTexture(texture(0xffff))));
    expect(floats(json.meshes[0].primitives[0].attributes.WEIGHTS_0).slice(0, 4)).toEqual([0.75, 0.25, 0, 0]);
    // From the model into the head, 60 cm up.
    expect(floats(json.skins[0].inverseBindMatrices)[16 + 14]).toBeCloseTo(-0.6);
  });

  it("reads a motion and keeps the travel of its root", () => {
    const still = Buffer.concat([int(1, 0), float(0, 0, 0, 1)]);
    const file = Buffer.concat([float(2), int(61, 1), text("Root"), int(2, 0), float(0, 0, 100), int(60), float(150, 0, 100), still]);
    const { json, floats } = contents(packMotions(new Map([["walk", parseMotion(file)]]), [{ name: "Root", parent: null, move: [0, 0, 0], turn: [0, 0, 0, 1] }]));
    const [{ samplers, channels }] = json.animations;
    expect(channels.map((c: { target: { path: string } }) => c.target.path)).toEqual(["translation", "rotation"]);
    expect(floats(samplers[0].input)).toEqual([0, 1]);
    const [, , , x, y, z] = floats(samplers[0].output);
    expect([x, y, z].map((v) => v.toFixed(2).replace("-0.00", "0.00"))).toEqual(["0.00", "1.00", "-1.50"]);
  });

  it("reads textures, cuts off the empty part and writes PNG", () => {
    const picture = parseTexture(texture(0x0f00));
    expect([...picture.pixels]).toEqual([255, 0, 0, 0, 0, 0, 255, 255]);
    expect(hasHoles(picture)).toBe(true);
    // As Island Thunder stores them.
    const newer = (version: number, more: number) => Buffer.concat([int(version, 2, 1), Buffer.alloc(7), int(4, 4, 4, 4), Buffer.alloc(more, 255), short(0x0f00, 0xf00f)]);
    for (const file of [newer(8, 0), newer(9, 8)]) expect(parseTexture(file)).toEqual(picture);
    const deep = parseTexture(Buffer.concat([int(6, 1, 1, 8, 8, 8, 8), Buffer.from([40, 1, 2, 3])]));
    expect([...deep.pixels]).toEqual([1, 2, 3, 40]);
    expect([...parseTexture(Buffer.concat([int(6, 1, 1, 8, 8, 8, 0), Buffer.from([1, 2, 3])])).pixels]).toEqual([1, 2, 3, 255]);
    expect([...solid(deep).pixels]).toEqual([1, 2, 3, 255]);
    expect([...crop(picture, [0.5, 0, 0.5, 1]).pixels]).toEqual([0, 0, 255, 255]);
    const cut = trim(picture);
    expect([cut.width, ...cut.pixels]).toEqual([1, 0, 0, 255, 255]);
    const [r, g, b] = bleach(cut).pixels;
    expect(r === g && g === b && r > 128).toBe(true);
    const png = Buffer.from(toPng(picture));
    const at = png.indexOf("IDAT");
    expect([...inflateSync(png.subarray(at + 4, at + 4 + png.readUInt32BE(at - 4)))]).toEqual([0, ...picture.pixels]);
  });

  it("tells files of the same name apart by where they are", () => {
    const files = ["/a/Mods/Mp2/Map/Beach/Palm.rsb", "/a/Mods/Mp1/Map/Town/palm.rsb", "/a/Data/palm.rsb"];
    const library = new Library(files);
    expect(library.names).toEqual(["palm.rsb"]);
    expect(library.find("PALM.rsb")).toBe(files[2]);
    expect(library.find("palm.rsb", "/a/Mods/Mp1/Map/Town/town.map")).toBe(files[1]);
    expect(library.find("palm.rsb", "/a/Mods/Mp2/Mission/beach.mis")).toBe(files[0]);
    expect(library.find("oak.rsb")).toBeUndefined();
  });

  it("refuses broken files instead of reading past their end", () => {
    for (let n = 0; n < model.length; n += 7) expect(() => parseModel(model.subarray(0, n))).toThrow();
    expect(() => parseTexture(int(1, 100_000, 100_000, 8, 8, 8, 8))).toThrow("Not a texture");
    expect(() => parseMotion(Buffer.concat([float(2), int(1, 0xffffffff)]))).toThrow();
  });
});
