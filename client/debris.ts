import type RAPIER from "@dimforge/rapier3d-compat";
import * as THREE from "three";
import type { Box, GameMap } from "../shared/map";
import { eyeHeight, Life } from "../shared/soldier";
import { toWorld, VEHICLES } from "../shared/vehicle";
import type { SoldierState } from "./soldier-view";
import type { CarState } from "./vehicle-view";

const STEP = 1 / 60;
const MAX_CHUNKS = 420;
/** Chunks lie around this long, then shrink away. */
const LIFETIME = 45;
const SHRINK = 1.5;

// Collision groups: what a body is (high bits) and what it touches (low bits).
const GROUND = 1;
const CHUNK = 2;
const LOG = 4;
const SOLDIER = 8;
const group = (is: number, touches: number) => (is << 16) | touches;

export interface ChunkOptions {
  at: THREE.Vector3;
  /** Full size in metres. */
  size: THREE.Vector3;
  velocity: THREE.Vector3;
  turn?: THREE.Quaternion;
  /** Tumbling speed in radians per second. */
  spin?: number;
}

interface Chunk {
  body: RAPIER.RigidBody;
  look: Look;
  size: THREE.Vector3;
  age: number;
}

interface Look {
  mesh: THREE.InstancedMesh;
  count: number;
}

/**
 * Loose pieces of broken scenery, simulated as rigid bodies that hit the ground, walls, soldiers and
 * each other. Each browser runs its own, because loose pieces never block shots or movement.
 */
export class Debris {
  private physics: typeof RAPIER | null = null;
  private world: RAPIER.World | null = null;
  private readonly looks = new Map<string, Look>();
  private readonly chunks: Chunk[] = [];
  private readonly logs: { body: RAPIER.RigidBody; object: THREE.Object3D }[] = [];
  private readonly solids = new Map<number, RAPIER.Collider[]>();
  private readonly soldiers: RAPIER.RigidBody[] = [];
  private readonly cars: RAPIER.RigidBody[] = [];
  private readonly waiting: (() => void)[] = [];
  private ground: RAPIER.Collider | null = null;
  private groundStale = false;
  private owed = 0;
  private disposed = false;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly map: GameMap,
    materials: Record<string, THREE.Material>,
  ) {
    const cube = new THREE.BoxGeometry(1, 1, 1);
    // Show a small patch of the texture, so a brick doesn't carry a whole wall.
    const uv = cube.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 0.22 + 0.1, uv.getY(i) * 0.14 + 0.06);
    for (const [name, material] of Object.entries(materials)) {
      const mesh = new THREE.InstancedMesh(cube, material, MAX_CHUNKS);
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.castShadow = mesh.receiveShadow = true;
      scene.add(mesh);
      this.looks.set(name, { mesh, count: 0 });
    }
  }

  /** The physics engine is a separate download, so the menu doesn't wait for it. */
  async start(): Promise<void> {
    const { default: physics } = await import("@dimforge/rapier3d-compat");
    await physics.init();
    if (this.disposed) return;
    this.physics = physics;
    this.world = new physics.World({ x: 0, y: -9.81, z: 0 });
    this.world.timestep = STEP;
    this.layGround();
    for (const run of this.waiting.splice(0)) run();
  }

  /** The terrain changed. It is rebuilt before the next step, once for any number of explosions. */
  groundMoved(): void {
    this.groundStale = true;
  }

  private layGround(): void {
    const physics = this.physics!;
    const world = this.world!;
    this.groundStale = false;
    // Removing the old ground wakes whatever rested on it.
    if (this.ground) world.removeCollider(this.ground, true);
    const { samples: n, heights, size } = this.map;
    // The engine wants columns first: every z for the first x, then the next x.
    const columns = new Float32Array(n * n);
    for (let iz = 0; iz < n; iz++) for (let ix = 0; ix < n; ix++) columns[ix * n + iz] = heights[iz * n + ix];
    const ground = physics.ColliderDesc.heightfield(n - 1, n - 1, columns, { x: size, y: 1, z: size });
    this.ground = world.createCollider(ground.setFriction(0.9).setCollisionGroups(group(GROUND, CHUNK | LOG)));
  }

  /** Free the physics world. The scene frees the meshes. */
  dispose(): void {
    this.disposed = true;
    this.waiting.length = 0;
    this.world?.free();
    this.world = null;
  }

  private whenReady(run: () => void): void {
    if (this.world) run();
    else if (!this.disposed) this.waiting.push(run);
  }

  /** Tell the simulation which parts of an object still stand. */
  setSolid(piece: number, boxes: readonly Box[]): void {
    this.whenReady(() => {
      const world = this.world!;
      for (const c of this.solids.get(piece) ?? []) world.removeCollider(c, true);
      this.solids.set(
        piece,
        boxes.map((b) =>
          world.createCollider(
            this.physics!.ColliderDesc.cuboid(b.hx, b.hy, b.hz)
              .setTranslation(b.x, b.y, b.z)
              .setFriction(0.8)
              .setCollisionGroups(group(GROUND, CHUNK | LOG)),
          ),
        ),
      );
    });
  }

  /** Share of the chunk budget still free, for spawning less detail in a busy scene. */
  get room(): number {
    return 1 - this.chunks.length / MAX_CHUNKS;
  }

  chunk(look: string, { at, size, velocity, turn, spin = 6 }: ChunkOptions): void {
    const { world, physics } = this;
    const target = this.looks.get(look);
    // Chunks from before the engine loaded would be stale by now, so skip those.
    if (!world || !physics || !target) return;
    if (this.chunks.length >= MAX_CHUNKS) this.removeChunk(0);
    const any = () => (Math.random() - 0.5) * 2 * spin;
    const desc = physics.RigidBodyDesc.dynamic()
      .setTranslation(at.x, at.y, at.z)
      .setLinvel(velocity.x, velocity.y, velocity.z)
      .setAngvel({ x: any(), y: any(), z: any() })
      .setAngularDamping(0.6);
    if (turn) desc.setRotation(turn);
    const body = world.createRigidBody(desc);
    world.createCollider(
      physics.ColliderDesc.cuboid(size.x / 2, size.y / 2, size.z / 2)
        .setDensity(1500)
        .setFriction(0.8)
        .setRestitution(0.15)
        .setCollisionGroups(group(CHUNK, GROUND | CHUNK | LOG | SOLDIER)),
      body,
    );
    this.chunks.push({ body, look: target, size: size.clone(), age: 0 });
  }

  /** A felled trunk. `object` has its origin at the middle of the log, with the crown toward +y. */
  log(object: THREE.Object3D, length: number, crown: boolean, velocity: THREE.Vector3, topple: THREE.Vector3): void {
    this.scene.add(object);
    this.whenReady(() => {
      const physics = this.physics!;
      const { position: p, quaternion: q } = object;
      const body = this.world!.createRigidBody(
        physics.RigidBodyDesc.dynamic()
          .setTranslation(p.x, p.y, p.z)
          .setRotation(q)
          .setLinvel(velocity.x, velocity.y, velocity.z)
          .setAngvel(topple)
          .setAngularDamping(0.25)
          // Trunks fall fast enough to pass through thin walls between steps.
          .setCcdEnabled(true),
      );
      const groups = group(LOG, GROUND | CHUNK | LOG);
      const trunk = physics.ColliderDesc.cylinder(length / 2, 0.16).setDensity(600).setFriction(0.9);
      this.world!.createCollider(trunk.setCollisionGroups(groups), body);
      if (crown) {
        // Fronds are springy and light: they cushion the top and keep it off the ground.
        const top = physics.ColliderDesc.ball(0.55).setTranslation(0, length / 2, 0).setDensity(60).setFriction(1);
        this.world!.createCollider(top.setCollisionGroups(groups), body);
      }
      this.logs.push({ body, object });
    });
  }

  blast(at: THREE.Vector3, radius: number): void {
    const away = new THREE.Vector3();
    for (const { body } of [...this.chunks, ...this.logs]) {
      away.copy(body.translation()).sub(at);
      const near = 1 - away.length() / (radius * 1.3);
      if (near <= 0) continue;
      away.normalize().multiplyScalar(9 * near);
      const v = body.linvel();
      body.setLinvel({ x: v.x + away.x, y: v.y + away.y + 4 * near, z: v.z + away.z }, true);
    }
  }

  clear(): void {
    while (this.chunks.length > 0) this.removeChunk(this.chunks.length - 1);
    for (const { body, object } of this.logs.splice(0)) {
      this.world?.removeRigidBody(body);
      this.scene.remove(object);
    }
  }

  private removeChunk(index: number): void {
    const [c] = this.chunks.splice(index, 1);
    this.world?.removeRigidBody(c.body);
  }

  /** Soldiers push chunks around but chunks never push back. */
  private moveSoldiers(states: readonly SoldierState[]): void {
    const physics = this.physics!;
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
      const upright = !s.hidden && s.life === Life.Active && eyeHeight(s.stance) > 0.5;
      body.setEnabled(upright);
      // A respawn or soldier switch is a jump, not a kick.
      if (Math.hypot(at.x - s.x, at.y - y, at.z - s.z) > 2) body.setTranslation({ x: s.x, y, z: s.z }, true);
      else body.setNextKinematicTranslation({ x: s.x, y, z: s.z });
    });
  }

  /** Vehicles plough through loose pieces and logs. */
  private moveCars(cars: readonly CarState[]): void {
    const physics = this.physics!;
    cars.forEach((c, i) => {
      const { at: middle, half } = VEHICLES[c.kind].hull;
      const p = toWorld(c, middle);
      let body = this.cars[i];
      if (!body) {
        body = this.world!.createRigidBody(physics.RigidBodyDesc.kinematicPositionBased().setTranslation(p.x, p.y, p.z));
        const shape = physics.ColliderDesc.cuboid(half.x, half.y, half.z).setFriction(0.4);
        this.world!.createCollider(shape.setCollisionGroups(group(SOLDIER | GROUND, CHUNK | LOG)), body);
        this.cars[i] = body;
      }
      const from = body.translation();
      if (Math.hypot(from.x - p.x, from.y - p.y, from.z - p.z) > 3) {
        body.setTranslation(p, true);
        body.setRotation(c.q, true);
      } else {
        body.setNextKinematicTranslation(p);
        body.setNextKinematicRotation(c.q);
      }
    });
  }

  update(dt: number, states: readonly SoldierState[], cars: readonly CarState[]): void {
    const { world } = this;
    if (!world || !this.physics) return;
    if (this.chunks.length > 0 || this.logs.length > 0) {
      if (this.groundStale) this.layGround();
      this.owed = Math.min(this.owed + dt, STEP * 4);
      if (this.owed >= STEP) {
        this.moveSoldiers(states);
        this.moveCars(cars);
      }
      for (; this.owed >= STEP; this.owed -= STEP) world.step();
    }
    for (let i = this.chunks.length - 1; i >= 0; i--) {
      const c = this.chunks[i];
      c.age += dt;
      if (c.age > LIFETIME) this.removeChunk(i);
    }
    this.draw();
  }

  private readonly matrix = new THREE.Matrix4();
  private readonly at = new THREE.Vector3();
  private readonly turn = new THREE.Quaternion();
  private readonly scale = new THREE.Vector3();

  private draw(): void {
    for (const look of this.looks.values()) look.count = 0;
    for (const { body, look, size, age } of this.chunks) {
      this.scale.copy(size).multiplyScalar(Math.min(1, Math.max(0.01, (LIFETIME - age) / SHRINK)));
      // The engine returns plain objects, which compose() can't read directly.
      this.matrix.compose(this.at.copy(body.translation()), this.turn.copy(body.rotation() as THREE.Quaternion), this.scale);
      look.mesh.setMatrixAt(look.count++, this.matrix);
    }
    for (const { mesh, count } of this.looks.values()) {
      if (count > 0) mesh.instanceMatrix.needsUpdate = true;
      mesh.count = count;
    }
    for (const { body, object } of this.logs) {
      object.position.copy(body.translation());
      object.quaternion.copy(body.rotation() as THREE.Quaternion);
    }
  }
}
