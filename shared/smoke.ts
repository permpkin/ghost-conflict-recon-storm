import { type GameMap, terrainHeight } from "./map";
import { clamp, lerp, seededRandom, type Vec3 } from "./math";
import { windVector } from "./wind";

/**
 * Smoke of explosions. Every browser works out the same clouds from the blast, the wind and the match clock, so
 * what a player sees is what blocks the AI's view, whoever's browser runs it.
 */
export const SMOKE = {
  /** Clouds thrown up at once, and those the crater gives off afterwards, this many seconds apart. */
  burst: 6,
  trail: 12,
  every: 1.3,
  /** Shortest and longest life of a cloud, in seconds. */
  life: [28, 44],
  /** How much of the view a metre of fresh smoke takes. Sight range shrinks by e to the power of the sum. */
  dense: 0.35,
  /** From this sum on, nobody sees through. */
  opaque: 1.6,
  /** Explosions that smoke at the same time. The oldest makes way. */
  most: 16,
} as const;

/** A blast of this radius makes smoke of the usual size. */
const USUAL_RADIUS = 7;
/** Seconds until a cloud has picked up the speed of the wind. */
const PICK_UP = 4;
/** Seconds in which a cloud gets most of its size. */
const SPREAD = 5;
/** The soft rim of a cloud hides nothing. */
const CORE = 0.8;

/** One cloud, as it is at some moment. */
export interface Puff extends Vec3 {
  r: number;
  /** 1 when fresh, down to 0. */
  thick: number;
  /** Share of its life that is over. */
  age: number;
  /** From 0 to 1, to tell clouds apart. */
  seed: number;
}

interface Cloud {
  at: Vec3;
  born: number;
  life: number;
  /** Radius at first and in the end, and metres it climbs. */
  from: number;
  to: number;
  climb: number;
  /** Its own drift on top of the wind, in metres per second. */
  drift: { x: number; z: number };
  pace: number;
  seed: number;
}

/** How far the wind has carried something after so many seconds, in seconds at full speed. */
export const carried = (age: number): number => age - PICK_UP * (1 - Math.exp(-age / PICK_UP));

function cloudsOf(at: Vec3, radius: number, time: number): Cloud[] {
  // Places are the same on every machine, so the clouds are too.
  const random = seededRandom(Math.abs(Math.round(at.x * 100) * 73856093 + Math.round(at.z * 100) * 19349663 + Math.round(time * 30)) % 2147483647);
  const between = (lo: number, hi: number) => lerp(lo, hi, random());
  const size = clamp(radius / USUAL_RADIUS, 0.6, 1.4);
  return Array.from({ length: SMOKE.burst + SMOKE.trail }, (_, i) => {
    const later = i - SMOKE.burst;
    const first = later < 0;
    const [way, out] = [random() * Math.PI * 2, (first ? 1.8 : 0.4) * Math.sqrt(random()) * size];
    return {
      at: { x: at.x + Math.cos(way) * out, y: at.y + 0.6 * size, z: at.z + Math.sin(way) * out },
      born: time + (first ? i * 0.06 : 0.6 + later * SMOKE.every),
      life: between(...SMOKE.life),
      from: (first ? 2.6 : 1.7) * size,
      to: between(7, 10) * (first ? 1 : 0.85) * size,
      climb: (first ? between(1, 10) : between(2, 7)) * size,
      drift: { x: between(-0.3, 0.3), z: between(-0.3, 0.3) },
      pace: between(0.8, 1.05),
      seed: random(),
    };
  });
}

/** All smoke of a round that is still in the air. Times are in seconds on the match clock. */
export class Smoke {
  private plumes: { until: number; clouds: Cloud[] }[] = [];

  add(at: Vec3, radius: number, time: number): void {
    this.plumes = this.plumes.filter((p) => p.until > time).slice(1 - SMOKE.most);
    const clouds = cloudsOf(at, radius, time);
    this.plumes.push({ until: Math.max(...clouds.map((c) => c.born + c.life)), clouds });
  }

  clear(): void {
    this.plumes = [];
  }

  puffs(map: GameMap, time: number): Puff[] {
    const wind = windVector(map.wind);
    // Strong wind keeps smoke down.
    const lift = 1 / (1 + map.wind.speed / 8);
    const out: Puff[] = [];
    for (const { clouds, until } of this.plumes) {
      if (time >= until) continue;
      for (const c of clouds) {
        const age = time - c.born;
        if (age < 0 || age >= c.life) continue;
        const gone = carried(age);
        const x = c.at.x + (wind.x * c.pace + c.drift.x) * gone;
        const z = c.at.z + (wind.z * c.pace + c.drift.z) * gone;
        const r = lerp(c.from, c.to, 1 - Math.exp(-age / SPREAD));
        const y = c.at.y + c.climb * lift * (1 - Math.exp(-age / 6));
        const share = age / c.life;
        // It flows over rising ground.
        out.push({ x, y: Math.max(y, terrainHeight(map, x, z, y) + r * 0.35), z, r, thick: Math.min(1, age / 0.4) * (1 - share) ** 0.9, age: share, seed: c.seed });
      }
    }
    return out;
  }
}

/** How much smoke is in the way between two points. Sight range shrinks by e to the power of this. */
export function smokeBetween(puffs: readonly Puff[], from: Vec3, to: Vec3): number {
  const [dx, dy, dz] = [to.x - from.x, to.y - from.y, to.z - from.z];
  const length = Math.hypot(dx, dy, dz);
  if (length < 0.01) return 0;
  let sum = 0;
  for (const p of puffs) {
    const [px, py, pz] = [p.x - from.x, p.y - from.y, p.z - from.z];
    const along = (px * dx + py * dy + pz * dz) / length;
    const half2 = (p.r * CORE) ** 2 - (px * px + py * py + pz * pz - along * along);
    if (half2 <= 0) continue;
    const half = Math.sqrt(half2);
    // Only the part between the two counts, for people who stand in it.
    sum += Math.max(0, Math.min(length, along + half) - Math.max(0, along - half)) * p.thick;
  }
  return sum * SMOKE.dense;
}
