import * as THREE from "three";
import { closeForDrivers, closeForWalkers, roadsOf, type Traffic } from "../shared/driver";
import { type GameMap, standingHeight, terrainHeight } from "../shared/map";
import { distance2d, type Vec3 } from "../shared/math";
import { NavGrid, type Point, type Waypoint } from "../shared/nav";
import type { Area } from "../shared/scenery";
import { VAULT_TOP } from "../shared/vault";

/** Seconds a route is kept while its end stays put. */
const REPLAN = 0.8;
/** Metres between points on the ribbon, and how far it floats so that bumps don't swallow it. */
const STEP = 0.6;
const LIFT = 0.09;
const WIDTH = { walk: 0.3, drive: 0.7 };

export interface PathStyle {
  color: string;
  /** Leave room for a vehicle, whose id this is, rather than for someone on foot. */
  drive?: number;
  /** For a route that isn't decided yet. */
  faint?: boolean;
  /** The way to go, for callers who know it. It is searched for otherwise. */
  route?: readonly Waypoint[];
}

interface Line {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  /** Centre of the ribbon at each step, and which one the traveller has reached. */
  steps: Point[];
  reached: number;
  goal: Point;
  plannedAt: number;
  key: string;
  drawn: boolean;
}

/** Lines along the ground that show where someone is about to go. Call `draw` every frame for each one wanted. */
export class GroundPaths {
  private readonly lines = new Map<string, Line>();
  private readonly walkers: NavGrid;
  /** Built when somebody first drives. */
  private drivers: NavGrid | null = null;
  private readonly chevrons = chevronTexture();
  private cars: (Traffic & { id: number })[] = [];
  private guns: readonly Point[] = [];
  private now = 0;
  /** Searches can be slow on open maps, so only one runs per frame. */
  private searched = false;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly map: GameMap,
  ) {
    this.walkers = new NavGrid(map, undefined, undefined, true);
  }

  /** Something broke, so ways may have opened. */
  mapChanged(area: Area): void {
    this.walkers.refresh(area);
    this.drivers?.refresh(area);
  }

  /** What stands in the way right now. Call once per frame, before drawing. */
  begin(dt: number, cars: (Traffic & { id: number })[], guns: readonly Point[]): void {
    this.now += dt;
    this.searched = false;
    this.cars = cars;
    this.guns = guns;
    this.chevrons.offset.y = -((this.now * 1.6) % 1);
  }

  draw(key: string, from: Vec3, to: Point, style: PathStyle): void {
    let line = this.lines.get(key);
    const kind = `${style.drive ?? "walk"}`;
    const stale = !line || line.key !== kind || distance2d(line.goal, to) > 0.3 || this.now - line.plannedAt > REPLAN;
    if (stale && (style.route || !this.searched)) {
      const route = style.route ?? this.search(from, to, style.drive);
      line ??= this.add(key);
      line.key = kind;
      line.goal = { x: to.x, z: to.z };
      line.plannedAt = this.now;
      this.lay(line, from, route, style.drive === undefined ? WIDTH.walk : WIDTH.drive);
    }
    if (!line) return;
    line.drawn = true;
    // Rub out the part already covered.
    const near = (i: number) => distance2d(line.steps[i], from);
    while (line.reached + 1 < line.steps.length && near(line.reached + 1) <= near(line.reached)) line.reached++;
    line.mesh.geometry.setDrawRange(line.reached * 6, Infinity);
    line.mesh.material.color.set(style.color);
    line.mesh.material.opacity = style.faint ? 0.4 : 0.85;
  }

  /** Take away every line that wasn't drawn this frame. */
  end(): void {
    for (const [key, line] of this.lines) {
      if (!line.drawn) this.remove(key, line);
      line.drawn = false;
    }
  }

  dispose(): void {
    for (const [key, line] of this.lines) this.remove(key, line);
    this.chevrons.dispose();
  }

  private search(from: Point, to: Point, drive?: number): readonly Waypoint[] {
    this.searched = true;
    if (drive === undefined) {
      closeForWalkers(this.walkers, this.cars, this.guns);
      return this.walkers.findPath(from, to) ?? [];
    }
    this.drivers ??= roadsOf(this.map);
    closeForDrivers(this.drivers, this.cars.filter((c) => c.id !== drive));
    return this.drivers.findPath(from, to) ?? [];
  }

  private add(key: string): Line {
    const material = new THREE.MeshBasicMaterial({
      map: this.chevrons,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
      polygonOffset: true,
      polygonOffsetFactor: -8,
      polygonOffsetUnits: -8,
    });
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), material);
    mesh.frustumCulled = false;
    this.scene.add(mesh);
    const line = { mesh, steps: [], reached: 0, goal: { x: 0, z: 0 }, plannedAt: 0, key: "", drawn: false };
    this.lines.set(key, line);
    return line;
  }

  private remove(key: string, { mesh }: Line): void {
    this.scene.remove(mesh);
    mesh.geometry.dispose();
    mesh.material.dispose();
    this.lines.delete(key);
  }

  /** Drape a ribbon over the ground along the route. */
  private lay(line: Line, from: Vec3, route: readonly Waypoint[], width: number): void {
    const steps: Waypoint[] = [{ x: from.x, z: from.z }];
    for (const p of route) {
      const a = steps[steps.length - 1];
      const count = Math.max(1, Math.ceil(distance2d(a, p) / STEP));
      for (let i = 1; i <= count; i++) steps.push({ x: a.x + ((p.x - a.x) * i) / count, z: a.z + ((p.z - a.z) * i) / count, over: p.over });
    }
    line.steps = steps;
    line.reached = 0;
    const position = new Float32Array(steps.length * 6);
    const uv = new Float32Array(steps.length * 4);
    const index: number[] = [];
    // Chevrons keep their place on the ground as the start moves, because they are counted from the end.
    let left = 0;
    let y = from.y;
    for (let i = steps.length - 1; i >= 0; i--) {
      if (i < steps.length - 1) left += distance2d(steps[i], steps[i + 1]);
      uv.set([0, -left / (width * 2), 1, -left / (width * 2)], i * 4);
    }
    steps.forEach((p, i) => {
      const [a, b] = [steps[Math.max(0, i - 1)], steps[Math.min(steps.length - 1, i + 1)]];
      const len = distance2d(a, b) || 1;
      const [sx, sz] = [((a.z - b.z) / len) * (width / 2), ((b.x - a.x) / len) * (width / 2)];
      // Up and over what will be vaulted.
      y = standingHeight(this.map, p.x, p.z, p.over ? Math.max(y, terrainHeight(this.map, p.x, p.z) + VAULT_TOP) : y);
      for (const [n, side] of [-1, 1].entries()) {
        const [x, z] = [p.x + sx * side, p.z + sz * side];
        position.set([x, standingHeight(this.map, x, z, y) + LIFT, z], i * 6 + n * 3);
      }
      if (i > 0) index.push(i * 2 - 2, i * 2 - 1, i * 2, i * 2, i * 2 - 1, i * 2 + 1);
    });
    line.mesh.geometry.dispose();
    line.mesh.geometry = new THREE.BufferGeometry()
      .setAttribute("position", new THREE.BufferAttribute(position, 3))
      .setAttribute("uv", new THREE.BufferAttribute(uv, 2))
      .setIndex(index);
  }
}

/** Arrow heads pointing along the way, white so that the line's color shows. */
function chevronTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 64;
  const g = canvas.getContext("2d");
  if (!g) throw new Error("2D canvas is unavailable");
  g.fillStyle = "rgba(255, 255, 255, 0.28)";
  g.fillRect(0, 0, 64, 64);
  g.fillStyle = "#fff";
  g.beginPath();
  for (const [x, y] of [[0, 44], [32, 12], [64, 44], [64, 62], [32, 30], [0, 62]]) g.lineTo(x, y);
  g.fill();
  const t = new THREE.CanvasTexture(canvas);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}
