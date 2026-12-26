import * as THREE from "three";
import { ZONE } from "../shared/level";
import { type Box, type GameMap, raycastWorld, type WorldHit } from "../shared/map";
import { clamp, seededRandom } from "../shared/math";
import type { Area, Scenery } from "../shared/scenery";
import { surfaceAt } from "../shared/surface";
import { facing } from "./blood";
import type { SceneryView } from "./scenery-view";
import type { VehicleView } from "./vehicle-view";
import type { Zones } from "./zones";

/** Holes on the map at once, and on one vehicle. Past this the oldest goes. */
export const MOST_HOLES = 30_000;
const MOST_ON_VEHICLE = 500;
const LIFT = 0.008;
/** How far from where the server says a bullet landed its surface is looked for, in metres. */
const NEAR = 0.3;
const VEHICLE_NEAR = 1.5;

/** What a hole looks like, in the order of their pictures, and its width in metres. */
const WIDTHS = { stone: 0.2, soil: 0.24, wood: 0.13, metal: 0.1, cloth: 0.12 } as const;
type Material = keyof typeof WIDTHS;
const MATERIALS = Object.keys(WIDTHS) as Material[];
const VARIANTS = 2;

/** Drawn rounder than their solids, so holes go on the model instead. */
const ROUND = new Set<WorldHit["kind"]>(["rock", "trunk", "barrel"]);
const UP = new THREE.Vector3(0, 1, 0);
const X = new THREE.Vector3(1, 0, 0);
const Z = new THREE.Vector3(0, 0, 1);

/** Holes that are drawn in one go. It makes room for more as they come. */
class HoleSheet {
  mesh: THREE.InstancedMesh;
  private readonly free: number[] = [];

  constructor(private readonly show: (mesh: THREE.InstancedMesh) => void) {
    this.mesh = this.make(32);
  }

  private make(room: number): THREE.InstancedMesh {
    const geometry = new THREE.PlaneGeometry(1, 1);
    geometry.setAttribute("cell", new THREE.InstancedBufferAttribute(new Float32Array(room * 2), 2));
    const mesh = new THREE.InstancedMesh(geometry, holeMaterial(), room);
    mesh.count = 0;
    mesh.frustumCulled = false;
    mesh.receiveShadow = true;
    this.show(mesh);
    return mesh;
  }

  private get cells(): THREE.InstancedBufferAttribute {
    return this.mesh.geometry.getAttribute("cell") as THREE.InstancedBufferAttribute;
  }

  /** Returns the number of its place. */
  add(matrix: THREE.Matrix4, material: Material): number {
    const slot = this.free.pop() ?? this.mesh.count;
    if (slot === this.mesh.instanceMatrix.count) this.grow();
    this.mesh.count = Math.max(this.mesh.count, slot + 1);
    this.cells.setXY(slot, MATERIALS.indexOf(material), Math.floor(Math.random() * VARIANTS));
    this.cells.addUpdateRange(slot * 2, 2);
    this.cells.needsUpdate = true;
    this.set(slot, matrix);
    return slot;
  }

  remove(slot: number): void {
    this.free.push(slot);
    this.set(slot, NOTHING);
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.dispose();
  }

  private set(slot: number, matrix: THREE.Matrix4): void {
    this.mesh.setMatrixAt(slot, matrix);
    this.mesh.instanceMatrix.addUpdateRange(slot * 16, 16);
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  private grow(): void {
    const { mesh: old, cells } = this;
    const mesh = this.make(old.instanceMatrix.count * 2);
    (mesh.instanceMatrix.array as Float32Array).set(old.instanceMatrix.array);
    (mesh.geometry.getAttribute("cell").array as Float32Array).set(cells.array);
    mesh.count = old.count;
    this.dispose();
    this.mesh = mesh;
  }
}

const NOTHING = new THREE.Matrix4().makeScale(0, 0, 0);

interface Hole {
  sheet: HoleSheet;
  slot: number;
  at: THREE.Vector3;
  normal: THREE.Vector3;
  /** The object it is on, for those drawn rounder than their solids. */
  piece: number | null;
}

/** A place on something drawn, and which way it faces there. */
export interface Spot {
  at: THREE.Vector3;
  normal: THREE.Vector3;
}

/**
 * Bullet holes in everything that stops bullets. They stay for as long as what they are in, through every round
 * until the player leaves. Visual only, so every browser makes its own.
 */
export class BulletHoles {
  private readonly sheets = new Map<number, HoleSheet>();
  /** Oldest first. */
  private readonly holes = new Set<Hole>();
  private readonly onCars = new Map<THREE.Mesh, { sheet: HoleSheet; slots: number[] }>();
  private readonly ray = new THREE.Raycaster();

  constructor(
    private readonly zones: Zones,
    private readonly scenery: Scenery,
    private readonly view: SceneryView,
  ) {}

  private get map(): GameMap {
    return this.scenery.map;
  }

  get count(): number {
    return this.holes.size;
  }

  /** A bullet went from one point to another and hit something there. */
  shot(from: THREE.Vector3, to: THREE.Vector3, hit: string, cars: readonly (VehicleView | undefined)[]): void {
    if (hit === "none" || hit === "flesh" || hit === "tyre") return;
    const dir = to.clone().sub(from);
    if (dir.lengthSq() < 1e-4) return;
    dir.normalize();
    // Vehicles and sheet metal are both called metal.
    if (hit === "metal" && this.hitCar(to, dir, cars)) return;
    const start = to.clone().addScaledVector(dir, -Math.min(NEAR, from.distanceTo(to)));
    const world = raycastWorld(this.map, start, dir, NEAR * 2);
    if (!world) return;
    const at = start.clone().addScaledVector(dir, world.t);
    if (world.box && ROUND.has(world.kind)) {
      const spot = this.onModel(world.box, at, dir);
      if (spot) this.add(spot, materialOf(this.map, world, spot), world.box.piece ?? null);
      return;
    }
    if (this.map.water !== null && at.y < this.map.water) return;
    const normal = facing(this.map, world, at);
    const material = materialOf(this.map, world, { at, normal });
    if (world.box) keepOn(at, world.box, normal, WIDTHS[material] / 2);
    this.add({ at, normal }, material, null);
  }

  /** Where a bullet meets the model of something round. Those that only clip the corner of its solid go to its middle. */
  private onModel(box: Box, at: THREE.Vector3, dir: THREE.Vector3): Spot | null {
    if (box.piece === undefined) return null;
    const reach = Math.max(box.hx, box.hz) * 2 + 1;
    const inward = new THREE.Vector3(box.x - at.x, 0, box.z - at.z).normalize();
    for (const way of inward.lengthSq() > 0 ? [dir, inward] : [dir]) {
      this.ray.set(at.clone().addScaledVector(way, -0.5), way);
      this.ray.far = reach;
      const spot = this.view.surface(box.piece, this.ray);
      if (spot) return spot;
    }
    return null;
  }

  private add({ at, normal }: Spot, material: Material, piece: number | null): void {
    if (this.holes.size >= MOST_HOLES) this.remove(this.holes.values().next().value!);
    const index = this.zones.indexAt(at.x, at.z);
    let sheet = this.sheets.get(index);
    if (!sheet) {
      const half = (this.zones.perSide * ZONE) / 2;
      const middle = new THREE.Vector3(clamp(at.x, -half, half), at.y, clamp(at.z, -half, half));
      sheet = new HoleSheet((mesh) => this.zones.addMesh(index, mesh, new THREE.Box3(middle, middle)));
      this.sheets.set(index, sheet);
    }
    this.holes.add({ sheet, slot: sheet.add(matrixAt({ at, normal }, material), material), at, normal, piece });
  }

  private remove(hole: Hole): void {
    this.holes.delete(hole);
    hole.sheet.remove(hole.slot);
  }

  private hitCar(to: THREE.Vector3, dir: THREE.Vector3, cars: readonly (VehicleView | undefined)[]): boolean {
    this.ray.set(to.clone().addScaledVector(dir, -VEHICLE_NEAR), dir);
    this.ray.far = VEHICLE_NEAR * 2;
    for (const car of cars) {
      if (!car || car.group.position.distanceTo(to) > 8) continue;
      car.group.updateMatrixWorld(true);
      const hit = this.ray.intersectObjects(car.body, false)[0];
      if (!hit?.face) continue;
      const mesh = hit.object as THREE.Mesh;
      let on = this.onCars.get(mesh);
      if (!on) this.onCars.set(mesh, (on = { sheet: new HoleSheet((m) => mesh.add(m)), slots: [] }));
      if (on.slots.length >= MOST_ON_VEHICLE) on.sheet.remove(on.slots.shift()!);
      const spot = { at: mesh.worldToLocal(hit.point.clone()), normal: hit.face.normal.clone() };
      on.slots.push(on.sheet.add(matrixAt(spot, "metal"), "metal"));
      return true;
    }
    return false;
  }

  /** The vehicles of the last round are gone. */
  forgetCars(): void {
    for (const { sheet } of this.onCars.values()) sheet.dispose();
    this.onCars.clear();
  }

  /** Something broke or the ground sank here. Holes go with what they were in. */
  mapChanged({ minX, maxX, minZ, maxZ }: Area): void {
    const near = 0.6;
    for (const hole of this.holes) {
      const { at, normal, piece } = hole;
      if (at.x < minX - near || at.x > maxX + near || at.z < minZ - near || at.z > maxZ + near) continue;
      const stands = piece !== null
        ? this.scenery.pieces[piece].boxes.some((b) => Math.abs(at.y - b.y) <= b.hy + 0.3)
        : raycastWorld(this.map, at.clone().addScaledVector(normal, 0.05), normal.clone().negate(), 0.12) !== null;
      if (!stands) this.remove(hole);
    }
  }

  /** For replays, where a jump may go back to before a shot. */
  clear(): void {
    for (const hole of [...this.holes]) this.remove(hole);
    this.forgetCars();
  }
}

/** Move a hole in from the edges of the face it is on, so that it doesn't hang over. */
function keepOn(at: THREE.Vector3, box: Box, normal: THREE.Vector3, half: number): void {
  for (const [axis, size] of [["x", box.hx], ["y", box.hy], ["z", box.hz]] as const) {
    if (Math.abs(normal[axis]) > 0.5) continue;
    const room = Math.max(0, size - half * 0.7);
    at[axis] = clamp(at[axis], box[axis] - room, box[axis] + room);
  }
}

function matrixAt({ at, normal }: Spot, material: Material): THREE.Matrix4 {
  const across = Math.abs(normal.y) < 0.9 ? UP.clone().cross(normal).normalize() : X.clone().addScaledVector(normal, -normal.x).normalize();
  const turn = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(across, normal.clone().cross(across), normal));
  turn.multiply(new THREE.Quaternion().setFromAxisAngle(Z, Math.random() * Math.PI * 2));
  const size = WIDTHS[material] * (0.8 + Math.random() * 0.4);
  return new THREE.Matrix4().compose(at.clone().addScaledVector(normal, LIFT), turn, new THREE.Vector3(size, size, size));
}

function materialOf(map: GameMap, { kind, box }: WorldHit, { at, normal }: Spot): Material {
  switch (kind) {
    case "ground": {
      // Levels are one piece, walls and all.
      if (normal.y < 0.6) return "stone";
      const surface = surfaceAt(map, at.x, at.z, at.y);
      return surface === "rock" || surface === "tarmac" ? "stone" : "soil";
    }
    case "crate":
    case "fence":
    case "trunk":
      return "wood";
    case "sandbag":
      return "cloth";
    case "metal":
    case "barrel":
    case "supply":
      return "metal";
    case "roof":
      return box?.look ? "stone" : "metal";
    default:
      return box?.look === "timber" ? "wood" : "stone";
  }
}

let material: THREE.MeshLambertMaterial | null = null;

function holeMaterial(): THREE.MeshLambertMaterial {
  if (material) return material;
  // Drawn over what they are in, which is at the same distance.
  material = new THREE.MeshLambertMaterial({ map: holeTexture(), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec2 cell;")
      .replace("#include <uv_vertex>", `#include <uv_vertex>\nvMapUv = (uv + cell) / vec2(${MATERIALS.length}.0, ${VARIANTS}.0);`);
  };
  return material;
}

/** Every material in a column of its own, and its variants above each other. */
function holeTexture(): THREE.Texture {
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = size * MATERIALS.length;
  canvas.height = size * VARIANTS;
  const g = canvas.getContext("2d")!;
  /** Chip colour around the hole, how wide the chipped part and the hole are, and how ragged. */
  const looks: Record<Material, { rim: string; chip: number; hole: string; core: number; ragged: number }> = {
    stone: { rim: "rgb(196 188 174 / 0.85)", chip: 0.34, hole: "rgb(38 34 30 / 0.95)", core: 0.13, ragged: 0.45 },
    soil: { rim: "rgb(52 40 28 / 0.55)", chip: 0.36, hole: "rgb(24 18 12 / 0.85)", core: 0.19, ragged: 0.3 },
    wood: { rim: "rgb(206 170 116 / 0.9)", chip: 0.28, hole: "rgb(26 17 10 / 0.97)", core: 0.17, ragged: 0.6 },
    metal: { rim: "rgb(190 190 188 / 0.95)", chip: 0.29, hole: "rgb(12 12 13 / 1)", core: 0.2, ragged: 0.12 },
    cloth: { rim: "rgb(74 62 44 / 0.8)", chip: 0.3, hole: "rgb(28 22 15 / 0.95)", core: 0.18, ragged: 0.35 },
  };
  const blot = (x: number, y: number, radius: number, ragged: number, random: () => number) => {
    g.beginPath();
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2;
      const r = radius * size * (1 - random() * ragged);
      g.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
    }
    g.fill();
  };
  MATERIALS.forEach((name, column) => {
    const { rim, chip, hole, core, ragged } = looks[name];
    for (let row = 0; row < VARIANTS; row++) {
      const random = seededRandom(column * 17 + row * 101 + 7);
      const [x, y] = [(column + 0.5) * size, (row + 0.5) * size];
      g.fillStyle = rim;
      blot(x, y, chip, ragged, random);
      // A shadow between the two gives it some depth.
      g.fillStyle = "rgb(0 0 0 / 0.35)";
      blot(x, y, (chip + core) / 2, ragged * 0.6, random);
      g.fillStyle = hole;
      blot(x, y, core, ragged * 0.4, random);
    }
  });
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}
