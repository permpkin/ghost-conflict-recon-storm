import * as THREE from "three";
import { catches, Cover, coverSpot, type CoverSolid, type CoverSpot, GRAB } from "../shared/cover";
import { Dive } from "../shared/dive";
import { closeForWalkers, type Traffic } from "../shared/driver";
import { type GameMap, raycastWorld } from "../shared/map";
import { angleDelta, clamp, distance2d, headingTo, pointAlong, type Vec3 } from "../shared/math";
import { dropPassed, type Nav, navFor, type Point, type Waypoint } from "../shared/nav";
import type { Area } from "../shared/scenery";
import { type Body, Button, DT, has, type Input, isSprinting, moveDirection, Stance } from "../shared/soldier";
import { findVault, VAULT_REACH } from "../shared/vault";
import { NOT_IN_SCOPE } from "./scope";
import { markPaint, SpotRing } from "./spot-ring";

/** How far away cover can be picked with the reticle, and the longest way there. */
const RANGE = 24;
const LONGEST = 45;
/** Seconds between looks for cover, and between checks that it is still there on the way. */
const LOOK_EVERY = 0.1;
const CHECK_EVERY = 0.5;
/** Pulling back from cover for this long lets go of it. */
const PULL_AWAY = 0.45;
/** How far ahead something to vault over is offered, in seconds at the current speed, and how long a press waits for it. */
const VAULT_AHEAD = 0.35;
const VAULT_WAIT = 0.7;
/** Give up when this long goes by without getting anywhere. */
const PATIENCE = 0.9;
/** How close to a marker someone walks by themselves. */
const AT_MARKER = 1;
export const COVER_COLOR = "#ffa23e";

const INTERRUPTS = Button.Aim | Button.Fire | Button.Throw | Button.Use;

interface Offer {
  spot: CoverSpot;
  path: Waypoint[];
}

interface Run {
  spot: Point;
  fast: boolean;
  /** Crawling when it started. Going prone later on ends it. Null until the first input. */
  prone: boolean | null;
  /** The cover to lock to at the end, or null when just walking to a marker. */
  cover: CoverSpot | null;
  path: Waypoint[];
  checkAt: number;
  /** What the player was holding when it started. Only something new interrupts. Null until the first input. */
  held: number;
  keys: string | null;
  still: number;
  last: Point;
}

/** Picking cover with the reticle, running there without steering, and staying locked to it. */
export class CoverMove {
  /** Where pressing the key would lead. */
  offer: Offer | null = null;
  run: Run | null = null;
  /** The places that the soldier just taken over was being sent to. */
  private goals: readonly Point[] = [];
  private hurried = false;
  /** Whether pressing the key would vault over something ahead. */
  vault = false;
  /** Seconds left to get close enough for a vault that was asked for. */
  private hop = 0;
  private locked = false;
  /** Crouched when last seen in cover. */
  private low = false;
  private wanted = false;
  private pulling = 0;
  private clock = 0;
  private lookAt = 0;
  private turn = 0;
  private readonly nav: Nav;
  private readonly marker: Marker;

  constructor(
    scene: THREE.Scene,
    private readonly map: GameMap,
    /** Where the camera is. */
    private readonly eye: THREE.Vector3,
    /** Crouch or stand from now on. Told when cover is left behind, and when the way there needs it. */
    private readonly setLow: (low: boolean) => void,
  ) {
    this.nav = navFor(map, undefined, undefined, true);
    this.marker = new Marker(map);
    scene.add(this.marker.group);
  }

  mapChanged(area: Area): void {
    this.nav.refresh(area);
  }

  /** Start over for another soldier, who may be in cover already, or on their way through `goals`. */
  reset(body: Body | null, goals: readonly Point[], fast = false): void {
    this.goals = goals;
    this.hurried = fast;
    this.offer = this.run = null;
    this.locked = this.wanted = body !== null && body.cover !== Cover.None;
    this.pulling = this.turn = this.hop = 0;
    this.vault = false;
  }

  /** Look for cover under the reticle, or right beside the player. `body` is null while they can't use any. */
  look(dt: number, body: Body | null, sight: { from: Vec3; dir: Vec3 } | null, around: { cars: readonly Traffic[]; guns: readonly Point[]; covers: readonly CoverSolid[] }): void {
    this.clock += dt;
    const facing = this.run && body ? angleDelta(sight ? Math.atan2(-sight.dir.x, -sight.dir.z) : body.yaw, body.yaw) : 0;
    this.turn += angleDelta(this.turn, facing) * (1 - Math.exp(-14 * dt));
    if (body && this.goals.length > 0) this.carryOn(body, this.goals, around);
    this.goals = [];
    if (!body || !sight || body.knock > 0 || body.dive !== Dive.None) {
      this.offer = null;
    } else if (!this.run && this.clock >= this.lookAt) {
      this.lookAt = this.clock + LOOK_EVERY;
      this.pick(body, sight, around);
    }
    this.marker.show(this.run ? this.run.cover : (this.offer?.spot ?? null), this.eye, this.run !== null);
  }

  /** Taking over someone on the move doesn't stop them. The player can still steer them away. */
  private carryOn(body: Body, goals: readonly Point[], { cars, guns }: { cars: readonly Traffic[]; guns: readonly Point[] }): void {
    closeForWalkers(this.nav, cars, guns);
    const path: Waypoint[] = [];
    let spot: Point | null = null;
    for (const goal of goals) {
      const leg = this.nav.findPath(spot ?? body, goal);
      // The AI skips places it can't get to as well.
      if (!leg) continue;
      path.push(...leg);
      spot = goal;
    }
    if (!spot) return;
    this.run = { spot, fast: this.hurried, prone: null, cover: null, path, checkAt: this.clock + CHECK_EVERY, held: INTERRUPTS, keys: null, still: 0, last: { x: Infinity, z: 0 } };
    this.wanted = false;
  }

  private pick(body: Body, sight: { from: Vec3; dir: Vec3 }, { cars, guns, covers }: { cars: readonly Traffic[]; guns: readonly Point[]; covers: readonly CoverSolid[] }): void {
    const hit = raycastWorld(this.map, sight.from, sight.dir, RANGE);
    const metal = Math.min(...covers.map((c) => c.ray(sight.from, sight.dir, RANGE)));
    const t = Math.min(hit?.t ?? Infinity, metal);
    const under = t < Infinity ? coverSpot(this.map, pointAlong(sight.from, sight.dir, t), body, 1.6, covers) : null;
    // Out of cover, whatever is within arm's reach will do too.
    const spot = under ?? (this.locked ? null : coverSpot(this.map, body, body, 1.4, covers));
    if (!spot || (this.locked && distance2d(spot, body) < 1.3)) {
      this.offer = null;
      return;
    }
    if (this.offer && distance2d(this.offer.spot, spot) < 0.3) return;
    closeForWalkers(this.nav, cars, guns);
    const path = distance2d(spot, body) < 1.5 ? [] : this.nav.findPath(body, spot);
    this.offer = path && lengthOf(body, path) < LONGEST ? { spot, path: [...path.slice(0, -1), { x: spot.x, z: spot.z, over: path.at(-1)?.over }] } : null;
  }

  /** The key: go over what is ahead, go to the marked cover, stop going there, or leave the cover we are in. */
  press(input: Input): void {
    if (this.run) {
      this.run = null;
    } else if (this.vault) {
      this.hop = VAULT_WAIT;
      this.offer = null;
      this.wanted = false;
    } else if (this.offer) {
      const { spot, path } = this.offer;
      this.run = {
        spot, fast: has(input.buttons, Button.Sprint), prone: null, cover: spot, path: [...path], checkAt: this.clock + CHECK_EVERY, held: input.buttons & INTERRUPTS,
        keys: `${input.mx},${input.mz}`, still: 0, last: { x: Infinity, z: 0 },
      };
      this.offer = null;
      this.wanted = false;
      // Low cover had them crouch, whatever they were doing before.
      if (this.locked && this.low) this.setLow(true);
    } else if (this.locked) {
      this.wanted = false;
    }
  }

  /** What to send this tick, with the run and the lock worked in. */
  steer(raw: Input, body: Body | null, covers: readonly CoverSolid[]): Input {
    if (!body) {
      this.vault = false;
      return raw;
    }
    this.vault = !this.run && this.canVault(raw, body, covers);
    this.follow(raw, body);
    const run = this.run;
    if (run && this.interrupted(run, raw, body, covers)) this.run = null;
    if (this.hop > 0) return { ...raw, buttons: raw.buttons | Button.Vault };
    if (!this.run) return this.wanted ? { ...raw, buttons: raw.buttons | Button.Cover } : raw;
    return this.advance(this.run, raw, body, covers);
  }

  /** Something low ahead of where they are running, or behind the cover they push against. */
  private canVault(raw: Input, body: Body, covers: readonly CoverSolid[]): boolean {
    const moving = raw.mx !== 0 || raw.mz !== 0;
    this.hop = moving && body.dive === Dive.None ? Math.max(0, this.hop - DT) : 0;
    if (!moving || body.dive !== Dive.None || body.knock > 0 || body.windup > 0 || raw.stance === Stance.Prone) return false;
    const go = moveDirection(raw);
    return findVault(this.map, body, go.x, go.z, covers, VAULT_REACH + Math.hypot(body.vx, body.vz) * VAULT_AHEAD) !== null;
  }

  /** Way the body faces on screen, compared with the view. */
  get facing(): number {
    return this.turn;
  }

  private follow(raw: Input, body: Body): void {
    const held = body.cover !== Cover.None;
    if (held) this.low = body.stance === Stance.Crouch;
    if (held && !this.locked) {
      this.run = null;
      this.pulling = 0;
    }
    if (held && this.wanted) {
      const [sin, cos] = [Math.sin(raw.yaw), Math.cos(raw.yaw)];
      const len = Math.max(1, Math.hypot(raw.mx, raw.mz));
      const into = ((raw.mx * cos - raw.mz * sin) * body.coverX + (-raw.mx * sin - raw.mz * cos) * body.coverZ) / len;
      // Straight back from what they are looking at counts too, for a tree seen at an angle.
      const facing = -sin * body.coverX - cos * body.coverZ;
      const back = into < -0.85 || (raw.mz < 0 && raw.mx === 0 && facing > 0.5);
      this.pulling = back ? this.pulling + DT : 0;
      if (raw.stance === Stance.Prone || isSprinting(raw) || this.pulling > PULL_AWAY) this.wanted = false;
    }
    if (this.locked && !this.run && (!held || !this.wanted)) {
      // The cover broke, drove off or was left. Stay as low as it kept us.
      if (raw.stance !== Stance.Prone) this.setLow(this.low && this.hop === 0 && body.dive !== Dive.Vault);
      this.wanted = false;
    }
    this.locked = held && this.wanted;
  }

  private interrupted(run: Run, raw: Input, body: Body, covers: readonly CoverSolid[]): boolean {
    const keys = `${raw.mx},${raw.mz}`;
    run.keys ??= keys;
    if (keys !== run.keys) {
      if (raw.mx !== 0 || raw.mz !== 0) return true;
      run.keys = keys;
    }
    const pressed = raw.buttons & INTERRUPTS;
    if (pressed & ~run.held) return true;
    run.held &= pressed;
    if (body.dive === Dive.Vault) return false;
    run.prone ??= raw.stance === Stance.Prone;
    if (raw.stance === Stance.Prone && !run.prone) return true;
    // Someone knocked over on the way to a marker gets up and walks on.
    if (body.knock > 0) return run.cover !== null;
    run.still = distance2d(body, run.last) > 0.25 ? 0 : run.still + DT;
    if (run.still === 0) run.last = { x: body.x, z: body.z };
    if (run.still > PATIENCE) return true;
    // The way may pass by its own end before that.
    if (!run.cover) return run.path.length <= 1 && distance2d(body, run.spot) < AT_MARKER;
    if (this.clock < run.checkAt) return false;
    run.checkAt = this.clock + CHECK_EVERY;
    const { nx, nz } = run.cover;
    const back = { x: run.spot.x - nx * 2, z: run.spot.z - nz * 2 };
    const now = coverSpot(this.map, run.spot, back, 1, covers);
    return !now || distance2d(now, run.spot) > 0.7;
  }

  private advance(run: Run, raw: Input, body: Body, covers: readonly CoverSolid[]): Input {
    dropPassed(body, run.path, 0.6, false);
    const gap = distance2d(body, run.spot);
    const next: Waypoint = run.path[0] ?? run.spot;
    const yaw = headingTo(body, next);
    // Don't grab something else that is closer on the way.
    const close = run.cover !== null && run.path.length <= 1 && gap < GRAB && !next.over && catches(this.map, body, run.cover, covers);
    if (close) this.wanted = true;
    // Nobody locks to cover or gets over anything lying down.
    const rises = raw.stance === Stance.Prone && (close || next.over === true);
    if (rises && close) this.setLow(true);
    const kept = raw.buttons & (Button.LeftShoulder | Button.Sidearm | Button.Reload);
    return {
      ...raw, yaw, pitch: 0, mx: 0, mz: close ? clamp(gap / 0.4, 0.2, 1) : 1, stance: rises ? Stance.Crouch : raw.stance,
      buttons: kept | (close ? Button.Cover : run.fast ? Button.Sprint : raw.buttons & Button.Sprint) | (next.over ? Button.Vault : 0),
    };
  }
}

function lengthOf(from: Point, path: readonly Point[]): number {
  let total = 0;
  for (const p of path) {
    total += distance2d(from, p);
    from = p;
  }
  return total;
}

/** A thin line against the cover, with the spot to stand on in front of it. */
class Marker {
  readonly group = new THREE.Group();
  private readonly material = markPaint();
  private readonly ring: SpotRing;
  private readonly bar = new THREE.Mesh(new THREE.PlaneGeometry(0.7, 0.035), this.material);

  constructor(map: GameMap) {
    this.ring = new SpotRing(map, this.material);
    this.material.color.set(COVER_COLOR);
    this.group.add(this.ring.group, this.bar);
    this.group.visible = false;
    this.group.traverse((o) => o.layers.set(NOT_IN_SCOPE));
  }

  show(spot: CoverSpot | null, eye: THREE.Vector3, chosen: boolean): void {
    this.group.visible = spot !== null;
    if (!spot) return;
    this.ring.show(spot, eye, null, chosen);
    // Just in front of the surface, below the edge of low things.
    this.bar.position.set(spot.x + spot.nx * 0.21, spot.y + Math.min(0.85, spot.top * 0.85), spot.z + spot.nz * 0.21);
    this.bar.rotation.y = Math.atan2(-spot.nx, -spot.nz);
    this.material.opacity = chosen ? 1 : 0.7;
  }
}
