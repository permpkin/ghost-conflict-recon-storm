import * as THREE from "three";
import type { Biome, TreeKind } from "../shared/map";
import { lerp, seededRandom } from "../shared/math";
import { type Surface, SURFACES } from "../shared/surface";
import type { Cover } from "./model-list";
import { originalCover } from "./originals";

type Paint = (g: CanvasRenderingContext2D, size: number, random: () => number) => void;

function painted(size: number, seed: number, paint: Paint): CanvasRenderingContext2D {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const g = canvas.getContext("2d", { willReadFrequently: true });
  if (!g) throw new Error("2D canvas is unavailable");
  paint(g, size, seededRandom(seed));
  return g;
}

const average = ({ data }: ImageData) => {
  let sum = 0;
  for (let i = 0; i < data.length; i += 4) sum += data[i] * 0.3 + data[i + 1] * 0.59 + data[i + 2] * 0.11;
  return sum / (data.length / 4);
};

/** The original picture for this where there is one, as light as ours so that it suits our lamps. Otherwise ours. */
function covered(name: Cover, size: number, seed: number, paint: Paint, { most = 512, biome }: { most?: number; biome?: Biome } = {}): CanvasRenderingContext2D {
  const own = painted(size, seed, paint);
  const picture = originalCover(name, biome)?.picture;
  if (!picture) return own;
  return painted(Math.min(most, Math.max(picture.width, picture.height)), 0, (g, s) => {
    // Bitmaps are upside down, the way models want them.
    g.setTransform(1, 0, 0, -1, 0, s);
    g.drawImage(picture, 0, 0, s, s);
    const image = g.getImageData(0, 0, s, s);
    const { data } = image;
    const brighter = average(own.getImageData(0, 0, size, size)) / average(image);
    for (let i = 0; i < data.length; i++) data[i] = i % 4 === 3 ? 255 : data[i] * brighter;
    g.putImageData(image, 0, 0);
  });
}

const texture = (size: number, seed: number, paint: Paint, repeat = 1) => tiled(painted(size, seed, paint), repeat);
const cover = (name: Cover, size: number, seed: number, paint: Paint, biome?: Biome) => tiled(covered(name, size, seed, paint, { biome }));

function tiled(g: CanvasRenderingContext2D, repeat = 1): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(g.canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.setScalar(repeat);
  t.anisotropy = 4;
  return t;
}

/** Draw a blob at every wrapped position so the texture tiles. */
function blob(g: CanvasRenderingContext2D, size: number, x: number, y: number, rx: number, ry: number, a: number) {
  for (const ox of [-size, 0, size]) {
    for (const oy of [-size, 0, size]) {
      g.beginPath();
      g.ellipse(x + ox, y + oy, rx, ry, a, 0, Math.PI * 2);
      g.fill();
    }
  }
}

const speckle = (g: CanvasRenderingContext2D, size: number, random: () => number, strength: number) => {
  const img = g.getImageData(0, 0, size, size);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (random() - 0.5) * strength;
    for (let c = 0; c < 3; c++) img.data[i + c] += n;
  }
  g.putImageData(img, 0, 0);
};

interface Soil {
  base: string;
  dark: string;
  light: string;
  cracks: string;
}
const SOIL: Record<Biome, Soil> = {
  desert: { base: "#b39263", dark: "rgb(140 108 68 / 0.22)", light: "rgb(208 176 124 / 0.2)", cracks: "rgb(84 60 36 / 0.42)" },
  forest: { base: "#565438", dark: "rgb(52 40 24 / 0.34)", light: "rgb(98 106 58 / 0.3)", cracks: "rgb(38 30 18 / 0.3)" },
  swamp: { base: "#4d4a34", dark: "rgb(34 30 20 / 0.36)", light: "rgb(84 92 54 / 0.3)", cracks: "rgb(28 26 18 / 0.24)" },
  city: { base: "#6e6c67", dark: "rgb(58 56 52 / 0.24)", light: "rgb(132 128 120 / 0.2)", cracks: "rgb(44 42 40 / 0.5)" },
};

export const groundTexture = (biome: Biome) =>
  cover("ground", 256, 3, (g, s, r) => {
    const { base, dark, light, cracks } = SOIL[biome];
    g.fillStyle = base;
    g.fillRect(0, 0, s, s);
    for (let i = 0; i < 70; i++) {
      g.fillStyle = r() < 0.5 ? dark : light;
      blob(g, s, r() * s, r() * s, 8 + r() * 26, 5 + r() * 16, r() * 3);
    }
    // Cracked earth, roots or broken paving.
    crackle(46, cracks)(g, s, r);
    speckle(g, s, r, 34);
  }, biome);

/** Thin wandering lines. */
const crackle = (count: number, colour: string): Paint => (g, s, r) => {
  g.strokeStyle = colour;
  for (let i = 0; i < count; i++) {
    let x = r() * s;
    let y = r() * s;
    let a = r() * 6.28;
    g.lineWidth = 0.6 + r();
    g.beginPath();
    g.moveTo(x, y);
    for (let k = 0; k < 5; k++) {
      a += (r() - 0.5) * 1.7;
      x += Math.cos(a) * 9;
      y += Math.sin(a) * 9;
      g.lineTo(x, y);
    }
    g.stroke();
  }
};

/** A base colour with darker and lighter patches, built up from four faint layers each. */
const patches = (base: string, dark: string, light: string, size: number): Paint => (g, s, r) => {
  g.fillStyle = base;
  g.fillRect(0, 0, s, s);
  for (let i = 0; i < 80; i++) {
    g.fillStyle = r() < 0.5 ? dark : light;
    const [x, y, rx, ry, turn] = [r() * s, r() * s, size * (0.4 + r()), size * (0.3 + r() * 0.6), r() * 3];
    // Several sizes on top of each other make a soft edge.
    for (const part of [1, 0.8, 0.6, 0.4]) blob(g, s, x, y, rx * part, ry * part, turn);
  }
};

/** Loose stones lit from above, each with a dark underside. */
const stones = (count: number, size: number, colours: readonly string[]): Paint => (g, s, r) => {
  for (let i = 0; i < count; i++) {
    const [x, y, turn] = [r() * s, r() * s, r() * 3];
    const [rx, ry] = [size * (0.35 + r()), size * (0.3 + r() * 0.6)];
    g.fillStyle = "rgb(20 18 16 / 0.5)";
    blob(g, s, x + 1, y + 2, rx, ry, turn);
    g.fillStyle = colours[Math.floor(r() * colours.length)];
    blob(g, s, x, y, rx, ry, turn);
  }
};

const layers = (...paints: Paint[]): Paint => (g, s, r) => {
  for (const paint of paints) paint(g, s, r);
};
const grain = (strength: number): Paint => (g, s, r) => speckle(g, s, r, strength);

/** Short strokes of one colour, such as blades of grass or cracks. */
const strokes = (count: number, length: number, width: number, colours: readonly string[]): Paint => (g, s, r) => {
  for (let i = 0; i < count; i++) {
    g.fillStyle = colours[Math.floor(r() * colours.length)];
    blob(g, s, r() * s, r() * s, length * (0.4 + r()), width * (0.5 + r()), r() * 3.14);
  }
};

const COATS: Record<Surface, Paint> = {
  grass: layers(
    patches("#5a6a34", "rgb(48 60 26 / 0.1)", "rgb(116 124 62 / 0.08)", 26),
    strokes(1500, 5, 0.7, ["rgb(44 56 24 / 0.55)", "rgb(118 130 64 / 0.5)", "rgb(88 104 46 / 0.6)"]), grain(22),
  ),
  dirt: layers(
    patches("#7d6144", "rgb(74 54 34 / 0.09)", "rgb(150 122 88 / 0.08)", 30),
    stones(60, 3, ["#8f7a60", "#6e5a44"]), grain(30),
  ),
  mud: layers(
    patches("#443526", "rgb(24 18 12 / 0.12)", "rgb(94 78 58 / 0.07)", 24),
    // Puddles that catch the sky.
    strokes(14, 16, 7, ["rgb(98 98 92 / 0.2)", "rgb(26 22 18 / 0.3)"]), crackle(30, "rgb(20 15 10 / 0.4)"), grain(16),
  ),
  rubble: layers(
    patches("#69645c", "rgb(38 36 32 / 0.12)", "rgb(124 116 104 / 0.08)", 22),
    stones(330, 7, ["#8d877b", "#78736a", "#9a8f7e", "#8a5e4a", "#a39c90"]), grain(24),
  ),
  sand: layers(
    patches("#c8ab78", "rgb(166 134 88 / 0.05)", "rgb(228 204 156 / 0.06)", 34),
    stones(26, 1.6, ["#b89a68", "#d8bf90"]), grain(24),
  ),
  rock: layers(
    patches("#77716a", "rgb(48 46 44 / 0.09)", "rgb(142 136 126 / 0.09)", 36),
    crackle(60, "rgb(34 32 30 / 0.5)"), crackle(24, "rgb(170 162 152 / 0.3)"), grain(28),
  ),
  snow: layers(patches("#dde4ea", "rgb(176 192 208 / 0.06)", "rgb(250 252 254 / 0.1)", 34), grain(12)),
  tarmac: layers(
    patches("#454546", "rgb(30 30 32 / 0.09)", "rgb(96 94 90 / 0.06)", 22),
    crackle(9, "rgb(20 20 22 / 0.6)"), grain(30),
  ),
};

/** Every surface the ground can be painted with, one layer each in the order of SURFACES. */
export function coatTextures(): THREE.DataArrayTexture {
  const size = 256;
  const data = new Uint8Array(size * size * 4 * SURFACES.length);
  SURFACES.forEach((s, i) => {
    const { data: layer } = covered(s, size, 90 + i, COATS[s], { most: size }).getImageData(0, 0, size, size);
    // Alpha says how far a spot stands out, so stones poke through at the edge of another surface.
    for (let p = 0; p < layer.length; p += 4) layer[p + 3] = lerp(40, 255, (layer[p] + layer[p + 1] + layer[p + 2]) / 765);
    data.set(layer, i * layer.length);
  });
  const t = new THREE.DataArrayTexture(data, size, size, SURFACES.length);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}

/** Runs along the strip, with a worn centre line. */
export function roadTexture(): THREE.Texture {
  const g = covered("tarmac", 128, 61, (g, s, r) => {
    g.fillStyle = "#454546";
    g.fillRect(0, 0, s, s);
    for (let i = 0; i < 26; i++) {
      g.fillStyle = r() < 0.5 ? "rgb(30 30 32 / 0.3)" : "rgb(96 94 90 / 0.22)";
      blob(g, s, r() * s, r() * s, 5 + r() * 16, 4 + r() * 18, r() * 3);
    }
    speckle(g, s, r, 30);
  });
  const { width: s } = g.canvas;
  g.fillStyle = "rgb(178 170 140 / 0.6)";
  g.fillRect(s * 0.485, 0, s * 0.03, s * 0.55);
  return tiled(g);
}

/** Faint streaks on water, tinted by its material. */
export const rippleTexture = (repeat: number) =>
  texture(
    128,
    73,
    (g, s, r) => {
      g.fillStyle = "#c8c8c8";
      g.fillRect(0, 0, s, s);
      for (let i = 0; i < 60; i++) {
        g.fillStyle = r() < 0.5 ? "rgb(255 255 255 / 0.3)" : "rgb(120 120 120 / 0.25)";
        blob(g, s, r() * s, r() * s, 6 + r() * 18, 0.6 + r() * 1.4, (r() - 0.5) * 0.3);
      }
    },
    repeat,
  );

/** Stained panels with joints. */
export const concreteTexture = (part: "concrete" | "slab" = "concrete") =>
  cover(part, 128, 67, (g, s, r) => {
    g.fillStyle = "#85827a";
    g.fillRect(0, 0, s, s);
    for (let i = 0; i < 26; i++) {
      g.fillStyle = r() < 0.6 ? "rgb(58 56 52 / 0.18)" : "rgb(156 152 142 / 0.2)";
      blob(g, s, r() * s, r() * s, 3 + r() * 10, 8 + r() * 26, 0);
    }
    g.fillStyle = "rgb(48 46 44 / 0.6)";
    g.fillRect(0, 0, s, 2);
    g.fillRect(0, 0, 2, s);
    speckle(g, s, r, 22);
  });

/** Dark stacked logs. */
export const timberTexture = () =>
  cover("timber", 128, 71, (g, s, r) => {
    for (let y = 0; y < s; y += 16) {
      const shade = r() * 18;
      g.fillStyle = `rgb(${84 + shade} ${66 + shade} ${46 + shade * 0.8})`;
      g.fillRect(0, y, s, 16);
      g.fillStyle = "rgb(24 18 12 / 0.75)";
      g.fillRect(0, y + 13, s, 3);
      g.fillStyle = "rgb(132 110 78 / 0.3)";
      g.fillRect(0, y + 2, s, 3);
      g.fillStyle = "rgb(44 32 20 / 0.4)";
      for (let i = 0; i < 5; i++) g.fillRect(r() * s, y + r() * 12, 14 + r() * 40, 1);
    }
    speckle(g, s, r, 24);
  });

export const wallTexture = () =>
  cover("wall", 128, 11, (g, s, r) => {
    g.fillStyle = "#b79c74";
    g.fillRect(0, 0, s, s);
    for (let i = 0; i < 24; i++) {
      g.fillStyle = r() < 0.5 ? "rgb(110 84 54 / 0.24)" : "rgb(216 194 154 / 0.22)";
      blob(g, s, r() * s, r() * s, 6 + r() * 20, 4 + r() * 12, r() * 3);
    }
    g.fillStyle = "#86663f";
    for (let i = 0; i < 9; i++) g.fillRect(r() * s, r() * s, 9, 4);
    speckle(g, s, r, 26);
  });

export const metalTexture = (part: "metal" | "roof" | "tiles" = "metal") =>
  cover(part, 128, 13, (g, s, r) => {
    for (let x = 0; x < s; x += 8) {
      g.fillStyle = "#6b716c";
      g.fillRect(x, 0, 5, s);
      g.fillStyle = "#484d4a";
      g.fillRect(x + 5, 0, 3, s);
    }
    for (let i = 0; i < 26; i++) {
      g.fillStyle = "rgb(116 66 34 / 0.34)";
      blob(g, s, r() * s, r() * s, 2 + r() * 7, 5 + r() * 18, 0);
    }
    speckle(g, s, r, 22);
  });

/** Sand-coloured army paint with chips, streaks and dust along the bottom. */
export const vehiclePaint = () =>
  texture(128, 47, (g, s, r) => {
    g.fillStyle = "#85784f";
    g.fillRect(0, 0, s, s);
    for (let i = 0; i < 40; i++) {
      g.fillStyle = r() < 0.5 ? "rgb(88 80 50 / 0.26)" : "rgb(168 146 100 / 0.26)";
      blob(g, s, r() * s, r() * s, 6 + r() * 20, 3 + r() * 9, r() * 3);
    }
    for (let i = 0; i < 26; i++) {
      g.fillStyle = r() < 0.6 ? "rgb(52 46 34 / 0.5)" : "rgb(112 66 36 / 0.5)";
      g.fillRect(r() * s, r() * s, 1 + r() * 3, 1 + r() * 5);
    }
    speckle(g, s, r, 20);
  });

export const crateTexture = () =>
  cover("crate", 64, 17, (g, s, r) => {
    g.fillStyle = "#6f6240";
    g.fillRect(0, 0, s, s);
    g.fillStyle = "#544a2f";
    for (let y = 0; y < s; y += 13) g.fillRect(0, y, s, 2);
    g.lineWidth = 7;
    g.strokeStyle = "#80714b";
    g.strokeRect(3, 3, s - 6, s - 6);
    speckle(g, s, r, 24);
  });

/** Painted steel with yellow bands top and bottom, and big stencilled letters when there are any. */
export const stencilTexture = (text: string) =>
  texture(128, 23, (g, s, r) => {
    g.fillStyle = "#46523a";
    g.fillRect(0, 0, s, s);
    speckle(g, s, r, 16);
    g.fillStyle = "#d9b02e";
    for (const y of [6, s - 18]) g.fillRect(0, y, s, 12);
    g.fillStyle = "#22261c";
    for (const y of [6, s - 18]) {
      for (let x = -12; x < s; x += 24) {
        g.beginPath();
        g.moveTo(x, y + 12);
        g.lineTo(x + 12, y);
        g.lineTo(x + 24, y);
        g.lineTo(x + 12, y + 12);
        g.fill();
      }
    }
    g.fillStyle = "#ece3c0";
    g.font = "bold 62px 'Arial Narrow', sans-serif";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(text, s / 2, s / 2 + 3);
  });

export const sandbagTexture = () =>
  cover("sandbag", 64, 19, (g, s, r) => {
    g.fillStyle = "#7d6a49";
    g.fillRect(0, 0, s, s);
    for (let row = 0; row < 4; row++) {
      for (let i = -1; i < 3; i++) {
        g.fillStyle = `rgb(${158 + r() * 18} ${134 + r() * 14} ${94 + r() * 10})`;
        g.beginPath();
        g.roundRect(i * 32 + (row % 2) * 16 + 1, row * 16 + 1, 30, 14, 6);
        g.fill();
      }
    }
    speckle(g, s, r, 22);
  });

export const rockTexture = (biome: Biome) =>
  cover("rock", 128, 23, (g, s, r) => {
    g.fillStyle = { desert: "#8d7150", forest: "#73746a", swamp: "#5f6454", city: "#7c7a75" }[biome];
    g.fillRect(0, 0, s, s);
    for (let i = 0; i < 60; i++) {
      g.fillStyle = r() < 0.55 ? "rgb(78 58 38 / 0.28)" : "rgb(186 156 112 / 0.24)";
      blob(g, s, r() * s, r() * s, 8 + r() * 24, 1.5 + r() * 5, 0.2 + r() * 0.3);
    }
    speckle(g, s, r, 34);
  }, biome);

export const barkTexture = () =>
  texture(64, 29, (g, s, r) => {
    g.fillStyle = "#6d5434";
    g.fillRect(0, 0, s, s);
    g.fillStyle = "#4b3820";
    for (let y = 0; y < s; y += 8) g.fillRect(0, y + r() * 2, s, 3);
    speckle(g, s, r, 24);
  });

export const brickTexture = () =>
  cover("brick", 128, 43, (g, s, r) => {
    g.fillStyle = "#a08a6c";
    g.fillRect(0, 0, s, s);
    for (let row = 0; row < 8; row++) {
      for (let i = -1; i < 4; i++) {
        const shade = r() * 26;
        g.fillStyle = `rgb(${132 + shade} ${82 + shade * 0.8} ${56 + shade * 0.6})`;
        g.fillRect(i * 32 + (row % 2) * 16 + 1, row * 16 + 1, 30, 14);
      }
    }
    speckle(g, s, r, 30);
  });

export const plankTexture = () =>
  cover("fence", 128, 47, (g, s, r) => {
    for (let x = 0; x < s; x += 16) {
      const shade = r() * 24;
      g.fillStyle = `rgb(${116 + shade} ${92 + shade} ${60 + shade * 0.8})`;
      g.fillRect(x, 0, 15, s);
      g.fillStyle = "#2f2416";
      g.fillRect(x + 15, 0, 1, s);
      g.fillStyle = "rgb(60 44 26 / 0.35)";
      for (let i = 0; i < 4; i++) g.fillRect(x + 2 + r() * 11, r() * s, 1, 20 + r() * 50);
    }
    speckle(g, s, r, 24);
  });

export const barrelTexture = (part: "barrel" | "barrelTop" = "barrel") =>
  cover(part, 64, 53, (g, s, r) => {
    g.fillStyle = "#8c2f1e";
    g.fillRect(0, 0, s, s);
    g.fillStyle = "#5c1d12";
    for (const y of [0, 20, 42, 61]) g.fillRect(0, y, s, 3);
    g.fillStyle = "#c9a24a";
    g.fillRect(0, 27, s, 9);
    for (let i = 0; i < 12; i++) {
      g.fillStyle = "rgb(70 40 24 / 0.4)";
      blob(g, s, r() * s, r() * s, 2 + r() * 4, 3 + r() * 6, 0);
    }
    speckle(g, s, r, 20);
  });

const CAMO = {
  desert: ["#a08c67", "#7b6747", "#c2ae86", "#5e5139"],
  woodland: ["#5f6b3c", "#39452a", "#7d6a46", "#26291d"],
  jungle: ["#47603a", "#2c4427", "#6a7d45", "#1d2a1a"],
  urban: ["#7e8286", "#585c61", "#a3a7aa", "#383b40"],
  snow: ["#dfe3e6", "#b9c1c7", "#f4f6f7", "#8d969d"],
  black: ["#2e3033", "#232527", "#3a3d41", "#191a1c"],
  red: ["#6d5a45", "#483827", "#8c7657", "#332a20"],
  hostile: ["#5b6046", "#3f452f", "#7c7a58", "#2d3023"],
};
export type CamoName = keyof typeof CAMO;

export const camoTexture = (name: CamoName) =>
  texture(128, 31, (g, s, r) => {
    const [base, ...patches] = CAMO[name];
    g.fillStyle = base;
    g.fillRect(0, 0, s, s);
    for (let i = 0; i < 66; i++) {
      g.fillStyle = patches[i % patches.length];
      const x = r() * s;
      const y = r() * s;
      for (let k = 0; k < 3; k++) blob(g, s, x + r() * 12, y + r() * 8, 3 + r() * 7, 2 + r() * 4, r() * 3);
    }
    speckle(g, s, r, 20);
  });

export const GRASS: Record<Biome, readonly string[]> = {
  desert: ["#8d7c45", "#6f6636", "#a8955a"],
  forest: ["#5c6a34", "#48562a", "#7a7c44"],
  swamp: ["#626a34", "#4a5128", "#83804a"],
  city: ["#6c6c48", "#585a3c", "#807c56"],
};

const cutout = (t: THREE.CanvasTexture) => {
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
};

/** Transparent card of grass tufts. */
export const grassTexture = (biome: Biome) =>
  cutout(
    texture(64, 37, (g, s, r) => {
      for (let i = 0; i < 26; i++) {
        g.strokeStyle = GRASS[biome][i % 3];
        g.lineWidth = 1.5;
        g.beginPath();
        const x = s / 2 + (r() - 0.5) * 18;
        g.moveTo(x, s);
        g.quadraticCurveTo(x, s * 0.5, x + (r() - 0.5) * 54, 6 + r() * 26);
        g.stroke();
      }
    }),
  );

/** Transparent card full of long blades, as wide at the bottom as at the top. */
export const tallGrassTexture = (biome: Biome) =>
  cutout(
    texture(128, 38, (g, s, r) => {
      for (let i = 0; i < 110; i++) {
        g.strokeStyle = GRASS[biome][i % 3];
        g.lineWidth = 2 + r() * 1.6;
        g.beginPath();
        const x = 10 + r() * (s - 20);
        const lean = (r() - 0.5) * 34;
        g.moveTo(x, s);
        g.quadraticCurveTo(x, s * 0.45, Math.min(s - 3, Math.max(3, x + lean)), 4 + r() * r() * 90);
        g.stroke();
      }
    }),
  );

const LEAVES: Record<TreeKind, (g: CanvasRenderingContext2D, s: number, r: () => number) => void> = {
  /** One frond, stem along the middle. */
  palm(g, s) {
    g.lineWidth = 6;
    g.strokeStyle = "#5d5a30";
    g.beginPath();
    g.moveTo(0, s / 2);
    g.lineTo(s, s / 2);
    g.stroke();
    g.lineWidth = 5;
    for (let x = 8; x < s; x += 8) {
      const len = Math.sin((x / s) * Math.PI) * 48 + 10;
      g.strokeStyle = x % 16 ? "#5c6433" : "#454d28";
      for (const side of [-1, 1]) {
        g.beginPath();
        g.moveTo(x, s / 2);
        g.lineTo(x + 18, s / 2 + side * len);
        g.stroke();
      }
    }
  },
  /** Whole tree from the side: tiers of drooping branches. */
  pine(g, s, r) {
    for (let y = 4; y < s; y += 3) {
      const tier = (y % 17) / 17;
      const reach = (y / s) * s * 0.5 * (0.5 + tier * 0.5);
      for (const side of [-1, 1]) {
        for (let k = 0; k < 3; k++) {
          const len = reach * (0.5 + r() * 0.5);
          g.strokeStyle = ["#2f3d26", "#3c4c2e", "#26321f", "#4a5a36"][Math.floor(r() * 4)];
          g.lineWidth = 2 + r() * 2;
          g.beginPath();
          g.moveTo(s / 2, y - 3);
          g.quadraticCurveTo(s / 2 + side * len * 0.6, y, s / 2 + side * len, y + 4 + r() * 5);
          g.stroke();
        }
      }
    }
  },
  /** A clump of leaves with ragged edges. */
  oak(g, s, r) {
    for (let i = 0; i < 520; i++) {
      const a = r() * 6.28;
      const d = Math.sqrt(r()) * s * 0.45;
      g.fillStyle = ["#46522c", "#38431f", "#566234", "#2c361b", "#666f3e"][Math.floor(r() * 5)];
      g.beginPath();
      g.ellipse(s / 2 + Math.cos(a) * d, s / 2 + Math.sin(a) * d * 0.9, 4 + r() * 4, 2 + r() * 2.5, r() * 3, 0, 6.3);
      g.fill();
    }
  },
  /** Flat sprays of leaves with moss hanging from them. */
  cypress(g, s, r) {
    for (let i = 0; i < 46; i++) {
      const y = 8 + r() * s * 0.5;
      const x = s / 2 + (r() - 0.5) * (s * 0.35 + y);
      g.fillStyle = ["#4a5534", "#3b4529", "#5a6340"][i % 3];
      g.beginPath();
      g.ellipse(x, y, 7 + r() * 9, 3 + r() * 3, (r() - 0.5) * 0.6, 0, 6.3);
      g.fill();
      g.strokeStyle = r() < 0.5 ? "#7d8464" : "#666d50";
      g.lineWidth = 1.5 + r();
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + (r() - 0.5) * 6, y + 14 + r() * 40);
      g.stroke();
    }
  },
  /** Bare forked branches. */
  dead(g, s, r) {
    g.strokeStyle = "#4a3f33";
    g.lineCap = "round";
    const branch = (x: number, y: number, a: number, len: number, width: number) => {
      const [tx, ty] = [x + Math.cos(a) * len, y - Math.sin(a) * len];
      g.lineWidth = width;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(tx, ty);
      g.stroke();
      if (width < 1.4) return;
      const forks = 2 + Math.floor(r() * 2);
      for (let i = 0; i < forks; i++) branch(tx, ty, a + (r() - 0.5) * 1.9, len * (0.6 + r() * 0.25), width * 0.62);
    };
    for (const a of [1.57, 0.9, 2.3]) branch(s / 2, s, a, s * 0.27, 6);
  },
};

/** Transparent card for a tree's crown. */
export const leafTexture = (kind: TreeKind) => cutout(texture(128, 41, LEAVES[kind]));
