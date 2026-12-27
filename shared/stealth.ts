import { climateOf } from "./conditions";
import { inTorchlight, lampLight } from "./lamps";
import { type Foliage, type GameMap, hasLineOfSight, terrainHeight, waterDepth } from "./map";
import { daylight, isDark, sunDirection } from "./sun";
import { clamp, lerp, type Vec3 } from "./math";
import { FOOTFALL, surfaceAt } from "./surface";
import { type Body, Stance, type StanceId } from "./soldier";

/** Everything that decides how easy people are to see and hear. Distances in metres, speeds in metres per second. */
export const STEALTH = {
  /** Up to this speed someone counts as creeping. */
  creep: 1.3,
  /** Foliage hides nobody from an enemy this close. */
  reveal: 3,
  /** Shooting gives a position away for this many seconds. */
  flash: 1.5,
  /** Share of normal sight range left in total darkness. */
  dark: 0.3,
  /** How much the middle of a lamp's beam brightens someone. */
  lamp: 0.75,
  stance: [1, 0.75, 0.45],
  still: 0.55,
  creeping: 0.65,
  crouchWalk: 0.85,
  sprint: 1.25,
  /** Footsteps carry this far times speed squared: 0.5 m creeping, 12 m walking, 28 m sprinting. */
  steps: 0.68,
  /** Wading and pushing through leaves are louder. */
  wading: 1.5,
  rustle: 1.3,
  /** Per metre per second of falling speed. */
  landing: 4,
  hardLanding: 3.5,
  engine: 22,
  engineSpeed: 2,
  breaking: 28,
  explosion: 90,
} as const;

/** Lowest foliage that covers someone, by stance. Nothing hides a standing soldier. */
const COVERS = [Infinity, 1.1, 0.4] as const;

type Spot = Pick<Vec3, "x" | "z"> & { y?: number };

const CROWNS = {
  pine: { up: 0.62, wide: 0.24 },
  cypress: { up: 0.75, wide: 0.28 },
  oak: { up: 1, wide: 0.34 },
  palm: { up: 1, wide: 0.4 },
} as const;

/** How well lit a place is, from 0 to 1: sun or moon behind clouds, shadows of solids and trees, roofs overhead, and lamps. */
export function lightAt(map: GameMap, at: Vec3): number {
  const day = daylight(map.hour);
  const dir = sunDirection(map.hour);
  const reach = 60;
  const toward = (d: Vec3, far: number): Vec3 => ({ x: at.x + d.x * far, y: at.y + d.y * far, z: at.z + d.z * far });
  const shaded = underCrown(map, at, dir) || !hasLineOfSight(map, at, toward(dir, reach));
  const roofed = !hasLineOfSight(map, at, toward({ x: 0, y: 1, z: 0 }, 12));
  return clamp(fromSky(day) * (roofed ? 0.55 : 1) + (shaded ? 0 : fromSun(map, day)) + lampLight(map, at) * STEALTH.lamp, 0, 1);
}

const fromSky = (day: number) => lerp(0.12, 0.5, day);
const fromSun = (map: GameMap, day: number) => lerp(0.2, 0.5, day) * climateOf(map).sun;

/** The same out in the open, away from any shade or lamp. */
export function openLight(map: GameMap): number {
  const day = daylight(map.hour);
  return fromSky(day) + fromSun(map, day);
}

function underCrown(map: GameMap, at: Vec3, dir: Vec3): boolean {
  return map.boxes.some((b) => {
    const crown = b.kind === "trunk" && b.look && b.look in CROWNS ? CROWNS[b.look as keyof typeof CROWNS] : null;
    const height = b.hy * 2;
    // A stump has lost its crown.
    if (!crown || height < 3) return false;
    const [dx, dy, dz] = [b.x - at.x, b.y - b.hy + height * crown.up - at.y, b.z - at.z];
    const along = dx * dir.x + dy * dir.y + dz * dir.z;
    const miss = dx * dx + dy * dy + dz * dz - along * along;
    return along > 0 && miss < (height * crown.wide) ** 2;
  });
}

const within = (f: Foliage, x: number, z: number, margin = 0) =>
  ((x - f.x) / Math.max(0.1, f.rx - margin)) ** 2 + ((z - f.z) / Math.max(0.1, f.rz - margin)) ** 2 < 1;

/** Whether foliage grows on the floor that somebody is on. */
const isLevelWith = (f: Foliage, y: number | undefined) => f.y === undefined || y === undefined || Math.abs(f.y - y) < 1.5;

/** Foliage around someone that is tall enough for their stance. */
export const inFoliage = (map: GameMap, { x, y, z }: Spot, stance: StanceId): boolean =>
  map.foliage.some((f) => f.h >= COVERS[stance] && within(f, x, z, 0.2) && isLevelWith(f, y));

/**
 * Fully hidden by foliage from everyone further away than `STEALTH.reveal`. The server uses this too, so in
 * versus nobody's client is told where a hidden player is.
 */
export const isHidden = (map: GameMap, at: Spot, stance: StanceId, speed: number, flashed: boolean): boolean =>
  !flashed && speed <= STEALTH.creep && inFoliage(map, at, stance);

/** Metres of foliage that a straight look passes through. */
export function foliageBetween(map: GameMap, from: Vec3, to: Vec3): number {
  const [dx, dy, dz] = [to.x - from.x, to.y - from.y, to.z - from.z];
  const length = Math.hypot(dx, dy, dz);
  const flat = dx * dx + dz * dz || 1e-9;
  let total = 0;
  for (const f of map.foliage) {
    const nearest = clamp(((f.x - from.x) * dx + (f.z - from.z) * dz) / flat, 0, 1);
    if (Math.hypot(from.x + dx * nearest - f.x, from.z + dz * nearest - f.z) > Math.max(f.rx, f.rz)) continue;
    const step = 0.5 / Math.max(0.5, length);
    const reach = (Math.max(f.rx, f.rz) * 2) / Math.sqrt(flat);
    for (let t = Math.max(0, nearest - reach); t < Math.min(1, nearest + reach); t += step) {
      const [x, z] = [from.x + dx * t, from.z + dz * t];
      const y = from.y + dy * t;
      if (within(f, x, z) && y < (f.y ?? terrainHeight(map, x, z)) + f.h && y > (f.y ?? -Infinity) - 0.5) total += 0.5;
    }
  }
  return total;
}

/** Share of an enemy's sight range at which someone starts to stand out, from about 0.08 to 1.25. */
export function visibility(light: number, stance: StanceId, speed: number, flashed: boolean): number {
  if (flashed) return STEALTH.sprint;
  const motion =
    speed < 0.25 ? STEALTH.still : speed <= STEALTH.creep ? STEALTH.creeping : speed < 2.7 ? STEALTH.crouchWalk : speed < 4.8 ? 1 : STEALTH.sprint;
  return lerp(STEALTH.dark, 1, light) * STEALTH.stance[stance] * motion;
}

/**
 * The same for someone in a place on the map. A torch gives its holder away in the dark, however low they are.
 */
export function standsOut(map: GameMap, at: Vec3, s: { stance: StanceId; speed: number; flashed: boolean; torch: boolean }): number {
  const seen = visibility(lightAt(map, at), s.stance, s.speed, s.flashed);
  return s.torch && isDark(map) ? Math.max(1, seen) : seen;
}

/** The least that someone in the beam of the viewer's torch stands out. */
export const underTorch = (map: GameMap, viewer: Vec3 & { yaw: number; torch: boolean }, o: Vec3 & { stance: StanceId; speed: number }): number =>
  viewer.torch && isDark(map) && inTorchlight(viewer, o) ? visibility(0.9, o.stance, o.speed, false) : 0;

/** How far someone's movement can be heard. */
export function footNoise(map: GameMap, { x, y, z, vx, vz, stance }: Spot & Pick<Body, "vx" | "vz" | "stance">): number {
  const speed = Math.hypot(vx, vz);
  if (speed < 0.2) return 0;
  const wet = waterDepth(map, x, z) > 0.15 ? STEALTH.wading : 1;
  const leaves = map.foliage.some((f) => within(f, x, z) && isLevelWith(f, y)) ? STEALTH.rustle : 1;
  const surface = surfaceAt(map, x, z, y);
  const underfoot = (surface && FOOTFALL[surface]) ?? 1;
  return STEALTH.steps * speed * speed * wet * leaves * underfoot * (stance === Stance.Prone ? 0.8 : 1);
}
