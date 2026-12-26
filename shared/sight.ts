import { type GameMap, hasLineOfSight, isBehindHill } from "./map";
import { aimDirection, distance2d, type Vec3 } from "./math";
import type { Team } from "./protocol";
import { STEALTH } from "./stealth";
import { type Body, bodyPoints, eyePosition, Life, type LifeId, sightOrigin, TICK_RATE } from "./soldier";

interface Watcher {
  id: number;
  team: Team;
  life: LifeId;
  controller: number;
  body: Body;
}

/** An enemy stays visible this long after dropping out of view, so nobody flickers at the edge of cover. */
const KEEP_TICKS = 1.2 * TICK_RATE;
/** How often each enemy is checked again. */
const CHECK_TICKS = 6;
/** Seconds to look ahead, so someone rounding a corner is known before they are on screen. */
const LEAD = 0.35;
/** Distance of the third-person camera behind the shoulder. */
const CAMERA_BACK = 2.5;

/**
 * Which enemies each side can see. The server leaves everyone else out of that side's snapshots,
 * so a modified client has no hidden positions to show. It errs on the generous side.
 */
export class Sightings {
  private lastSeen: [Map<number, number>, Map<number, number>] = [new Map(), new Map()];

  /** `hidden` tells who is hiding in foliage. */
  constructor(
    private readonly map: GameMap,
    private readonly hidden: (id: number) => boolean,
  ) {}

  reset(): void {
    this.lastSeen = [new Map(), new Map()];
  }

  sees(team: Team, enemy: number, tick: number): boolean {
    const at = this.lastSeen[team].get(enemy);
    return at !== undefined && tick - at <= KEEP_TICKS;
  }

  update(soldiers: readonly Watcher[], tick: number): void {
    for (const s of soldiers) {
      // Spread the work over ticks.
      if ((tick + s.id) % CHECK_TICKS !== 0 || s.life !== Life.Active) continue;
      const team: Team = s.team === 0 ? 1 : 0;
      if (this.inView(soldiers.filter((w) => w.team === team), s)) this.lastSeen[team].set(s.id, tick);
    }
  }

  /** Whether any of these soldiers could have this enemy on screen right now. */
  inView(watchers: readonly Watcher[], s: Watcher): boolean {
    const targets = targetPoints(s.body);
    const hidden = this.hidden(s.id);
    return watchers.some(
      (w) => w.life !== Life.Dead && (!hidden || distance2d(w.body, s.body) <= STEALTH.reveal) && this.watches(w, targets),
    );
  }

  private watches(w: Watcher, targets: Vec3[]): boolean {
    // Most far-off enemies are behind a rise. One ray well above both heads settles that for all the others.
    const over = (p: Vec3) => ({ ...p, y: p.y + 1.5 });
    if (isBehindHill(this.map, over(eyePosition(w.body)), over(targets[0]))) return false;
    const { level } = this.map;
    if (level && distance2d(w.body, targets[0]) > level.info.fog.far) return false;
    return this.viewPoints(w).some((from) => targets.some((to) => hasLineOfSight(this.map, from, to)));
  }

  private viewPoints(w: Watcher): Vec3[] {
    const eye = eyePosition(w.body);
    if (w.controller === 0) return [eye, ahead(eye, w.body)];
    const points = [ahead(eye, w.body)];
    // People look through a camera behind either shoulder, which sees round corners.
    const { x, y, z } = aimDirection(w.body.yaw, w.body.pitch);
    for (const side of [1, -1]) {
      const shoulder = sightOrigin(this.map, w.body, side);
      points.push(shoulder, {
        x: shoulder.x - x * CAMERA_BACK,
        y: shoulder.y - y * CAMERA_BACK,
        z: shoulder.z - z * CAMERA_BACK,
      });
    }
    return points;
  }
}

const ahead = (p: Vec3, b: Body): Vec3 => ({ x: p.x + b.vx * LEAD, y: p.y, z: p.z + b.vz * LEAD });

function targetPoints(b: Body): Vec3[] {
  const { head } = bodyPoints(b);
  return [head, { x: b.x, y: b.y + 0.5, z: b.z }, ahead(head, b)];
}
