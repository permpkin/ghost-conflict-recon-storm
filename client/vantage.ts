import { type GameMap, raycastWorld, terrainHeight, type WorldHit } from "../shared/map";
import { distance2d, pointAlong, type Vec3 } from "../shared/math";
import { solidsAround } from "../shared/solids";

/** Where a camera stands and which way it looks. */
export interface Vantage extends Vec3 {
  yaw: number;
  pitch: number;
}

/** Metres from the ground to the camera. */
const RISE = 3;
/** Looks a little down, so that more than half of the picture is ground. */
const PITCH = -0.07;
const YAWS = 12;
/** How far around each start to try, in metres. */
const RINGS = [0, 9, 18];
const AROUND = 6;
/** Enemy posts to try besides the two starts. */
const POSTS = 8;
/** Rays across the picture: how far to the side and up they go. */
const ACROSS = [-0.75, -0.5, -0.25, 0, 0.25, 0.5, 0.75];
const UP = [-0.3, -0.12, 0.02, 0.16];
/** Anything closer than this gets in the way of the picture. */
const CLOSE = 6;
/** From this much further on, things look their best. */
const DEPTH = 30;
/** What is this far away still stands out. */
const CLEAR = 60;
/** How far the branches of a tree reach. */
const CROWN = 5;
const UPWARD = { x: 0, y: 1, z: 0 };

/** A spot in the open above the ground with something to look at, for a picture of the map. The same map always gets the same one. */
export function findVantage(map: GameMap): Vantage {
  let best: Vantage | null = null;
  let most = -Infinity;
  for (const spot of eyes(map)) {
    // Under a roof or the ground only counts when nothing else does.
    const covered = raycastWorld(map, spot, UPWARD, 200) ? 100 : 0;
    // Nor behind the leaves of a tree.
    const leaves = solidsAround(map, spot.x, spot.z, CROWN).some((b) => b.kind === "trunk" && distance2d(b, spot) < CROWN) ? 6 : 0;
    if (covered && most > -50) continue;
    for (let i = 0; i < YAWS; i++) {
      const yaw = (i / YAWS) * Math.PI * 2;
      const score = scoreView(map, spot, yaw) - covered - leaves;
      if (score > most) [best, most] = [{ ...spot, yaw, pitch: PITCH }, score];
    }
  }
  return best ?? { x: 0, y: terrainHeight(map, 0, 0) + RISE, z: 0, yaw: 0, pitch: PITCH };
}

/** Places for the camera, above the starts, some of the enemies and what is around them. */
function* eyes(map: GameMap): Generator<Vec3> {
  const every = Math.max(1, Math.ceil(map.guards.length / POSTS));
  const starts = [...map.spawns, ...map.guards.filter((_, i) => i % every === 0), ...map.zones.slice(0, POSTS)];
  const edge = map.size / 2 - 4;
  for (const start of starts) {
    const near = "y" in start ? start.y : undefined;
    for (const ring of RINGS) {
      for (let i = 0; i < (ring === 0 ? 1 : AROUND); i++) {
        const turn = (i / AROUND) * Math.PI * 2;
        const [x, z] = [start.x + Math.cos(turn) * ring, start.z + Math.sin(turn) * ring];
        if (Math.abs(x) > edge || Math.abs(z) > edge) continue;
        if (map.level && !map.level.floorAt(x, z, near)) continue;
        const ground = Math.max(terrainHeight(map, x, z, near), map.water ?? -Infinity);
        const feet = { x, y: ground + 0.3, z };
        const roof = raycastWorld(map, feet, UPWARD, RISE);
        yield { x, y: roof ? feet.y + roof.t * 0.6 : ground + RISE, z };
      }
    }
  }
}

/** Hillsides too, which on levels count as walls where they are steep. */
const isGround = ({ kind, normal }: WorldHit) => kind === "ground" || (normal !== undefined && Math.abs(normal.y) > 0.2);

function scoreView(map: GameMap, eye: Vec3, yaw: number): number {
  const [sin, cos] = [Math.sin(yaw), Math.cos(yaw)];
  let score = 0;
  for (const side of ACROSS) {
    for (const up of UP) {
      const long = Math.hypot(1, side, up);
      const dir = { x: (-sin + cos * side) / long, y: up / long, z: (-cos - sin * side) / long };
      const hit = raycastWorld(map, eye, dir, CLEAR);
      // Sky belongs at the top. Further down it is the end of the world.
      if (!hit) score += up > 0.1 ? 0.9 : up > 0 ? 0.3 : -0.5;
      else if (hit.t < CLOSE) score -= 3;
      else {
        // Things that stand up make a better picture than bare ground, unless they fill it.
        const { y } = pointAlong(eye, dir, hit.t);
        const depth = Math.min(1, (hit.t - CLOSE) / DEPTH);
        score += depth * (isGround(hit) ? 0.4 : 1) * (y > eye.y - 2.5 ? 1 : 0.7);
      }
    }
  }
  return score;
}
