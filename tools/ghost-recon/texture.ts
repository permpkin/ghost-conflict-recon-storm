import { crc32, deflateSync } from "node:zlib";
import { Reader } from "./reader.ts";

export interface Picture {
  width: number;
  height: number;
  /** Red, green, blue and opacity for each pixel, from the top left. */
  pixels: Uint8Array;
}

const MAX_SIDE = 4096;

/** Read a .rsb file. */
export function parseTexture(bytes: Uint8Array): Picture {
  const file = new Reader(bytes);
  const version = file.int();
  const [width, height] = [file.int(), file.int()];
  if (version >= 8) file.skip(7);
  const [red, green, blue, alpha] = Array.from({ length: 4 }, () => file.int());
  if (version >= 9) file.skip(8);
  if (version < 1 || version > 9 || !width || !height || width > MAX_SIDE || height > MAX_SIDE) throw new Error("Not a texture");
  const bits = `${red}${green}${blue}${alpha}`;
  const size = { "5650": 2, "4444": 2, "5551": 2, "8880": 3, "8888": 4 }[bits];
  if (!size) throw new Error(`Pixels of ${bits} bits are not supported`);
  const from = file.skip(width * height * size);
  const pixels = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const at = from + i * size;
    if (size > 2) {
      // Opacity comes first, if there is any.
      pixels.set(size === 4 ? [...bytes.subarray(at + 1, at + 4), bytes[at]] : [...bytes.subarray(at, at + 3), 255], i * 4);
      continue;
    }
    const v = bytes[at] | (bytes[at + 1] << 8);
    const channel = (shift: number, most: number) => Math.round((((v >> shift) & most) * 255) / most);
    pixels.set(
      bits === "5650" ? [channel(11, 31), channel(5, 63), channel(0, 31), 255]
      : bits === "4444" ? [channel(8, 15), channel(4, 15), channel(0, 15), channel(12, 15)]
      : [channel(10, 31), channel(5, 31), channel(0, 31), channel(15, 1)],
      i * 4,
    );
  }
  return { width, height, pixels };
}

/** Whether any part of the picture can be seen through. */
export const hasHoles = ({ pixels }: Picture) => pixels.some((v, i) => i % 4 === 3 && v < 128);

/** The picture without anything to see through. */
export const solid = ({ width, height, pixels }: Picture): Picture => ({ width, height, pixels: pixels.map((v, i) => (i % 4 === 3 ? 255 : v)) });

/** Turn the picture into light greys, for the game to give it the colour of the place it grows in. */
export function bleach({ width, height, pixels }: Picture): Picture {
  const out = pixels.slice();
  const shown = Array.from({ length: width * height }, (_, i) => i * 4).filter((i) => pixels[i + 3] >= 128);
  const light = (i: number) => (pixels[i] * 0.3 + pixels[i + 1] * 0.59 + pixels[i + 2] * 0.11) / 255;
  const average = shown.reduce((sum, i) => sum + light(i), 0) / shown.length;
  // Lifts the dark parts most, so that the average ends up well above the middle.
  const lift = Math.log(0.68) / Math.log(average);
  for (let i = 0; i < pixels.length; i += 4) out.fill(Math.round(255 * Math.max(light(i), average * 0.4) ** lift), i, i + 3);
  return { width, height, pixels: out };
}

/** Part of a picture, given as shares of its width and height. */
export function crop({ width, height, pixels }: Picture, [left, top, wide, high]: readonly [number, number, number, number]): Picture {
  const [x0, y0, w, h] = [left * width, top * height, wide * width, high * height].map(Math.round);
  const rows = Array.from({ length: h }, (_, y) => pixels.subarray(((y + y0) * width + x0) * 4, ((y + y0) * width + x0 + w) * 4));
  return { width: w, height: h, pixels: Uint8Array.from(Buffer.concat(rows)) };
}

/** Cut off the rows and columns around the picture that are empty. */
export function trim({ width, height, pixels }: Picture): Picture {
  let [x0, x1, y0, y1] = [width, -1, height, -1];
  for (let i = 0; i < width * height; i++) {
    if (pixels[i * 4 + 3] < 128) continue;
    const [x, y] = [i % width, Math.floor(i / width)];
    [x0, x1, y0, y1] = [Math.min(x0, x), Math.max(x1, x), Math.min(y0, y), Math.max(y1, y)];
  }
  if (x1 < 0) throw new Error("The picture is empty");
  const out = { width: x1 - x0 + 1, height: y1 - y0 + 1, pixels: new Uint8Array((x1 - x0 + 1) * (y1 - y0 + 1) * 4) };
  for (let y = 0; y < out.height; y++) {
    const from = ((y + y0) * width + x0) * 4;
    out.pixels.set(pixels.subarray(from, from + out.width * 4), y * out.width * 4);
  }
  return out;
}

export function toPng({ width, height, pixels }: Picture): Uint8Array {
  const block = (type: string, data: Uint8Array) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    size.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  // Eight bits each of red, green, blue and opacity.
  header.set([8, 6], 8);
  const rows = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) rows.set(pixels.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    block("IHDR", header),
    block("IDAT", deflateSync(rows)),
    block("IEND", Buffer.alloc(0)),
  ]);
}
