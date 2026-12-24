import { Level, type LevelInfo, Part } from "../shared/level";
import type { Spawn } from "../shared/map";
import { surfaceId } from "../shared/surface";
import { CELL, packWalk, Reach } from "../tools/ghost-recon/walk";

type Corner = [x: number, y: number, z: number];

/** Collects flat four-sided pieces of a level. */
class Pieces {
  private readonly points: number[] = [];
  private readonly corners: number[] = [];
  private readonly parts: number[] = [];

  add(part: number, ...[a, b, c, d]: [Corner, Corner, Corner, Corner]): this {
    const at = this.points.length / 3;
    this.points.push(...a, ...b, ...c, ...d);
    this.corners.push(at, at + 1, at + 2, at, at + 2, at + 3);
    this.parts.push(part, part);
    return this;
  }

  /** An upright wall along the ground from one spot to another. */
  wall(x0: number, z0: number, x1: number, z1: number, low: number, high: number, part = Part.Wall | Part.Shot): this {
    return this.add(part, [x0, low, z0], [x1, low, z1], [x1, high, z1], [x0, high, z0]);
  }

  /** A level floor or ceiling. */
  flat(x0: number, x1: number, z0: number, z1: number, y: number, part = Part.Floor | Part.Shot): this {
    return this.add(part, [x0, y, z0], [x0, y, z1], [x1, y, z1], [x1, y, z0]);
  }

  level(more: Partial<LevelInfo> = {}, size = 80): Level {
    const spawn: Spawn = { x: 0, y: 0, z: 20, yaw: 0 };
    const info: LevelInfo = {
      name: "Tunnel", hour: 12, sight: 1, size, fog: { color: 0x888888, near: 20, far: 150 }, spawns: [spawn, { x: 0, y: 0, z: -20, yaw: Math.PI }],
      guards: [], routes: [], entries: [], foliage: [], boxes: [], covers: [], points: this.points.length / 3, triangles: this.parts.length,
      walk: { n: 0, cell: CELL, places: 0 }, ...more,
    };
    const make = (walk: Level["walk"], places: number) => new Level(
      "gr-test", { ...info, walk: { n: walk.n, cell: CELL, places } }, Float32Array.from(this.points), Uint32Array.from(this.corners),
      Uint8Array.from(this.parts), new Uint8Array(this.parts.length).fill(surfaceId("rock")), walk,
    );
    const bare = make({ n: 0, cell: CELL, counts: new Uint8Array(), heights: new Int16Array() }, 0);
    const walk = packWalk(new Reach(bare, info.boxes, [{ x: spawn.x, y: spawn.y!, z: spawn.z }]).places, size);
    return make(walk, walk.heights.length);
  }
}

/**
 * Two yards with a hill between them. A tunnel leads through the hill, a ramp up over it, right above the tunnel, and
 * a low wall crosses the first yard at an angle.
 */
export const tunnelPieces = () =>
  new Pieces()
    // Yards, 30 m wide.
    .flat(-15, 15, 10, 34, 0).flat(-15, 15, -34, -10, 0)
    // The tunnel: 3 m wide, 2.6 m high.
    .flat(-1.5, 1.5, -10, 10, 0)
    .wall(-1.5, -10, -1.5, 10, 0, 2.6).wall(1.5, 10, 1.5, -10, 0, 2.6).flat(-1.5, 1.5, -10, 10, 2.6, Part.Wall | Part.Shot)
    // The hill top, and its front and back.
    .flat(-15, 15, -10, 10, 4)
    .wall(-15, 10, -1.5, 10, 0, 4).wall(1.5, 10, 11, 10, 0, 4).wall(-1.5, 10, 1.5, 10, 2.6, 4)
    .wall(-15, -10, -1.5, -10, 0, 4).wall(1.5, -10, 15, -10, 0, 4).wall(-1.5, -10, 1.5, -10, 2.6, 4)
    // The ramp.
    .add(Part.Floor | Part.Shot, [11, 0.02, 20], [15, 0.02, 20], [15, 4, 10], [11, 4, 10])
    .wall(11, 20, 11, 10, 0, 4)
    // All around.
    .wall(-15, -34, -15, 34, 0, 8).wall(15, -34, 15, 34, 0, 8).wall(-15, 34, 15, 34, 0, 8).wall(-15, -34, 15, -34, 0, 8)
    // The low wall, 0.3 m thick.
    .wall(-10, 24, -4, 28, 0, 1).wall(-10.17, 24.25, -4.17, 28.25, 0, 1)
    .add(Part.Wall | Part.Shot, [-10, 1, 24], [-4, 1, 28], [-4.17, 1, 28.25], [-10.17, 1, 24.25]);
