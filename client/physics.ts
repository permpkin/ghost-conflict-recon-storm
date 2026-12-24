import type RAPIER from "@dimforge/rapier3d-compat";
import * as THREE from "three";
import { VehicleStatus } from "../shared/fleet";
import { Part } from "../shared/level";
import type { Box, GameMap } from "../shared/map";
import { eyeHeight, Life } from "../shared/soldier";
import { toWorld, VEHICLES } from "../shared/vehicle";
import type { SoldierState } from "./soldier-view";
import type { CarState } from "./vehicle-view";

export const STEP = 1 / 60;

/** Collision groups. */
export const GROUND = 1;
export const CHUNK = 2;
export const LOG = 4;
export const SOLDIER = 8;
/** Limbs of a soldier whose body is simulated. */
export const LIMB = 16;
/** What a body is, and what it touches. */
export const group = (is: number, touches: number) => (is << 16) | touches;

/** Something that acts on its bodies before every step. */
export interface Actor {
  step(): void;
  /** A solid or the ground changed near here. */
  disturb(at: { x: number; z: number }, reach: number): void;
}

/**
 * The rigid-body world: ground, walls, vehicles and upright soldiers as obstacles, for loose scenery
 * and falling bodies to land on. Each browser runs its own. Nothing in it decides movement or hits.
 */
export class Physics {
  engine: typeof RAPIER | null = null;
  world: RAPIER.World | null = null;
  /** Where the player is looking from, for spending detail where it shows. */
  readonly eye = new THREE.Vector3();
  readonly actors = new Set<Actor>();
  private readonly solids = new Map<number, RAPIER.Collider[]>();
  private readonly soldiers: RAPIER.RigidBody[] = [];
  private readonly cars: RAPIER.RigidBody[] = [];
  private readonly waiting: (() => void)[] = [];
  private ground: RAPIER.Collider | null = null;
  private groundStale = false;
  private owed = 0;
  private disposed = false;

  constructor(private readonly map: GameMap) {}

  /** The physics engine is a separate download, so the menu doesn't wait for it. */
  async start(): Promise<void> {
    const { default: engine } = await import("@dimforge/rapier3d-compat");
    await engine.init();
    if (this.disposed) return;
    this.engine = engine;
    this.world = new engine.World({ x: 0, y: -9.81, z: 0 });
    this.world.timestep = STEP;
    this.layGround();
    for (const run of this.waiting.splice(0)) run();
  }

  /** Free the physics world. */
  dispose(): void {
    this.disposed = true;
    this.waiting.length = 0;
    this.actors.clear();
    this.world?.free();
    this.world = null;
  }

  whenReady(run: () => void): void {
    if (this.world) run();
    else if (!this.disposed) this.waiting.push(run);
  }

  /** How far the present is between the last step and the next one, from 0 to 1. */
  get between(): number {
    return this.owed / STEP;
  }

  /** The terrain changed. It is rebuilt before the next step, once for any number of explosions. */
  groundMoved(): void {
    this.groundStale = true;
  }

  private layGround(): void {
    const world = this.world!;
    this.groundStale = false;
    // Removing the old ground wakes whatever rested on it.
    if (this.ground) world.removeCollider(this.ground, true);
    const { samples: n, heights, size, level } = this.map;
    const touches = group(GROUND, CHUNK | LOG | LIMB);
    if (level) {
      const { points, corners } = level.mesh;
      const solid = Uint32Array.from(corners.filter((_, i) => level.parts[Math.floor(i / 3)] & (Part.Floor | Part.Wall)));
      this.ground = world.createCollider(this.engine!.ColliderDesc.trimesh(points, solid).setFriction(0.9).setCollisionGroups(touches));
      return;
    }
    // The engine wants columns first: every z for the first x, then the next x.
    const columns = new Float32Array(n * n);
    for (let iz = 0; iz < n; iz++) for (let ix = 0; ix < n; ix++) columns[ix * n + iz] = heights[iz * n + ix];
    const ground = this.engine!.ColliderDesc.heightfield(n - 1, n - 1, columns, { x: size, y: 1, z: size });
    this.ground = world.createCollider(ground.setFriction(0.9).setCollisionGroups(touches));
  }

  /** Tell the simulation which parts of an object still stand. */
  setSolid(piece: number, boxes: readonly Box[]): void {
    this.whenReady(() => {
      const world = this.world!;
      const old = this.solids.get(piece) ?? [];
      for (const c of old) {
        const { x, z } = c.translation();
        for (const a of this.actors) a.disturb({ x, z }, 2.5);
        world.removeCollider(c, true);
      }
      this.solids.set(
        piece,
        boxes.map((b) =>
          world.createCollider(
            this.engine!.ColliderDesc.cuboid(b.hx, b.hy, b.hz)
              .setTranslation(b.x, b.y, b.z)
              .setFriction(0.8)
              .setCollisionGroups(group(GROUND, CHUNK | LOG | LIMB)),
          ),
        ),
      );
    });
  }

  /** Distance to the ground or a wall along a ray, or null. */
  reach(from: THREE.Vector3, dir: THREE.Vector3, max: number): number | null {
    const hit = this.world!.castRay(new this.engine!.Ray(from, dir), max, true, undefined, group(LIMB, GROUND));
    return hit && hit.timeOfImpact;
  }

  /** Soldiers push loose pieces around but those never push back. */
  private moveSoldiers(states: readonly SoldierState[]): void {
    const physics = this.engine!;
    states.forEach((s, i) => {
      let body = this.soldiers[i];
      const y = s.y + 0.5;
      if (!body) {
        body = this.world!.createRigidBody(physics.RigidBodyDesc.kinematicPositionBased().setTranslation(s.x, y, s.z));
        const shape = physics.ColliderDesc.capsule(0.2, 0.3).setFriction(0.3);
        this.world!.createCollider(shape.setCollisionGroups(group(SOLDIER, CHUNK)), body);
        this.soldiers[i] = body;
      }
      const at = body.translation();
      const upright = !s.hidden && s.life === Life.Active && s.knock === 0 && eyeHeight(s.stance) > 0.5;
      body.setEnabled(upright);
      // A respawn or soldier switch is a jump, not a kick.
      if (Math.hypot(at.x - s.x, at.y - y, at.z - s.z) > 2) body.setTranslation({ x: s.x, y, z: s.z }, true);
      else body.setNextKinematicTranslation({ x: s.x, y, z: s.z });
    });
  }

  /** Vehicles plough through loose pieces, logs and bodies. */
  private moveCars(cars: readonly CarState[]): void {
    const physics = this.engine!;
    cars.forEach((c, i) => {
      let body: RAPIER.RigidBody | undefined = this.cars[i];
      if (c.status === VehicleStatus.Gone) {
        // The next vehicle in this place may be of another kind.
        if (body) this.world!.removeRigidBody(body);
        delete this.cars[i];
        return;
      }
      const { at: middle, half } = VEHICLES[c.kind].hull;
      const p = toWorld(c, middle);
      if (!body) {
        body = this.world!.createRigidBody(physics.RigidBodyDesc.kinematicPositionBased().setTranslation(p.x, p.y, p.z));
        const shape = physics.ColliderDesc.cuboid(half.x, half.y, half.z).setFriction(0.4);
        this.world!.createCollider(shape.setCollisionGroups(group(SOLDIER | GROUND, CHUNK | LOG | LIMB)), body);
        this.cars[i] = body;
      }
      const from = body.translation();
      const moved = Math.hypot(from.x - p.x, from.y - p.y, from.z - p.z);
      if (moved > 3) {
        body.setTranslation(p, true);
        body.setRotation(c.q, true);
      } else {
        if (moved > 0.02) for (const a of this.actors) a.disturb(p, half.z + 0.8);
        body.setNextKinematicTranslation(p);
        body.setNextKinematicRotation(c.q);
      }
    });
  }

  /** `busy` is whether loose scenery needs simulating. */
  update(dt: number, states: readonly SoldierState[], cars: readonly CarState[], busy: boolean): void {
    const { world } = this;
    if (!world) return;
    if (!busy && this.actors.size === 0) return;
    if (this.groundStale) this.layGround();
    this.owed = Math.min(this.owed + dt, STEP * 4);
    if (this.owed >= STEP) {
      this.moveSoldiers(states);
      this.moveCars(cars);
    }
    for (; this.owed >= STEP; this.owed -= STEP) {
      for (const a of this.actors) a.step();
      world.step();
    }
  }
}
