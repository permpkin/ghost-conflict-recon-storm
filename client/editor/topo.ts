import { MAX_WADE } from "../../shared/map";
import { WHITE } from "../../shared/map-file";
import { clamp, lerp } from "../../shared/math";
import { splitMix, type Surface, SURFACES } from "../../shared/surface";
import type { MapDocument } from "./document";

type Rgb = readonly [number, number, number];
type Rgba = readonly [number, number, number, number];

/** Ground colours from the lowest to the highest a map can go, as on a printed map. */
const TINTS: readonly Rgb[] = [
  [138, 168, 122], [176, 192, 136], [216, 210, 156], [214, 184, 128], [186, 146, 100], [158, 122, 96], [232, 226, 220],
];
/** Colour and opacity of water at these depths. Past the last one, soldiers can't wade. */
const SHALLOW: Rgba = [70, 140, 186, 130];
const DEEP: Rgba = [28, 84, 142, 205];
const DROWNING: Rgba = [14, 48, 100, 232];
/** Water pixels per terrain sample. */
const FINE = 4;
const SHORE = "#1d4f80";
const LINE = "rgb(96 62 34 / 0.55)";
const BOLD = "rgb(84 50 26 / 0.95)";
/** Every fifth line is bold and carries its height. */
const BOLD_EVERY = 5;
/** Height labels keep this many metres apart. */
const LABEL_GAP = 26;
/** Lines closer together than this would only make a smudge, so just the bold ones are drawn. */
const MOST_LINES = 5;

interface Label {
  x: number;
  z: number;
  angle: number;
  text: string;
}

/** Metres between contour lines. */
export const contourGap = (relief: number) => (relief <= 8 ? 0.25 : relief <= 16 ? 0.5 : relief <= 40 ? 1 : 2);

function tint(share: number): Rgb {
  const at = clamp(share, 0, 1) * (TINTS.length - 1);
  const i = Math.min(TINTS.length - 2, Math.floor(at));
  const [a, b] = [TINTS[i], TINTS[i + 1]];
  return [0, 1, 2].map((c) => lerp(a[c], b[c], at - i)) as unknown as Rgb;
}

/** How each surface is named and coloured on the map. */
export const SURFACE_LOOK: Record<Surface, { label: string; colour: Rgb }> = {
  grass: { label: "Grass", colour: [92, 136, 58] },
  dirt: { label: "Dirt", colour: [158, 116, 76] },
  mud: { label: "Mud", colour: [92, 68, 48] },
  rubble: { label: "Rubble", colour: [150, 140, 130] },
  sand: { label: "Sand", colour: [236, 204, 134] },
  rock: { label: "Bare rock", colour: [112, 112, 116] },
  snow: { label: "Snow", colour: [244, 249, 255] },
  tarmac: { label: "Tarmac", colour: [58, 60, 66] },
};
/** How strongly paint hides the height colours. */
const PAINT = 0.85;

/** Water colours for even steps of depth down to MAX_WADE, packed as image data expects them. */
const DEPTH_COLOURS = Uint32Array.from({ length: 33 }, (_, i) => {
  const [r, g, b, a] = i === 32 ? DROWNING : SHALLOW.map((v, c) => Math.round(lerp(v, DEEP[c], i / 31)));
  return ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;
});

/** The ground as a topographic map: tinted by height, shaded from the north-west, with contour lines and water. */
export class Topo {
  private readonly picture = document.createElement("canvas");
  private thin = new Path2D();
  private bold = new Path2D();
  private shore = new Path2D();
  private readonly pools = document.createElement("canvas");
  private labels: Label[] = [];

  /** Survey the ground again after it or the water changed. */
  update({ samples: n, levels, ground, body }: MapDocument): void {
    const heights = Float32Array.from(levels, (v) => (v / WHITE) * body.relief);
    this.colour(heights, ground, n, body.relief);
    this.flood(heights, n, body.water);
    this.trace(heights, n, body.size, contourGap(body.relief), body.water);
  }

  private colour(heights: Float32Array, ground: Uint16Array, n: number, relief: number): void {
    this.picture.width = this.picture.height = n;
    const g = this.picture.getContext("2d")!;
    const image = g.createImageData(n, n);
    for (let z = 0; z < n; z++) {
      for (let x = 0; x < n; x++) {
        const i = z * n + x;
        const [left, right] = [heights[z * n + Math.max(0, x - 1)], heights[z * n + Math.min(n - 1, x + 1)]];
        const [up, down] = [heights[Math.max(0, z - 1) * n + x], heights[Math.min(n - 1, z + 1) * n + x]];
        const shade = 1 + clamp((right - left + down - up) * 0.09, -0.45, 0.22);
        const bare = tint(heights[i] / relief);
        const { under, over, cover } = splitMix(ground[i]);
        const coat = (id: number, c: number) => (id === 0 ? bare[c] : lerp(bare[c], SURFACE_LOOK[SURFACES[id - 1]].colour[c], PAINT));
        for (let c = 0; c < 3; c++) {
          image.data[i * 4 + c] = shade * (ground[i] === 0 ? bare[c] : lerp(coat(under, c), coat(over, c), cover / 255));
        }
        image.data[i * 4 + 3] = 255;
      }
    }
    g.putImageData(image, 0, 0);
  }

  private flood(heights: Float32Array, n: number, water: number | null): void {
    const side = (n - 1) * FINE;
    this.pools.width = this.pools.height = side;
    if (water === null) return;
    const g = this.pools.getContext("2d")!;
    const image = g.createImageData(side, side);
    const pixels = new Uint32Array(image.data.buffer);
    const wade = DEPTH_COLOURS.length - 1;
    for (let pz = 0; pz < side; pz++) {
      const iz = Math.floor(pz / FINE);
      const fz = (pz + 0.5) / FINE - iz;
      for (let px = 0; px < side; px++) {
        const ix = Math.floor(px / FINE);
        const fx = (px + 0.5) / FINE - ix;
        const i = iz * n + ix;
        const [h10, h01] = [heights[i + 1], heights[i + n]];
        // The same two triangles that the game walks on.
        const h = fx + fz < 1
          ? heights[i] + (h10 - heights[i]) * fx + (h01 - heights[i]) * fz
          : heights[i + n + 1] + (h01 - heights[i + n + 1]) * (1 - fx) + (h10 - heights[i + n + 1]) * (1 - fz);
        if (h < water) pixels[pz * side + px] = DEPTH_COLOURS[Math.min(wade, Math.floor(((water - h) / MAX_WADE) * wade))];
      }
    }
    g.putImageData(image, 0, 0);
  }

  private trace(heights: Float32Array, n: number, size: number, gap: number, water: number | null): void {
    this.thin = new Path2D();
    this.bold = new Path2D();
    this.shore = new Path2D();
    this.labels = [];
    const cell = size / (n - 1);
    const place = (i: number) => i * cell - size / 2;

    const lines = (tri: Corner[]) => {
      const lo = Math.min(tri[0].h, tri[1].h, tri[2].h);
      const hi = Math.max(tri[0].h, tri[1].h, tri[2].h);
      const crowded = (hi - lo) / gap > MOST_LINES;
      for (let k = Math.floor(lo / gap) + 1; k * gap <= hi; k++) {
        const isBold = k % BOLD_EVERY === 0;
        if (crowded && !isBold) continue;
        const [a, b] = crossing(tri, k * gap);
        const path = isBold ? this.bold : this.thin;
        path.moveTo(a.x, a.z);
        path.lineTo(b.x, b.z);
        if (!isBold) continue;
        const [x, z] = [(a.x + b.x) / 2, (a.z + b.z) / 2];
        if (Math.hypot(b.x - a.x, b.z - a.z) < cell / 2 || Math.max(Math.abs(x), Math.abs(z)) > size / 2 - 4) continue;
        if (this.labels.some((l) => Math.hypot(l.x - x, l.z - z) < LABEL_GAP)) continue;
        const turn = Math.atan2(b.z - a.z, b.x - a.x);
        // Never upside down.
        const angle = Math.abs(turn) > Math.PI / 2 ? turn + Math.PI : turn;
        this.labels.push({ x, z, angle, text: String(Math.round(k * gap * 10) / 10) });
      }
    };

    for (let iz = 0; iz < n - 1; iz++) {
      for (let ix = 0; ix < n - 1; ix++) {
        const i = iz * n + ix;
        const lo = Math.min(heights[i], heights[i + 1], heights[i + n], heights[i + n + 1]);
        const hi = Math.max(heights[i], heights[i + 1], heights[i + n], heights[i + n + 1]);
        const lined = Math.floor(lo / gap) !== Math.floor(hi / gap);
        const shored = water !== null && lo < water && hi >= water;
        if (!lined && !shored) continue;
        const corner = (dx: number, dz: number): Corner => ({ x: place(ix + dx), z: place(iz + dz), h: heights[i + dz * n + dx] });
        const [a, b, c, d] = [corner(0, 0), corner(1, 0), corner(0, 1), corner(1, 1)];
        for (const tri of [[a, b, c], [b, d, c]]) {
          if (lined) lines(tri);
          if (!shored) continue;
          const [from, to] = crossing(tri, water);
          if (!to) continue;
          this.shore.moveTo(from.x, from.z);
          this.shore.lineTo(to.x, to.z);
        }
      }
    }
  }

  /** Draw in metres, with `px` metres to a screen pixel. */
  draw(g: CanvasRenderingContext2D, size: number, px: number): void {
    // Each sample is the middle of a two-metre pixel.
    g.drawImage(this.picture, -size / 2 - 1, -size / 2 - 1, size + 2, size + 2);
    g.drawImage(this.pools, -size / 2, -size / 2, size, size);
    const line = (path: Path2D, color: string, width: number) => {
      g.strokeStyle = color;
      g.lineWidth = width * px;
      g.stroke(path);
    };
    line(this.thin, LINE, 0.8);
    line(this.bold, BOLD, 1.5);
    line(this.shore, SHORE, 2);
    g.font = `600 ${11 * px}px "Bahnschrift", "Arial Narrow", sans-serif`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.lineWidth = 3 * px;
    g.strokeStyle = "rgb(240 230 205 / 0.8)";
    g.fillStyle = "#54301a";
    for (const { x, z, angle, text } of this.labels) {
      g.save();
      g.translate(x, z);
      g.rotate(angle);
      g.strokeText(text, 0, 0);
      g.fillText(text, 0, 0);
      g.restore();
    }
  }
}

interface Corner {
  x: number;
  z: number;
  h: number;
}

const between = (a: Corner, b: Corner, level: number): Corner => {
  const t = (level - a.h) / (b.h - a.h);
  return { x: lerp(a.x, b.x, t), z: lerp(a.z, b.z, t), h: level };
};

/** The two points where a level crosses a triangle's sides. Some corner must be below it and another not. */
function crossing(tri: Corner[], level: number): Corner[] {
  return tri.flatMap((a, i) => {
    const b = tri[(i + 1) % 3];
    return a.h < level !== b.h < level ? [between(a, b, level)] : [];
  });
}
