import { Dive } from "./dive";
import { knockDown, stepImpact } from "./impact";
import { type GameMap, hasLineOfSight, raycastWorld, standingHeight } from "./map";
import { angleDelta, clamp, distance2d, headingTo, type Vec3 } from "./math";
import { type Body, BODY_RADIUS, Button, DT, has, type Input, Life, type LifeId, Stance } from "./soldier";

/** Part someone has in a hold: an arm round somebody's neck, the neck, or a hand on a dead body. Bodies being dragged are held too. */
export const Grip = { None: 0, Holding: 1, Held: 2, Hauling: 3 } as const;
export type GripId = 0 | 1 | 2 | 3;

/** Everything that decides how holds work. Distances in metres, times in seconds. */
export const HOLD = {
  /** How close to get, and how far round toward the back, in radians from where they look. */
  reach: 1.4,
  behind: 1.9,
  /** Whoever is grabbed may have walked on a little since the player saw them. */
  lagReach: 0.4,
  /** How far in front of the holder their prisoner stands. */
  gap: 0.42,
  /** Share of walking speed. */
  pace: 0.45,
  /** To kill quietly, and for people and their squad mates in versus to get loose. */
  choke: 1.5,
  struggle: 5,
} as const;

const CHEST = 1.2;
/** Room a prisoner needs in front of a wall. */
const CLEARANCE = 0.3;

type Stander = Pick<Body, "x" | "y" | "z" | "yaw">;

/** Whether someone stands right behind `prey` and faces them, with nothing in between. */
export function isBehind(map: GameMap, me: Stander, prey: Stander, reach: number = HOLD.reach): boolean {
  if (distance2d(me, prey) > reach || Math.abs(me.y - prey.y) > 0.8) return false;
  if (Math.abs(angleDelta(prey.yaw, headingTo(prey, me))) < HOLD.behind || Math.abs(angleDelta(me.yaw, headingTo(me, prey))) > 1) return false;
  return hasLineOfSight(map, { ...me, y: me.y + CHEST }, { ...prey, y: prey.y + CHEST });
}

/** One arm is round a neck and the other has the pistol. */
export function holderInput(input: Input): Input {
  const free = Button.Fire | Button.Aim | Button.Reload | Button.Use | Button.LeftShoulder;
  return { ...input, stance: Stance.Stand, buttons: (input.buttons & free) | Button.Sidearm };
}

/** Most metres per second with a body in tow. */
export const HAUL_SPEED = 1.9;

/** Buttons that need both hands, so pressing any of them lets go of a body. */
export const handsNeeded = (): number => Button.Fire | Button.Aim | Button.Reload | Button.Throw;

/** Bent over with one hand on a body. */
export const haulerInput = (input: Input): Input => ({
  ...input,
  stance: input.stance === Stance.Prone ? Stance.Crouch : input.stance,
  buttons: input.buttons & ~(handsNeeded() | Button.Sprint | Button.Cover | Button.Vault),
});

/** Distance to a wall, up to `max`, in front of someone or behind them. */
function roomToward(map: GameMap, b: Stander, way: 1 | -1, max: number): number {
  const dir = { x: -Math.sin(b.yaw) * way, y: 0, z: -Math.cos(b.yaw) * way };
  return raycastWorld(map, { x: b.x, y: b.y + CHEST, z: b.z }, dir, max)?.t ?? max;
}

/** Back off from walls far enough that the prisoner fits in between. */
export function keepRoom(map: GameMap, b: Body): void {
  const wanted = HOLD.gap + CLEARANCE;
  const short = wanted - roomToward(map, b, 1, wanted);
  if (short <= 0) return;
  const step = Math.min(short, roomToward(map, b, -1, short + BODY_RADIUS) - BODY_RADIUS);
  if (step <= 0) return;
  const [x, z] = [b.x + Math.sin(b.yaw) * step, b.z + Math.cos(b.yaw) * step];
  if (Math.abs(standingHeight(map, x, z, b.y) - b.y) < 0.5) [b.x, b.z] = [x, z];
}

/** Where a prisoner stands. */
export function prisonerSpot(map: GameMap, holder: Stander): Vec3 {
  const wanted = HOLD.gap + CLEARANCE;
  const gap = clamp(roomToward(map, holder, 1, wanted) - CLEARANCE, 0.05, HOLD.gap);
  const x = holder.x - Math.sin(holder.yaw) * gap;
  const z = holder.z - Math.cos(holder.yaw) * gap;
  const y = standingHeight(map, x, z, holder.y);
  return { x, y: Math.abs(y - holder.y) < 0.5 ? y : holder.y, z };
}

interface Person {
  id: number;
  life: LifeId;
  body: Body;
  useProgress: number;
}

export interface Pair<P extends Person> {
  holder: P;
  prisoner: P;
  /** The key that grabbed them was let go, so pressing it again means something. */
  ready: boolean;
  /** The pistol has been chosen since, so putting it away lets them go. */
  armed: boolean;
  /** Told to kill the prisoner. */
  finish: boolean;
}

/** Who holds whom. Only the server has one of these. */
export class Holds<P extends Person> {
  private pairs: Pair<P>[] = [];

  constructor(
    private readonly map: GameMap,
    private readonly on: {
      /** Choked to death. */
      killed(prisoner: P, by: P): void;
      /** Alive and loose again. */
      freed(prisoner: P, from: P): void;
    },
  ) {}

  byHolder(id: number): Pair<P> | undefined {
    return this.pairs.find((p) => p.holder.id === id);
  }

  byPrisoner(id: number): Pair<P> | undefined {
    return this.pairs.find((p) => p.prisoner.id === id);
  }

  involves(id: number): boolean {
    return this.pairs.some((p) => p.holder.id === id || p.prisoner.id === id);
  }

  /** What snapshots say: one more than the prisoner's id, the same below zero for the holder's, or 0. */
  row(id: number): number {
    const pair = this.pairs.find((p) => p.holder.id === id || p.prisoner.id === id);
    if (!pair) return 0;
    return pair.holder.id === id ? pair.prisoner.id + 1 : -(pair.holder.id + 1);
  }

  grab(holder: P, prisoner: P): void {
    holder.body.hold = Grip.Holding;
    holder.useProgress = prisoner.useProgress = 0;
    Object.assign(prisoner.body, {
      hold: Grip.Held, stance: Stance.Stand, lean: 0, windup: 0, reloading: 0, cover: 0, peek: 0, rise: 0, coverX: 0, coverZ: 0,
      buttons: prisoner.body.buttons & (Button.Sidearm | Button.LeftShoulder),
    });
    this.pairs.push({ holder, prisoner, ready: false, armed: false, finish: false });
    this.follow(this.pairs.at(-1)!);
  }

  /** The holder's side of it for one tick. Returns true while they are busy choking. */
  control(pair: Pair<P>, input: Input): boolean {
    const { holder, prisoner } = pair;
    if (has(input.buttons, Button.Sidearm)) pair.armed = true;
    else if (pair.armed) {
      this.end(pair);
      // Pushed over, which buys the holder a few seconds.
      knockDown(prisoner.body, -Math.sin(holder.body.yaw), -Math.cos(holder.body.yaw));
      this.on.freed(prisoner, holder);
      return false;
    }
    const pressed = has(input.buttons, Button.Use);
    pair.ready ||= !pressed;
    if (!pair.finish && !(pair.ready && pressed)) {
      holder.useProgress = 0;
      return false;
    }
    holder.useProgress += DT / HOLD.choke;
    if (holder.useProgress < 1) return true;
    this.end(pair);
    this.on.killed(prisoner, holder);
    return true;
  }

  /** The prisoner's side of it. Those who fight it get loose in the end. */
  struggle({ holder, prisoner }: Pair<P>, fights: boolean): void {
    prisoner.useProgress = fights ? prisoner.useProgress + DT / HOLD.struggle : 0;
    if (prisoner.useProgress < 1) return;
    this.drop(prisoner.id);
    holder.body.stagger = 0.9;
  }

  /** Drag the prisoner along. */
  follow({ holder, prisoner }: Pair<P>): void {
    const { yaw, vx, vz } = holder.body;
    stepImpact(prisoner.body);
    // Held upright, whatever hits them.
    Object.assign(prisoner.body, prisonerSpot(this.map, holder.body), { yaw, pitch: 0, vx, vy: 0, vz, stagger: 0, knock: 0, poise: 1, dive: Dive.None });
  }

  /** Let go of, or by, this soldier, without a push. */
  drop(id: number): void {
    const pair = this.pairs.find((p) => p.holder.id === id || p.prisoner.id === id);
    if (!pair) return;
    this.end(pair);
    if (pair.prisoner.life === Life.Active) this.on.freed(pair.prisoner, pair.holder);
  }

  /** Someone who goes down, or is knocked off their feet, holds nobody. */
  step(): void {
    for (const { holder, prisoner } of [...this.pairs]) {
      if (holder.life !== Life.Active || prisoner.life !== Life.Active || holder.body.knock > 0) this.drop(holder.id);
    }
  }

  private end(pair: Pair<P>): void {
    this.pairs = this.pairs.filter((p) => p !== pair);
    pair.holder.body.hold = pair.prisoner.body.hold = Grip.None;
    pair.holder.useProgress = pair.prisoner.useProgress = 0;
  }
}
