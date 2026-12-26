import { type GameMap, hasLineOfSight } from "../shared/map";
import { distance2d } from "../shared/math";
import { type Puff, SMOKE, smokeBetween } from "../shared/smoke";
import { eyeHeight, Life } from "../shared/soldier";
import type { SoldierState } from "./soldier-view";
import type { CarState } from "./vehicle-view";

/** How far the squad spots enemies in clear air, and how often that is worked out, in seconds. */
const SPOT_RANGE = 130;
const SPOT_EVERY = 0.25;
/** An enemy stays in view this long after the last look at them, in seconds, so that nobody flickers behind a tree. */
const KEEP = 1;

/** Which enemies somebody on the squad has in view, for views from above, which could show all of them. */
export class Spotter {
  /** Seconds each enemy stays in view for. */
  private readonly seen = new Map<number, number>();
  private wait = 0;

  reset(): void {
    this.seen.clear();
    this.wait = 0;
  }

  /** `states` has to be as the server sent it, without anyone hidden by what this found out before. */
  update(dt: number, map: GameMap, squad: readonly number[], foes: readonly number[], states: readonly SoldierState[], smoke: readonly Puff[] = []): void {
    for (const [id, left] of this.seen) {
      if (left > dt && states[id] && !states[id].hidden) this.seen.set(id, left - dt);
      else this.seen.delete(id);
    }
    this.wait -= dt;
    if (this.wait > 0) return;
    this.wait = SPOT_EVERY;
    const eyes = squad.flatMap((id) => (states[id]?.life === Life.Active ? [states[id]] : []));
    const height = (s: SoldierState, share: number) => ({ x: s.x, y: s.y + eyeHeight(s.stance) * share, z: s.z });
    for (const id of foes) {
      const o = states[id];
      if (!o || o.hidden || o.life !== Life.Active) continue;
      if (eyes.some((s) => distance2d(s, o) < SPOT_RANGE * map.sight && hasLineOfSight(map, height(s, 1), height(o, 0.8)) && smokeBetween(smoke, height(s, 1), height(o, 0.8)) < SMOKE.opaque)) this.seen.set(id, KEEP);
    }
  }

  get spotted(): number[] {
    return [...this.seen.keys()];
  }

  has(id: number): boolean {
    return this.seen.has(id);
  }

  /** Whether a vehicle has enemies in it and none of them is in view. */
  misses(car: CarState, isFoe: (id: number) => boolean): boolean {
    const crew = car.seats.filter((id) => id !== null && isFoe(id));
    return crew.length > 0 && crew.every((id) => !this.has(id!));
  }
}
