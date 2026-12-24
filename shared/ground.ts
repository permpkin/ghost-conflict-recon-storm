import { type GameMap, MAX_WADE, terrainHeight } from "./map";
import { clamp, type Vec3 } from "./math";

/** However many explosions hit one spot, the ground never sinks further than this. */
export const MAX_DIG = 0.8;

/** [height sample, centimetres below where the ground started] */
export type GroundRow = [number, number];

/**
 * Dents that explosions leave in the terrain. They lower `map.heights` itself, so everything that
 * reads the ground follows them. The server decides the depths, and clients copy them exactly.
 */
export class Ground {
  private readonly dents = new Map<number, { was: number; depth: number }>();

  constructor(private readonly map: GameMap) {
    // Dents belong to this match, so never change the heights of the map it was made from.
    map.heights = map.heights.slice();
  }

  /** `limit` is the deepest a point may end up, in metres. Returns the samples that changed. */
  dig(at: Vec3, radius: number, limit: (x: number, z: number) => number): GroundRow[] {
    const { map } = this;
    // Levels are made of triangles, which can't be dented.
    if (map.level) return [];
    // A blast up on a roof or in the air reaches the ground weakly or not at all.
    const above = Math.max(0, at.y - terrainHeight(map, at.x, at.z));
    const strength = 1 - above / (radius * 0.4);
    if (strength <= 0) return [];
    const n = map.samples;
    const cell = map.size / (n - 1);
    const half = map.size / 2;
    // Wide enough to always reach a few height samples.
    const width = Math.max(1.6 * cell, radius * 0.5);
    const range = (v: number) =>
      [Math.max(1, Math.ceil((v - width + half) / cell)), Math.min(n - 2, Math.floor((v + width + half) / cell))] as const;
    const [x0, x1] = range(at.x);
    const [z0, z1] = range(at.z);
    const rows: GroundRow[] = [];
    for (let iz = z0; iz <= z1; iz++) {
      for (let ix = x0; ix <= x1; ix++) {
        const [x, z] = [ix * cell - half, iz * cell - half];
        const near = 1 - ((x - at.x) ** 2 + (z - at.z) ** 2) / width ** 2;
        if (near <= 0) continue;
        const i = iz * n + ix;
        const { was, depth } = this.dents.get(i) ?? { was: map.heights[i], depth: 0 };
        // Each blast digs less where the ground is already low.
        const wanted = depth + radius * 0.08 * strength * near * near * (1 - depth / MAX_DIG);
        // Never open a hole under water that soldiers couldn't wade out of.
        const wade = map.water === null ? MAX_DIG : was - map.water + MAX_WADE - 0.25;
        const cm = Math.round(clamp(Math.min(wanted, limit(x, z), wade), 0, MAX_DIG) * 100);
        if (cm > Math.round(depth * 100)) rows.push([i, cm]);
      }
    }
    this.apply(rows);
    return rows;
  }

  apply(rows: readonly GroundRow[]): void {
    const { heights } = this.map;
    for (const [i, cm] of rows) {
      if (!(i in heights)) continue;
      const was = this.dents.get(i)?.was ?? heights[i];
      this.dents.set(i, { was, depth: cm / 100 });
      heights[i] = was - cm / 100;
    }
  }

  state(): GroundRow[] {
    return [...this.dents].map(([i, { depth }]) => [i, Math.round(depth * 100)]);
  }

  load(rows: readonly GroundRow[]): void {
    for (const [i, { was }] of this.dents) this.map.heights[i] = was;
    this.dents.clear();
    this.apply(rows);
  }

  /** The part of the map whose surface depends on these samples. */
  areaOf(rows: readonly GroundRow[]): { minX: number; maxX: number; minZ: number; maxZ: number } {
    const n = this.map.samples;
    const cell = this.map.size / (n - 1);
    const xs = rows.map(([i]) => (i % n) * cell - this.map.size / 2);
    const zs = rows.map(([i]) => Math.floor(i / n) * cell - this.map.size / 2);
    return {
      minX: Math.min(...xs) - cell,
      maxX: Math.max(...xs) + cell,
      minZ: Math.min(...zs) - cell,
      maxZ: Math.max(...zs) + cell,
    };
  }
}
