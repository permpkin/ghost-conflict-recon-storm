import { Grip, handsNeeded } from "./hold";
import { type GameMap, hasLineOfSight, standingHeight } from "./map";
import { angleDelta, distance2d, headingTo, type Vec3 } from "./math";
import { type Body, Button, has, type Input, Life, type LifeId, Stance } from "./soldier";
import { inFoliage } from "./stealth";

/** Everything that decides how bodies are dragged. Distances in metres. */
export const HAUL = {
  /** How close to get to a body, and how far to the side of where someone looks it may lie. */
  reach: 1.9,
  aside: 1.2,
  /** How far behind whoever drags it a body lies. */
  gap: 0.95,
  /** Most it closes up in a tick, so that it doesn't jump when somebody takes hold from further off. */
  ease: 0.1,
  /** How far teammates look for somewhere to hide one. */
  search: 45,
} as const;

type Stander = Pick<Body, "x" | "y" | "z" | "yaw">;

/** Whether someone could take hold of a body that lies there. */
export function canReachBody(map: GameMap, me: Stander, lies: Vec3): boolean {
  const gap = distance2d(me, lies);
  if (gap > HAUL.reach || Math.abs(me.y - lies.y) > 0.8) return false;
  if (gap > 0.4 && Math.abs(angleDelta(me.yaw, headingTo(me, lies))) > HAUL.aside) return false;
  return hasLineOfSight(map, { x: me.x, y: me.y + 0.7, z: me.z }, { x: lies.x, y: lies.y + 0.4, z: lies.z });
}

/** The body slides along behind whoever drags it. */
export function pullBody(map: GameMap, by: Vec3, body: Vec3): void {
  const gap = distance2d(by, body);
  if (gap <= HAUL.gap) return;
  const share = Math.max(HAUL.gap, gap - HAUL.ease) / gap;
  const x = by.x + (body.x - by.x) * share;
  const z = by.z + (body.z - by.z) * share;
  Object.assign(body, { x, y: standingHeight(map, x, z, by.y), z });
}

/** Whether a body that lies there is only seen from right beside it. */
export const isTuckedAway = (map: GameMap, lies: Vec3): boolean => inFoliage(map, lies, Stance.Prone);

const WAYS = Array.from({ length: 8 }, (_, i) => (i * Math.PI) / 4);

/** Walls that would hide something low, out of the eight ways to look. */
const shelter = (map: GameMap, x: number, y: number, z: number): number =>
  WAYS.filter((a) => !hasLineOfSight(map, { x, y: y + 0.5, z }, { x: x + Math.sin(a) * 6, y: y + 0.5, z: z + Math.cos(a) * 6 })).length;

/** Where to drag a body to: the nearest foliage that hides it, or else the most sheltered place close by. */
export function hidingSpot(map: GameMap, isOpen: (x: number, z: number) => boolean, lies: Vec3): Vec3 | null {
  const at = (x: number, z: number): Vec3 => ({ x, y: standingHeight(map, x, z, lies.y), z });
  let best: Vec3 | null = null;
  let least: number = HAUL.search;
  for (const f of map.foliage) {
    const far = distance2d(f, lies);
    if (far >= least) continue;
    // Walk past the middle, because the body trails behind.
    const way = far > 0.1 ? headingTo(lies, f) : 0;
    const spot = at(f.x - Math.sin(way) * HAUL.gap, f.z - Math.cos(way) * HAUL.gap);
    if (!isOpen(spot.x, spot.z) || !isTuckedAway(map, at(f.x, f.z))) continue;
    [best, least] = [spot, far];
  }
  if (best) return best;
  let most = 0;
  for (const radius of [4, 8, 14]) {
    for (const way of WAYS) {
      const spot = at(lies.x - Math.sin(way) * radius, lies.z - Math.cos(way) * radius);
      if (!isOpen(spot.x, spot.z)) continue;
      const worth = shelter(map, spot.x, spot.y, spot.z) - radius / 14;
      if (best && worth <= most) continue;
      [best, most] = [spot, worth];
    }
  }
  return best;
}

interface Person {
  id: number;
  life: LifeId;
  gone?: boolean;
  body: Body;
}

interface Load<P extends Person> {
  by: P;
  body: P;
  /** Buttons that were down a tick ago. */
  buttons: number;
  /** Tick at which a teammate gives up on getting it there. */
  until: number;
}

/** Who drags which body. Only the server has one of these. */
export class Hauls<P extends Person> {
  private loads: Load<P>[] = [];

  constructor(private readonly map: GameMap) {}

  of(id: number): Load<P> | undefined {
    return this.loads.find((l) => l.by.id === id);
  }

  isDragged(id: number): boolean {
    return this.loads.some((l) => l.body.id === id);
  }

  get all(): readonly Load<P>[] {
    return this.loads;
  }

  take(by: P, body: P, buttons: number, until: number): void {
    by.body.hold = Grip.Hauling;
    body.body.hold = Grip.Held;
    this.loads.push({ by, body, buttons, until });
  }

  /** Whether this input means letting go: the button to take hold again, or one that needs both hands. */
  letsGo(load: Load<P>, { buttons }: Input): boolean {
    const pressed = buttons & ~load.buttons;
    load.buttons = buttons;
    // Players have one key for both. Alone, Use means helping someone.
    return has(pressed, Button.Ride | handsNeeded()) || (has(buttons, Button.Use) && !has(buttons, Button.Ride));
  }

  drop(id: number): void {
    const load = this.of(id);
    if (!load) return;
    this.loads = this.loads.filter((l) => l !== load);
    load.by.body.hold = load.body.body.hold = Grip.None;
  }

  /** Whoever goes down or is knocked off their feet lets go. The body is gone when somebody new took the place. */
  step(): void {
    for (const { by, body } of [...this.loads]) {
      if (by.life !== Life.Active || by.body.knock > 0 || body.life !== Life.Dead || body.gone) this.drop(by.id);
      else pullBody(this.map, by.body, body.body);
    }
  }
}
