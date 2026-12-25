import { type Level, Part } from "../../shared/level";
import { clamp, lerp } from "../../shared/math";
import { tint } from "./topo";

/** Finest pixel in metres, and the most pixels to a side. */
const FINE = 0.25;
const MOST = 1600;
/** Walls count when they stand between these heights above the floor. */
const [LOW, HIGH] = [0.55, 1.7];
/** Triangles that lean more than this, by the upward part of their normal, are slopes and not walls. */
const LEANING = 0.35;
/** A place to walk belongs to a floor this close to it. */
const SAME = 0.4;
/** Things this far under the floor in view are on another storey. */
const STOREY = 1.2;
const WALL = [26, 22, 20] as const;
const GREY = 104;
const NONE = -Infinity;

type Seen = "open" | "below" | "above";

/** A level seen from above, with everything higher than `cut` taken off, so that each storey can be looked at. */
export class FloorPlan {
  /** Heights of the lowest and the highest place to walk. */
  readonly low: number;
  readonly high: number;
  /** Nothing above this height is shown. */
  cut: number;
  private drawn: number | null = null;
  private readonly picture = document.createElement("canvas");
  private readonly n: number;
  private readonly heights: Float32Array;
  /** Number of the first place to walk in each square, with one more at the end. */
  private readonly first: Uint32Array;

  constructor(private readonly level: Level) {
    const { walk: { counts, heights }, info: { size } } = level;
    let [low, high] = [Infinity, -Infinity];
    for (const h of heights) [low, high] = [Math.min(low, h), Math.max(high, h)];
    this.low = Number.isFinite(low) ? Math.floor(low / 100) : 0;
    // Whoever looks from the top sees the roofs too.
    this.high = Math.ceil(Math.max(this.low + 1, high / 100)) + 1;
    this.cut = this.high;
    this.n = Math.min(MOST, Math.round(size / FINE));
    this.heights = new Float32Array(this.n * this.n);
    this.picture.width = this.picture.height = this.n;
    this.first = new Uint32Array(counts.length + 1);
    counts.forEach((c, i) => (this.first[i + 1] = this.first[i] + c));
  }

  private pixel(v: number): number {
    const { size } = this.level.info;
    return clamp(Math.floor(((v + size / 2) / size) * this.n), 0, this.n - 1);
  }

  /** Height of the floor in view, or null where there is none. */
  floorAt(x: number, z: number): number | null {
    this.survey();
    const y = this.heights[this.pixel(z) * this.n + this.pixel(x)];
    return y === NONE ? null : (this.level.floorAt(x, z, y - 0.3)?.y ?? y);
  }

  /** Whether something is in view, under the floor in view, or in the part taken off. */
  seen({ x, y, z }: { x: number; y?: number; z: number }): Seen {
    if (y === undefined) return "open";
    if (y > this.cut) return "above";
    this.survey();
    return this.heights[this.pixel(z) * this.n + this.pixel(x)] > y + STOREY ? "below" : "open";
  }

  draw(g: CanvasRenderingContext2D, size: number): void {
    this.survey();
    g.drawImage(this.picture, -size / 2, -size / 2, size, size);
  }

  private survey(): void {
    if (this.drawn === this.cut) return;
    this.drawn = this.cut;
    const { n, heights } = this;
    heights.fill(NONE);
    // How bright each pixel is, by the way its floor faces.
    const shades = new Float32Array(n * n);
    this.layFloors(shades);
    const g = this.picture.getContext("2d")!;
    const image = g.createImageData(n, n);
    this.colour(image.data, shades);
    this.raiseWalls(image.data);
    g.putImageData(image, 0, 0);
  }

  /** The corners of a triangle in pixels, and their heights. */
  private corners(t: number): number[][] {
    const { points, corners } = this.level.mesh;
    const { size } = this.level.info;
    return [0, 1, 2].map((k) => {
      const at = corners[t * 3 + k] * 3;
      return [((points[at] + size / 2) / size) * this.n, points[at + 1], ((points[at + 2] + size / 2) / size) * this.n];
    });
  }

  private layFloors(shades: Float32Array): void {
    const { level, n, heights, cut } = this;
    for (let t = 0; t < level.parts.length; t++) {
      if (!(level.parts[t] & Part.Floor)) continue;
      const [[ax, ay, az], [bx, by, bz], [cx, cy, cz]] = this.corners(t);
      if (Math.min(ay, by, cy) > cut) continue;
      const area = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
      if (Math.abs(area) < 1e-6) continue;
      const normal = level.normal(t);
      const shade = 1 - (normal.x + normal.z) * Math.sign(normal.y) * 0.4;
      const span = (...v: number[]) => [Math.max(0, Math.ceil(Math.min(...v) - 0.5)), Math.min(n - 1, Math.floor(Math.max(...v) - 0.5))];
      const [z0, z1] = span(az, bz, cz);
      const [x0, x1] = span(ax, bx, cx);
      for (let z = z0; z <= z1; z++) {
        for (let x = x0; x <= x1; x++) {
          const [px, pz] = [x + 0.5 - ax, z + 0.5 - az];
          const u = (px * (cz - az) - pz * (cx - ax)) / area;
          const v = ((bx - ax) * pz - (bz - az) * px) / area;
          if (u < -1e-3 || v < -1e-3 || u + v > 1.001) continue;
          const y = ay + (by - ay) * u + (cy - ay) * v;
          const i = z * n + x;
          if (y > cut || y <= heights[i]) continue;
          heights[i] = y;
          shades[i] = shade;
        }
      }
    }
  }

  private colour(out: Uint8ClampedArray, shades: Float32Array): void {
    const { n, heights, first, low, high, level: { walk } } = this;
    for (let i = 0; i < heights.length; i++) {
      const y = heights[i];
      if (y === NONE) continue;
      const [x, z] = [Math.floor(((i % n) / n) * walk.n), Math.floor((Math.floor(i / n) / n) * walk.n)];
      const square = z * walk.n + x;
      let open = false;
      for (let k = first[square]; k < first[square + 1]; k++) open ||= Math.abs(walk.heights[k] / 100 - y) < SAME;
      const color = tint((y - low) / (high - low));
      for (let c = 0; c < 3; c++) out[i * 4 + c] = shades[i] * (open ? color[c] : lerp(color[c], GREY, 0.75) * 0.8);
      out[i * 4 + 3] = 255;
    }
  }

  private raiseWalls(out: Uint8ClampedArray): void {
    const { level, n, heights, cut } = this;
    for (let t = 0; t < level.parts.length; t++) {
      if (!(level.parts[t] & Part.Wall) || Math.abs(level.normal(t).y) > LEANING) continue;
      const p = this.corners(t);
      const [bottom, top] = [Math.min(p[0][1], p[1][1], p[2][1]), Math.max(p[0][1], p[1][1], p[2][1])];
      if (bottom > cut) continue;
      // Seen from above it is a line, as long as its longest side.
      const sides = [[p[0], p[1]], [p[1], p[2]], [p[2], p[0]]].map(([a, b]) => ({ a, b, length: Math.hypot(b[0] - a[0], b[2] - a[2]) }));
      const { a, b, length } = sides.reduce((most, s) => (s.length > most.length ? s : most));
      const steps = Math.ceil(length * 1.5);
      for (let s = 0; s <= steps; s++) {
        const at = steps === 0 ? 0 : s / steps;
        const [x, z] = [Math.floor(lerp(a[0], b[0], at)), Math.floor(lerp(a[2], b[2], at))];
        if (x < 0 || z < 0 || x >= n || z >= n) continue;
        const i = z * n + x;
        if (heights[i] !== NONE && (top < heights[i] + LOW || bottom > heights[i] + HIGH)) continue;
        for (let c = 0; c < 3; c++) out[i * 4 + c] = WALL[c];
        out[i * 4 + 3] = 255;
      }
    }
  }
}
