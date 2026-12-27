import { type GameMap, hasLineOfSight } from "./map";
import { type JobRow, round } from "./protocol";
import { TICK_RATE } from "./soldier";

/**
 * What the server has one enemy do. The AI host carries it out, and everyone draws the gestures that go with it.
 * In a fight: `order` waves someone forward, and `up` leaves cover for the enemy. After it: `look` goes to where the
 * enemy was last known to be, `sweep` checks a place around that, and `report` radios in that nobody was found.
 * With nothing going on: `tell` points out an errand to `other`, who listens (`heed`), and `relieve`, `fetch`, `drive`,
 * `drag` are errands. `rage` shouts at a driver. `chat`, `smoke` and `doze` pass the time, and `wake` ends a nap.
 * When something is wrong: `inspect` looks at a body, `call` asks every post to answer the radio, and `check` goes to one that doesn't.
 * When the alarm spreads: `send` has `other` fetch help, who runs to the next unit (`run`), and `flank` takes a vehicle round the player.
 */
export const JOBS = ["order", "up", "look", "sweep", "report", "tell", "heed", "relieve", "fetch", "drive", "drag", "rage", "chat", "smoke", "doze", "wake", "inspect", "check", "call", "send", "run", "flank"] as const;
export type JobKind = (typeof JOBS)[number];

export interface Place {
  x: number;
  y?: number;
  z: number;
}

export interface Job extends Place {
  kind: JobKind;
  /** 0 on the way there. 1 once they are at it: standing there, or bringing something back to the place. */
  stage: 0 | 1;
  /** The soldier, vehicle, body or box it is about. */
  other: number | null;
  /** Tick it ends at, finished or not. */
  until: number;
}

export const jobRow = (map: GameMap, id: number, { kind, stage, x, y, z, other }: Job): JobRow => [
  id, JOBS.indexOf(kind), stage, round(x, 1), round(z, 1), map.level && y !== undefined ? round(y, 1) : null, other,
];

export const ticks = (seconds: number): number => Math.round(seconds * TICK_RATE);

/** Time to walk somewhere with detours. */
export const walkTicks = (distance: number, pace = 0.7): number => ticks(15 + distance / pace);

const TURNS = [0, 0.6, -0.6, 1.2, -1.2, 2, -2, 3];

/** Open ground in about this direction from a place, on the same floor and not behind a wall. */
export function findSpot(map: GameMap, isOpen: (x: number, z: number) => boolean, from: Place, way: number, radius: number): Place | null {
  for (const share of [1, 0.65, 0.35]) {
    for (const turn of TURNS) {
      const x = from.x - Math.sin(way + turn) * radius * share;
      const z = from.z - Math.cos(way + turn) * radius * share;
      if (!isOpen(x, z)) continue;
      if (!map.level) return { x, z };
      const y = map.level.placeAt(x, z, from.y);
      if (y !== null && hasLineOfSight(map, { x: from.x, y: (from.y ?? y) + 1.2, z: from.z }, { x, y: y + 1.2, z })) return { x, y, z };
    }
  }
  return null;
}
