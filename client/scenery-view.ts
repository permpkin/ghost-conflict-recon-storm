import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { Box, BoxKind, Look, TreeKind } from "../shared/map";
import { seededRandom } from "../shared/math";
import type { GameEvent } from "../shared/protocol";
import { solidsAround } from "../shared/solids";
import { type Break, cellBox, cellIndex, FOOTING, gapTo, type Piece, type Scenery, withFooting } from "../shared/scenery";
import { Life } from "../shared/soldier";
import { Debris } from "./debris";
import { FLESH } from "./tear";
import type { Cover } from "./model-list";
import { originalCover, type OriginalTree, originalTrees } from "./originals";
import { Physics } from "./physics";
import { glassMaterial } from "./glass";
import { weathering } from "./ground-weather";
import type { SoldierState } from "./soldier-view";
import type { CarState } from "./vehicle-view";
import { TreeSway } from "./sway";
import type { Zones } from "./zones";
import {
  barkTexture,
  barrelTexture,
  brickTexture,
  concreteTexture,
  crateTexture,
  leafTexture,
  metalTexture,
  plankTexture,
  rockTexture,
  sandbagTexture,
  timberTexture,
  wallTexture,
} from "./textures";

/** Supply crates have a model of their own in `arsenal-view.ts`. */
type Drawn = Exclude<BoxKind, "supply">;
/** Texture size in metres. */
const TILE: Record<Drawn, number> = {
  wall: 3, roof: 3, metal: 3, crate: 1.3, sandbag: 1.2, rock: 3, trunk: 1, brick: 1, fence: 1, barrel: 1, glass: 1,
};
/** What each material turns into: chunk look, chunk size in metres, and how many fill a cell each way. */
const CHUNKS: Partial<Record<BoxKind | Look, { look: BoxKind; size: [number, number, number]; most: number }>> = {
  wall: { look: "brick", size: [0.3, 0.18, 0.2], most: 7 },
  brick: { look: "brick", size: [0.24, 0.12, 0.13], most: 6 },
  fence: { look: "fence", size: [0.11, 0.7, 0.03], most: 2 },
  metal: { look: "metal", size: [0.7, 0.6, 0.03], most: 2 },
  roof: { look: "metal", size: [0.9, 0.04, 0.8], most: 2 },
  sandbag: { look: "sandbag", size: [0.42, 0.18, 0.28], most: 4 },
  crate: { look: "fence", size: [0.14, 0.9, 0.04], most: 14 },
  barrel: { look: "barrel", size: [0.4, 0.5, 0.03], most: 4 },
  trunk: { look: "trunk", size: [0.08, 0.4, 0.07], most: 8 },
  timber: { look: "trunk", size: [0.6, 0.16, 0.16], most: 3 },
  slab: { look: "rock", size: [0.45, 0.2, 0.4], most: 3 },
};
const chunksOf = (b: Box) => (b.look && CHUNKS[b.look]) ?? CHUNKS[b.kind];
/** Built walls whose broken edges show the bricks inside. */
const isMasonry = (b: Box) => (b.kind === "wall" && b.look !== "timber") || b.kind === "brick";
/** Things drawn on their own. Of these only trees move when hit, and the rest stands still until it breaks. */
const LOOSE: ReadonlySet<BoxKind> = new Set(["trunk", "crate", "barrel", "fence"]);
/**
 * Push on a tree from one rifle round, from walking into it per m/s of speed, and from explosions and vehicles.
 * In newton seconds. Trees barely notice bullets and people.
 */
export const BULLET = 6;
const HEAVY = 480;
const BUMP = 1.5;

type LooseKind = "trunk" | "crate" | "barrel" | "fence";

interface LooseThing {
  piece: Piece;
  kind: LooseKind;
  /** Origin on the ground under the middle of the object. */
  root: THREE.Group;
  /** Only trees have one. */
  sway: TreeSway | null;
  mesh: THREE.Mesh | null;
  crown: THREE.Object3D | null;
}

interface Slice {
  mesh: THREE.Mesh;
  start: number;
  count: number;
}

/** Draws everything breakable and gives hits, bumps and explosions their physical reaction. */
export class SceneryView {
  readonly physics: Physics;
  readonly debris: Debris;
  private readonly materials: Record<Drawn | "timber" | "concrete" | "slab" | "tiles" | "barrelTop", THREE.Material>;
  /** Untouched objects share one mesh per material. This is where each one sits in it. */
  private readonly slices = new Map<number, Slice>();
  private readonly intact = new Map<THREE.Mesh, Uint32Array>();
  private readonly ruins = new Map<number, THREE.Group>();
  private readonly loose = new Map<number, LooseThing>();
  private readonly leaves = new Map<TreeKind, THREE.MeshLambertMaterial>();
  /** What each soldier is pushing against, by piece. */
  private readonly touching: Set<number>[] = [];
  private last: { x: number; z: number }[] = [];

  constructor(
    scene: THREE.Scene,
    private readonly zones: Zones,
    private readonly scenery: Scenery,
    /** Models for trees that name one. */
    private readonly trees: readonly OriginalTree[] = [],
  ) {
    const lambert = (map: THREE.Texture, flatShading = false) => new THREE.MeshLambertMaterial({ map, flatShading });
    /** Originals are as large as they were, and ours as `TILE` says. */
    const sized = (name: Cover, kind: Drawn, map: THREE.Texture, flat?: boolean) => {
      const metres = originalCover(name)?.metres;
      if (metres) map.repeat.set(TILE[kind] / metres[0], TILE[kind] / metres[1]);
      return lambert(map, flat);
    };
    this.materials = {
      wall: sized("wall", "wall", wallTexture()),
      roof: sized("roof", "roof", metalTexture("roof")),
      tiles: sized("tiles", "roof", metalTexture("tiles")),
      metal: sized("metal", "metal", metalTexture()),
      crate: lambert(crateTexture()),
      sandbag: sized("sandbag", "sandbag", sandbagTexture()),
      rock: sized("rock", "rock", rockTexture(scenery.map.biome), true),
      trunk: lambert(barkTexture()),
      brick: sized("brick", "brick", brickTexture()),
      fence: sized("fence", "fence", plankTexture()),
      barrel: lambert(barrelTexture()),
      barrelTop: lambert(barrelTexture("barrelTop")),
      timber: sized("timber", "wall", timberTexture()),
      concrete: sized("concrete", "wall", concreteTexture()),
      slab: sized("slab", "roof", concreteTexture("slab")),
      glass: glassMaterial(),
    };
    for (const m of Object.values(this.materials)) if (m instanceof THREE.MeshLambertMaterial && m !== this.materials.glass) weathering(m);
    const { brick, fence, metal, sandbag, barrel, trunk, rock } = this.materials;
    this.physics = new Physics(scenery.map);
    this.debris = new Debris(scene, this.physics, { brick, fence, metal, sandbag, barrel, trunk, rock, flesh: new THREE.MeshLambertMaterial({ color: FLESH }) });

    this.build(scenery.pieces);
    this.refreshAll();
    scenery.listen((_area, change) => {
      if (typeof change === "object") {
        if ("added" in change) {
          this.build(change.added);
          for (const p of change.added) this.refresh(p);
        } else if ("removed" in change) this.forget(change.removed);
        else this.onBreak(change);
      } else this.physics.groundMoved();
      if (change === "reload") this.refreshAll();
    });
  }

  // -- Building meshes ---------------------------------------------------------

  private materialOf({ kind, look }: Box): THREE.Material {
    if (look === "timber" || look === "concrete" || look === "slab" || look === "tiles") return this.materials[look];
    return this.materials[kind as Drawn];
  }

  private build(pieces: readonly Piece[]): void {
    this.buildStatic(pieces);
    for (const p of pieces) if (LOOSE.has(p.whole.kind)) this.addLoose(p);
  }

  /** Stop drawing objects that were taken off the map. They came together, so nothing else is in their meshes. */
  private forget(pieces: readonly Piece[]): void {
    const meshes = new Set<THREE.Mesh>();
    for (const p of pieces) {
      this.refresh(p);
      this.loose.get(p.id)?.root.removeFromParent();
      this.loose.delete(p.id);
      const slice = this.slices.get(p.id);
      if (slice) meshes.add(slice.mesh);
      this.slices.delete(p.id);
    }
    for (const mesh of meshes) {
      dispose(mesh);
      this.intact.delete(mesh);
    }
  }

  private buildStatic(pieces: readonly Piece[]): void {
    type Part = { piece: Piece; geometry: THREE.BufferGeometry };
    const parts = new Map<string, { material: THREE.Material; zone: number; list: Part[] }>();
    const random = seededRandom(4);
    for (const piece of pieces) {
      const { whole } = piece;
      if (LOOSE.has(whole.kind) || whole.kind === "supply") continue;
      const geometry = whole.kind === "rock" ? boulder(whole, random) : boxGeometry(piece.footed ? withFooting(whole) : whole, whole);
      const material = this.materialOf(whole);
      const zone = this.zones.indexAt(whole.x, whole.z);
      const key = `${zone},${material.id}`;
      const part = parts.get(key) ?? { material, zone, list: [] };
      parts.set(key, part);
      part.list.push({ piece, geometry });
    }
    for (const { material, zone, list } of parts.values()) {
      const mesh = new THREE.Mesh(mergeGeometries(list.map((p) => p.geometry)), material);
      mesh.castShadow = mesh.receiveShadow = material !== this.materials.glass;
      let start = 0;
      for (const { piece, geometry } of list) {
        const count = geometry.index!.count;
        this.slices.set(piece.id, { mesh, start, count });
        start += count;
      }
      this.intact.set(mesh, Uint32Array.from(mesh.geometry.index!.array));
      this.zones.addMesh(zone, mesh);
    }
  }

  private addLoose(piece: Piece): void {
    const b = piece.whole;
    const root = new THREE.Group();
    root.position.set(b.x, b.y - b.hy, b.z);
    // Crowns are wider than what they stand on, and lean.
    this.zones.add(root, b, b.kind === "trunk" ? b.hy * 2 : Math.max(b.hx, b.hz) + 1);
    const kind = b.kind as LooseKind;
    this.loose.set(piece.id, { piece, kind, root, sway: swayOf(b, true), mesh: null, crown: null });
  }

  private refreshAll(): void {
    this.debris.clear();
    for (const p of this.scenery.pieces) {
      this.refresh(p);
      if (p.whole.kind === "trunk" && !p.removed && p.broken.includes(1)) this.layLog(p);
    }
  }

  /** Redraw one object after damage. */
  private refresh(p: Piece): void {
    this.physics.setSolid(p.id, p.boxes);
    const thing = this.loose.get(p.id);
    if (thing) {
      this.refreshLoose(thing);
      return;
    }
    const slice = this.slices.get(p.id);
    if (!slice) return;
    const whole = !p.broken.includes(1);
    const index = slice.mesh.geometry.index!;
    const original = this.intact.get(slice.mesh)!;
    for (let i = slice.start; i < slice.start + slice.count; i++) index.setX(i, whole ? original[i] : 0);
    index.needsUpdate = true;
    const old = this.ruins.get(p.id);
    if (old) dispose(old);
    this.ruins.delete(p.id);
    if (whole || p.boxes.length === 0) return;
    const ruin = this.ruin(p);
    this.ruins.set(p.id, ruin);
    this.zones.add(ruin, p.whole, Math.max(p.whole.hx, p.whole.hz) + 0.5);
  }

  /** What is left of a wall. Cells next to a hole are drawn brick by brick, with some knocked out. */
  private ruin(p: Piece): THREE.Group {
    const smooth: THREE.BufferGeometry[] = [];
    const rough: THREE.BufferGeometry[] = [];
    const masonry = isMasonry(p.whole);
    const isRough = (i: number) => masonry && besideHole(p, i);
    for (const i of cellsLeft(p)) {
      const cell = drawnCell(p, i);
      if (isRough(i)) rough.push(...raggedBricks(p, i));
      // Faces between two smooth cells would show as seams.
      else smooth.push(boxGeometry(cell, p.whole, undefined, facesHidden(p, i, (k) => !p.broken[k] && !isRough(k))));
    }
    const group = new THREE.Group();
    for (const [list, material] of [
      [smooth, this.materialOf(p.whole)],
      [rough, this.materials.brick],
    ] as const) {
      if (list.length === 0) continue;
      const mesh = new THREE.Mesh(mergeGeometries(list), material);
      mesh.castShadow = mesh.receiveShadow = true;
      group.add(mesh);
    }
    return group;
  }

  private refreshLoose(t: LooseThing): void {
    const { piece, root, kind } = t;
    const b = piece.whole;
    for (const o of [t.mesh, t.crown]) if (o) dispose(o);
    t.mesh = t.crown = null;
    const damaged = piece.broken.includes(1);
    t.sway = swayOf(b, !damaged);
    if (piece.boxes.length === 0) return;

    let geometry: THREE.BufferGeometry;
    let material: THREE.Material | THREE.Material[] = this.materials[kind];
    const tree = kind === "trunk" ? this.treeOf(b) : undefined;
    if (tree) {
      geometry = treeGeometry(tree, b, 0, damaged ? standing(piece) / piece.ny : Infinity);
      material = tree.material;
    } else if (kind === "trunk") {
      geometry = trunkGeometry(b.hy * 2, piece.broken[0] ? 0 : -FOOTING / (b.hy * 2), standing(piece) / piece.ny);
      if (!damaged) {
        t.crown = this.makeCrown(b);
        t.crown.position.y = b.hy * 2;
        root.add(t.crown);
      }
    } else if (kind === "barrel") {
      geometry = new THREE.CylinderGeometry(b.hx, b.hx, b.hy * 2, 10).translate(0, b.hy, 0);
      material = [this.materials.barrel, this.materials.barrelTop, this.materials.barrelTop];
    } else {
      const parts = damaged ? cellsLeft(piece).map((i) => boxGeometry(drawnCell(piece, i), b)) : [boxGeometry(piece.footed ? withFooting(b) : b, b)];
      geometry = mergeGeometries(parts).translate(-b.x, b.hy - b.y, -b.z);
    }
    t.mesh = new THREE.Mesh(geometry, material);
    t.mesh.castShadow = t.mesh.receiveShadow = true;
    if (kind === "trunk") geometry.userData.straight = geometry.attributes.position.array.slice();
    root.add(t.mesh);
  }

  private treeOf(b: Box): OriginalTree | undefined {
    return b.tree ? this.trees[b.tree.model] : originalTree(b);
  }

  private makeCrown(b: Box): THREE.Mesh {
    const kind = (b.look ?? "palm") as TreeKind;
    let material = this.leaves.get(kind);
    if (!material) {
      material = new THREE.MeshLambertMaterial({ map: leafTexture(kind), alphaTest: 0.4 });
      weathering(material, 0.55);
      this.leaves.set(kind, material);
    }
    const mesh = new THREE.Mesh(cardGeometry(crownCards(kind, b.hy * 2, b.x)), material);
    mesh.castShadow = mesh.receiveShadow = true;
    return mesh;
  }

  /** Where a ray meets one object as it is drawn, for those that differ from their solids. */
  surface(piece: number, ray: THREE.Raycaster): { at: THREE.Vector3; normal: THREE.Vector3 } | null {
    const slice = this.slices.get(piece);
    const mesh = this.loose.get(piece)?.mesh ?? slice?.mesh;
    if (!mesh) return null;
    mesh.updateWorldMatrix(true, false);
    const { geometry } = mesh;
    const { start, count } = geometry.drawRange;
    if (slice) geometry.setDrawRange(slice.start, slice.count);
    const hit = ray.intersectObject(mesh, false)[0];
    geometry.setDrawRange(start, count);
    if (!hit?.face) return null;
    const normal = hit.face.normal.clone().transformDirection(mesh.matrixWorld);
    // The back of a leaf or a thin sheet faces away from the shooter.
    if (normal.dot(ray.ray.direction) > 0) normal.negate();
    return { at: hit.point.clone(), normal };
  }

  // -- Breaking ----------------------------------------------------------------

  private onBreak(b: Break): void {
    const p = this.scenery.pieces[b.piece];
    this.refresh(p);
    if (p.whole.kind === "trunk") {
      this.burst(p, b.cells, b);
      if (b.fell.length > 0) this.fell(p, b);
      return;
    }
    this.burst(p, b.cells, b);
    this.burst(p, b.fell, { ...b, origin: undefined, push: { x: b.push.x * 0.15, y: 0, z: b.push.z * 0.15 } });
    // Whatever is left of the object feels the hit too.
    this.nudge(p.id, p.whole.hy, b.push.x, b.push.z, 0.6);
  }

  /** Turn cells into loose chunks that fly the way they were hit. */
  private burst(p: Piece, cells: readonly number[], b: Pick<Break, "push" | "origin">): void {
    const spec = chunksOf(p.whole);
    if (!spec || cells.length === 0) return;
    // Fewer, bigger chunks when a lot breaks at once.
    const budget = Math.min(170, 240 * this.debris.room);
    const each = Math.max(1, Math.min(spec.most, Math.floor(budget / cells.length)));
    const bulk = Math.min(1.5, (spec.most / each) ** (1 / 3));
    const alongZ = p.whole.hz > p.whole.hx;
    const turn = new THREE.Quaternion().setFromAxisAngle(UP, alongZ ? Math.PI / 2 : 0);
    const spread = p.whole.kind === "trunk" ? 0.35 : 1;
    for (const i of cells) {
      const c = cellBox(p, i);
      for (let k = 0; k < each; k++) {
        const at = new THREE.Vector3(
          c.x + (Math.random() * 2 - 1) * c.hx * 0.8 * spread,
          c.y + (Math.random() * 2 - 1) * c.hy * 0.8,
          c.z + (Math.random() * 2 - 1) * c.hz * 0.8 * spread,
        );
        const size = new THREE.Vector3(...spec.size).multiplyScalar(bulk * (0.75 + Math.random() * 0.5));
        size.y = Math.min(size.y, c.hy * 1.9);
        this.debris.chunk(spec.look, { at, size, turn, velocity: throwFrom(at, b), spin: b.origin ? 12 : 5 });
      }
    }
  }

  /** The part of a tree above the cut topples as one log. */
  private fell(p: Piece, b: Break): void {
    const low = Math.min(...b.fell);
    const high = Math.max(...b.fell) + 1;
    const flat = Math.hypot(b.push.x, b.push.z) || 1;
    const force = Math.min(flat, 6);
    const dir = { x: b.push.x / flat, z: b.push.z / flat };
    const log = this.makeLog(p, low, high);
    const cell = (p.whole.hy * 2) / p.ny;
    const length = (high - low) * cell;
    log.position.set(p.whole.x, p.whole.y - p.whole.hy + (low + high) * 0.5 * cell, p.whole.z);
    // Tipping about the cut moves the middle of the log sideways as it turns.
    const rate = 0.35 + force * 0.12;
    const velocity = new THREE.Vector3(dir.x, 0, dir.z).multiplyScalar((rate * length) / 2);
    this.debris.log(log, length, high === p.ny, velocity, new THREE.Vector3(dir.z, 0, -dir.x).multiplyScalar(rate));
  }

  /** For late joiners: the tree already fell, so start it lying beside its stump. */
  private layLog(p: Piece): void {
    const low = standing(p) + 1;
    if (low >= p.ny) return;
    const push = this.scenery.pushOn(p.id);
    const flat = Math.hypot(push.x, push.z);
    const dir = flat > 0 ? new THREE.Vector3(push.x / flat, 0, push.z / flat) : new THREE.Vector3(1, 0, 0);
    const length = ((p.ny - low) * p.whole.hy * 2) / p.ny;
    const log = this.makeLog(p, low, p.ny);
    const b = p.whole;
    log.quaternion.setFromUnitVectors(UP, dir);
    log.position.set(b.x, b.y - b.hy + 0.9, b.z).addScaledVector(dir, length / 2 + 0.5);
    this.debris.log(log, length, true, new THREE.Vector3(), new THREE.Vector3());
  }

  private makeLog(p: Piece, low: number, high: number): THREE.Group {
    const height = p.whole.hy * 2;
    const middle = ((low + high) / 2 / p.ny) * height;
    const tree = this.treeOf(p.whole);
    const [from, to] = [low / p.ny, high / p.ny];
    const geometry = tree ? treeGeometry(tree, p.whole, from, high === p.ny ? Infinity : to) : trunkGeometry(height, from, to);
    const mesh = new THREE.Mesh(geometry.translate(0, -middle, 0), tree?.material ?? this.materials.trunk);
    mesh.castShadow = mesh.receiveShadow = true;
    const log = new THREE.Group().add(mesh);
    if (high === p.ny && !tree) {
      const crown = this.makeCrown(p.whole);
      crown.position.y = height - middle;
      log.add(crown);
    }
    return log;
  }

  // -- Reactions ---------------------------------------------------------------

  /** Push a tree. `strength` 1 is one rifle round when `push` is `BULLET`. */
  private nudge(piece: number, up: number, x: number, z: number, strength: number, push = BULLET): void {
    const t = this.loose.get(piece);
    if (!t?.mesh || !t.sway) return;
    const flat = Math.hypot(x, z);
    if (flat < 1e-3) return;
    const force = (push * strength) / flat;
    t.sway.strike(up, x * force, z * force);
  }

  /** A shot landed. Trees move at the point of impact, and surfaces shed a few chips. */
  shot(from: THREE.Vector3, to: THREE.Vector3, hit: string, damage: number): void {
    const dir = to.clone().sub(from).normalize();
    const kind = hit as BoxKind;
    if (kind === "trunk") {
      let best: LooseThing | null = null;
      let gap = 0.15;
      for (const t of this.loose.values()) {
        const d = t.kind === kind ? gapTo(t.piece.whole, to) : gap;
        if (d < gap) [best, gap] = [t, d];
      }
      if (best) this.nudge(best.piece.id, to.y - best.root.position.y, dir.x, dir.z, damage / 34);
    }
    const spec = CHUNKS[kind];
    if (!spec || this.debris.room < 0.3) return;
    for (let i = 0; i < 2; i++) {
      const size = new THREE.Vector3(0.05, 0.035, 0.04).multiplyScalar(0.7 + Math.random());
      const velocity = dir.clone().multiplyScalar(-1.6 - Math.random() * 2);
      velocity.add(new THREE.Vector3(Math.random() - 0.5, Math.random() * 1.6, Math.random() - 0.5).multiplyScalar(1.6));
      this.debris.chunk(spec.look, { at: to.clone().addScaledVector(dir, -0.08), size, velocity, spin: 15 });
    }
  }

  /** Something heavy hit a tree without breaking it. */
  bump(e: Extract<GameEvent, { k: "bump" }>): void {
    const b = this.scenery.pieces[e.piece]?.whole;
    if (!b) return;
    // A vehicle's weight whips the whole tree, not just the foot it touches.
    this.nudge(e.piece, b.hy, e.push.x, e.push.z, Math.hypot(e.push.x, e.push.z) * 0.6, HEAVY);
  }

  blast(at: THREE.Vector3, radius: number): void {
    this.debris.blast(at, radius);
    for (const t of this.loose.values()) {
      if (!t.sway) continue;
      const { x, z } = t.piece.whole;
      const near = 1 - Math.hypot(x - at.x, z - at.z) / (radius * 3);
      if (near <= 0) continue;
      // The wave pushes on the whole tree, and most of all on the crown. Bigger trees catch more of it,
      // and distant ones only stir.
      const size = t.sway.bulk * near * near;
      this.nudge(t.piece.id, t.piece.whole.hy * 1.7, x - at.x, z - at.z, near * 3.5 * size, HEAVY);
    }
  }

  /** Soldiers who walk into a tree shove it once as they make contact. */
  private touch(states: readonly SoldierState[], dt: number): void {
    states.forEach((s, i) => {
      if (s.hidden) {
        delete this.last[i];
        return;
      }
      const was = this.last[i] ?? s;
      const [vx, vz] = [(s.x - was.x) / dt, (s.z - was.z) / dt];
      const speed = Math.hypot(vx, vz);
      this.last[i] = { x: s.x, z: s.z };
      if (s.life !== Life.Active || speed > 12) return;
      const before = this.touching[i];
      const now = (this.touching[i] = new Set<number>());
      for (const { piece } of solidsAround(this.scenery.map, s.x, s.z, 0.42)) {
        const t = piece === undefined ? undefined : this.loose.get(piece);
        if (!t?.sway || now.has(t.piece.id)) continue;
        const b = t.piece.whole;
        const [dx, dz] = [b.x - s.x, b.z - s.z];
        if (Math.abs(dx) >= b.hx + 0.42 || Math.abs(dz) >= b.hz + 0.42) continue;
        if (before?.has(t.piece.id)) {
          now.add(t.piece.id);
          continue;
        }
        const into = vx * Math.sign(dx) * (Math.abs(dx) > b.hx ? 1 : 0) + vz * Math.sign(dz) * (Math.abs(dz) > b.hz ? 1 : 0);
        if (into < 0.4) continue;
        now.add(t.piece.id);
        this.nudge(t.piece.id, s.y + 1.1 - t.root.position.y, vx, vz, speed, BUMP);
      }
    });
    this.last.length = states.length;
  }

  update(dt: number, states: readonly SoldierState[], cars: readonly CarState[] = []): void {
    if (dt > 0) this.touch(states, dt);
    for (const t of this.loose.values()) {
      if (!t.sway?.awake) continue;
      t.sway.update(dt);
      this.bendTree(t, t.sway);
    }
    this.physics.update(dt, states, cars, this.debris.busy);
    this.debris.update(dt);
  }

  private bendTree(t: LooseThing, sway: TreeSway): void {
    if (!t.mesh) return;
    const p = t.mesh.geometry.attributes.position;
    const straight = t.mesh.geometry.userData.straight as Float32Array;
    const top = sway.offset(1);
    const tip = sway.tip;
    for (let i = 0; i < p.count; i++) {
      const y = straight[i * 3 + 1];
      const o = sway.offset(y / sway.height);
      // Original trees go on above the trunk.
      const above = Math.max(0, y - sway.height);
      p.setX(i, straight[i * 3] + o.x + tip.x * above);
      p.setZ(i, straight[i * 3 + 2] + o.z + tip.z * above);
    }
    p.needsUpdate = true;
    if (!t.crown) return;
    t.crown.position.x = top.x;
    t.crown.position.z = top.z;
    t.crown.rotation.set(tip.z * 1.6, 0, -tip.x * 1.6);
  }
}

const UP = new THREE.Vector3(0, 1, 0);

const swayOf = (b: Box, crown: boolean): TreeSway | null => (b.kind === "trunk" ? new TreeSway(b.hy * 2, crown) : null);

/** Cells of a trunk still standing below the lowest cut. */
function standing(p: Piece): number {
  const cut = p.broken.indexOf(1);
  return cut < 0 ? p.ny : cut;
}

/** A cell as drawn: the bottom row of anything built on the ground carries on below it. */
const drawnCell = (p: Piece, i: number): Box => {
  const cell = cellBox(p, i);
  return p.footed && cellIndex(p, i)[1] === 0 ? withFooting(cell) : cell;
};

const cellsLeft = (p: Piece): number[] => [...p.broken.keys()].filter((i) => !p.broken[i]);

/** Chunk velocity: outward from an explosion, or along the hit with some scatter. */
function throwFrom(at: THREE.Vector3, { push, origin }: Pick<Break, "push" | "origin">): THREE.Vector3 {
  const loose = () => (Math.random() - 0.5) * 2;
  if (!origin) {
    return new THREE.Vector3(push.x * 1.8 + loose() * 0.8, push.y * 1.8 + Math.random() * 1.2, push.z * 1.8 + loose() * 0.8);
  }
  const v = at.clone().sub(new THREE.Vector3(origin.x, origin.y - 0.15, origin.z));
  const speed = 13 / (0.8 + v.length() * 0.5);
  return v.normalize().multiplyScalar(speed * (0.6 + Math.random() * 0.8)).add(new THREE.Vector3(loose(), 0.4 + Math.random() * 2, loose()));
}

function dispose(o: THREE.Object3D): void {
  o.removeFromParent();
  o.traverse((child) => {
    if (child instanceof THREE.Mesh) (child.geometry as THREE.BufferGeometry).dispose();
  });
}

/** Which faces of a cell touch a cell that `covers` them, in BoxGeometry order: +x, -x, +y, -y, +z, -z. */
function facesHidden(p: Piece, cell: number, covers: (cell: number) => boolean): boolean[] {
  const [x, y, z] = cellIndex(p, cell);
  const row = p.nx * p.ny;
  return [
    x + 1 < p.nx && covers(cell + 1),
    x > 0 && covers(cell - 1),
    y + 1 < p.ny && covers(cell + p.nx),
    y > 0 && covers(cell - p.nx),
    z + 1 < p.nz && covers(cell + row),
    z > 0 && covers(cell - row),
  ];
}

function besideHole(p: Piece, i: number): boolean {
  const [x, y, z] = cellIndex(p, i);
  const gone = (a: number, b: number, c: number) =>
    a >= 0 && b >= 0 && c >= 0 && a < p.nx && b < p.ny && c < p.nz && p.broken[a + p.nx * (b + p.ny * c)] === 1;
  return gone(x - 1, y, z) || gone(x + 1, y, z) || gone(x, y - 1, z) || gone(x, y + 1, z) || gone(x, y, z - 1) || gone(x, y, z + 1);
}

/** Three courses of bricks filling one cell, with random gaps where they face a hole. */
function raggedBricks(p: Piece, cell: number): THREE.BufferGeometry[] {
  const box = cellBox(p, cell);
  const random = seededRandom(p.id * 7919 + cell);
  const out: THREE.BufferGeometry[] = [];
  const alongZ = p.whole.hz > p.whole.hx;
  const [ix, iy, iz] = cellIndex(p, cell);
  const columns = alongZ ? p.nz : p.nx;
  const column = alongZ ? iz : ix;
  const gone = (c: number, r: number) =>
    c >= 0 && r >= 0 && c < columns && r < p.ny && p.broken[alongZ ? p.nx * (r + p.ny * c) : c + p.nx * r] === 1;
  const [courses, across] = [3, 3];
  const half = alongZ ? box.hz : box.hx;
  if (iy === 0 && p.footed) {
    const footing = { ...box, y: box.y - box.hy - FOOTING / 2, hy: FOOTING / 2 };
    out.push(boxGeometry(footing, p.whole, TILE.brick));
  }
  for (let r = 0; r < courses; r++) {
    for (let c = 0; c < across; c++) {
      const exposed =
        (c === 0 && gone(column - 1, iy)) ||
        (c === across - 1 && gone(column + 1, iy)) ||
        (r === courses - 1 && gone(column, iy + 1)) ||
        (r === 0 && gone(column, iy - 1));
      if (exposed && random() < 0.5) continue;
      const along = ((c + 0.5) / across) * 2 * half - half;
      const brick: Box = {
        ...box,
        x: box.x + (alongZ ? 0 : along),
        y: box.y - box.hy + ((r + 0.5) / courses) * 2 * box.hy,
        z: box.z + (alongZ ? along : 0),
        hx: alongZ ? box.hx * 0.97 : half / across,
        hy: box.hy / courses,
        hz: alongZ ? half / across : box.hz * 0.97,
      };
      out.push(boxGeometry(brick, p.whole, TILE.brick));
    }
  }
  return out;
}

/** A box whose texture lines up with the object or building it is part of, at the same density everywhere. */
function boxGeometry(b: Box, whole: Box, tile = TILE[b.kind as Drawn], hidden?: boolean[]): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(b.hx * 2, b.hy * 2, b.hz * 2).translate(b.x, b.y, b.z);
  const { position: p, normal: n, uv } = g.attributes;
  const from = whole.foot === undefined ? { x: whole.x - whole.hx, y: whole.y - whole.hy, z: whole.z - whole.hz } : { x: 0, y: whole.foot, z: 0 };
  for (let i = 0; i < p.count; i++) {
    const [x, y, z] = [p.getX(i) - from.x, p.getY(i) - from.y, p.getZ(i) - from.z];
    if (Math.abs(n.getY(i)) > 0.5) uv.setXY(i, x / tile, z / tile);
    else uv.setXY(i, (Math.abs(n.getX(i)) > 0.5 ? z : x) / tile, y / tile);
  }
  if (hidden) g.setIndex(Array.from(g.index!.array).filter((_, i) => !hidden[Math.floor(i / 6)]));
  return g;
}

/** The part of a tapered trunk between two fractions of its height. Starts at the ground. */
function trunkGeometry(height: number, from: number, to: number): THREE.BufferGeometry {
  const radius = (f: number) => 0.22 - 0.09 * f;
  const length = (to - from) * height;
  const g = new THREE.CylinderGeometry(radius(to), radius(from), length, 6, Math.max(1, Math.round(length)));
  return g.translate(0, from * height + length / 2, 0);
}

/** How high each kind of tree reaches, crown and all, compared with its trunk. */
const REACH: Record<TreeKind, number> = { pine: 1.17, oak: 1.4, cypress: 1.15, palm: 1, dead: 1.4 };

/** The original model for this tree, if there is one. Each spot always gets the same. */
function originalTree(b: Box): OriginalTree | undefined {
  const list = originalTrees((b.look ?? "palm") as TreeKind);
  return list[Math.floor(Math.abs(b.x * 7.3 + b.z * 3.1)) % list.length];
}

/** The part of an original tree between two fractions of the trunk's height. */
function treeGeometry({ geometry }: OriginalTree, b: Box, from: number, to: number): THREE.BufferGeometry {
  const height = b.hy * 2;
  const { scale, turn } = b.tree ?? { scale: height * REACH[b.look as TreeKind], turn: b.x + b.z };
  const g = geometry.clone().rotateY(turn).scale(scale, scale, scale);
  if (from > 0) cutBelow(g, from * height, 1);
  if (to < Infinity) cutBelow(g, to * height, -1);
  return g;
}

/** Remove what lies below a height, or above it when `side` is -1. */
function cutBelow(g: THREE.BufferGeometry, height: number, side: 1 | -1): void {
  const names = ["position", ...Object.keys(g.attributes).filter((n) => n !== "position")];
  const old = names.map((n) => g.attributes[n]);
  const out: number[][] = names.map(() => []);
  const index = g.index;
  const corners = index ? index.count : old[0].count;
  const read = (i: number) => old.map((a) => Array.from({ length: a.itemSize }, (_, k) => a.getComponent(index ? index.getX(i) : i, k)));
  const over = (v: number[][]) => (v[0][1] - height) * side;
  const groups = g.groups.map((group) => ({ ...group, from: 0 }));
  for (let i = 0; i < corners; i += 3) {
    for (const group of groups) if (group.start === i) group.from = out[0].length / 3;
    const triangle = [read(i), read(i + 1), read(i + 2)];
    const kept = triangle.flatMap((a, k) => {
      const b = triangle[(k + 1) % 3];
      const [da, db] = [over(a), over(b)];
      const own = da >= 0 ? [a] : [];
      if (da >= 0 === db >= 0) return own;
      return [...own, a.map((list, n) => list.map((v, c) => v + (b[n][c] - v) * (da / (da - db))))];
    });
    for (let k = 2; k < kept.length; k++) for (const v of [kept[0], kept[k - 1], kept[k]]) v.forEach((list, n) => out[n].push(...list));
  }
  g.setIndex(null);
  g.clearGroups();
  groups.forEach(({ from, materialIndex }, i) => g.addGroup(from, (groups[i + 1]?.from ?? out[0].length / 3) - from, materialIndex));
  names.forEach((n, k) => g.setAttribute(n, new THREE.Float32BufferAttribute(out[k], old[k].itemSize)));
}

/** Flat cards for a tree's crown. The origin is the top of the trunk. */
export function crownCards(kind: TreeKind, height: number, turn: number): THREE.BufferGeometry[] {
  const cards: THREE.BufferGeometry[] = [];
  /** Upright cards crossing at the trunk. */
  const upright = (count: number, w: number, h: number, middle: number) => {
    for (let i = 0; i < count; i++) {
      cards.push(new THREE.PlaneGeometry(w, h).rotateY((i / count) * Math.PI + turn).translate(0, middle, 0));
    }
  };
  switch (kind) {
    case "palm":
      for (let i = 0; i < 9; i++) {
        const leaf = new THREE.PlaneGeometry(2.7, 0.95, 3, 1);
        leaf.translate(1.35, 0, 0);
        const p = leaf.attributes.position;
        for (let k = 0; k < p.count; k++) p.setZ(k, -((p.getX(k) / 2.7) ** 2) * (0.9 + (i % 3) * 0.45));
        leaf.rotateX(-Math.PI / 2);
        leaf.rotateY((i / 9) * Math.PI * 2 + turn);
        cards.push(leaf);
      }
      break;
    case "pine":
      upright(3, height * 0.52, height * 0.95, -height * 0.31);
      break;
    case "cypress":
      upright(3, height * 0.6, height * 0.62, -height * 0.17);
      break;
    case "dead":
      upright(2, height * 0.75, height * 0.7, height * 0.15);
      break;
    case "oak": {
      const size = height * 0.55;
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * Math.PI * 2 + turn;
        const out = i === 0 ? 0 : size * 0.38;
        for (const spin of [0, Math.PI / 2]) {
          cards.push(
            new THREE.PlaneGeometry(size, size)
              .rotateX(0.25 * ((i % 3) - 1))
              .rotateY(a + spin)
              .translate(Math.cos(a) * out, size * (i === 0 ? 0.28 : 0.02 + (i % 2) * 0.12), Math.sin(a) * out),
          );
        }
      }
    }
  }
  return cards;
}

/** A box with its top pinched and corners jittered, close to its collision shape. */
function boulder(b: Box, random: () => number): THREE.BufferGeometry {
  const [w, h, d] = [b.hx * 2, b.hy * 2, b.hz * 2];
  const g = new THREE.BoxGeometry(w, h, d, 2, 2, 2);
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) * Math.max(w, d)) / TILE.rock, (uv.getY(i) * (Math.abs(g.attributes.normal.getY(i)) > 0.5 ? d : h)) / TILE.rock);
  const p = g.attributes.position;
  const moved = new Map<string, [number, number, number]>();
  for (let i = 0; i < p.count; i++) {
    const [x, y, z] = [p.getX(i), p.getY(i), p.getZ(i)];
    const key = `${x.toFixed(2)},${y.toFixed(2)},${z.toFixed(2)}`;
    let to = moved.get(key);
    if (!to) {
      const pinch = y > h * 0.4 ? 0.72 : y > -h * 0.1 ? 0.98 : 1.06;
      const j = () => (random() - 0.5) * 0.24;
      to = [x * (pinch + j()), y * (y > 0 ? 1 + j() * 0.5 : 1), z * (pinch + j())];
      moved.set(key, to);
    }
    // The underside reaches below any crater dug beside it.
    p.setXYZ(i, to[0], y < -h * 0.4 ? to[1] - FOOTING : to[1], to[2]);
  }
  g.computeVertexNormals();
  return g.translate(b.x, b.y, b.z);
}

/** Leaf cards, visible from both sides and lit like the ground they grow from. */
export function cardGeometry(list: THREE.BufferGeometry[]): THREE.BufferGeometry {
  // Each card gets a reversed twin, because a double-sided material would darken the back.
  const backs = list.map((card) => {
    const back = card.clone();
    back.setIndex(Array.from(card.index!.array).reverse());
    return back;
  });
  const g = mergeGeometries([...list, ...backs]);
  const normal = g.attributes.normal;
  for (let i = 0; i < normal.count; i++) normal.setXYZ(i, 0, 1, 0);
  return g;
}
