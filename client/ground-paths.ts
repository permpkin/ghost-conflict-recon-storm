import * as THREE from "three";
import { closeForDrivers, closeForWalkers, roadsOf, type Traffic } from "../shared/driver";
import { type GameMap, standingHeight, terrainHeight } from "../shared/map";
import { distance2d, type Vec3 } from "../shared/math";
import { type Nav, navFor, type Point, type Waypoint } from "../shared/nav";
import type { Area } from "../shared/scenery";
import { VAULT_TOP } from "../shared/vault";

/** Seconds a route is kept while its end stays put: the stretch under way, and those after it. */
const REPLAN = { now: 0.8, later: 5 };
/** A way that ends further than this from where it should lead doesn't get there. */
const OFF_TARGET = 8;
/** How far from open ground a place to go may be picked: on foot, and at the wheel. */
const SNAP = { walk: 3, drive: 8 };
/** Metres between points on the ribbon, and how far it floats so that bumps don't swallow it. */
const STEP = 0.6;
const LIFT = 0.09;
const WIDTH = { walk: 0.3, drive: 0.7 };

export interface PathStyle {
  color: string;
  /** Leave room for a vehicle, whose id this is, rather than for someone on foot. */
  drive?: number;
  /** The way to go, for callers who know it. It is searched for otherwise. */
  route?: readonly Waypoint[];
}

/** The way from one place to the next. */
interface Leg {
  /** Where it starts, or null when it starts at the traveller. */
  start: Point | null;
  to: Point;
  /** Null when there is no way. */
  route: readonly Waypoint[] | null;
  plannedAt: number;
}

/** What is left of someone's way. */
export interface Way {
  points: readonly Point[];
  /** Number of the first place that can't be reached, or null. */
  blockedAt: number | null;
}

interface Line {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  /** Centre of the ribbon at each step, and which one the traveller has reached. */
  steps: Point[];
  reached: number;
  legs: Leg[];
  key: string;
  drawn: boolean;
}

/** Lines along the ground that show where someone is about to go. Call `draw` every frame for each one wanted. */
export class GroundPaths {
  private readonly lines = new Map<string, Line>();
  private readonly walkers: Nav;
  /** Built when somebody first drives. */
  private drivers: Nav | null = null;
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
    this.walkers = navFor(map, undefined, undefined, true);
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

  /** Show the way through all of `stops`, in order. */
  draw(key: string, from: Vec3, stops: readonly Point[], style: PathStyle): void {
    let line = this.lines.get(key);
    const kind = `${style.drive ?? "walk"}`;
    const old = line?.key === kind ? line.legs : [];
    let changed = old.length !== stops.length;
    const legs = stops.map((to, i): Leg | null => {
      const start = i === 0 ? null : stops[i - 1];
      // Once a place is passed, the way on from there becomes the one under way.
      const leg = old.find((l) => isSame(l.to, to) && (!start || (l.start !== null && isSame(l.start, start))));
      if (leg && this.now - leg.plannedAt <= (start ? REPLAN.later : REPLAN.now)) return leg;
      if (!style.route && this.searched) return leg ?? null;
      changed = true;
      return { start, to, route: style.route ?? this.search(start ?? from, to, style.drive), plannedAt: this.now };
    });
    changed ||= legs.some((l, i) => l !== old[i]);
    if (changed) {
      line ??= this.add(key);
      line.key = kind;
      line.legs = legs.filter((l) => l !== null);
      // Until every stretch is known, the last complete line stays.
      if (line.legs.length === stops.length) this.lay(line, from, style.drive === undefined ? WIDTH.walk : WIDTH.drive);
    }
    if (!line) return;
    line.drawn = true;
    // Rub out the part already covered.
    const near = (i: number) => distance2d(line.steps[i], from);
    while (line.reached + 1 < line.steps.length && near(line.reached + 1) <= near(line.reached)) line.reached++;
    line.mesh.geometry.setDrawRange(line.reached * 6, Infinity);
    line.mesh.material.color.set(style.color);
    line.mesh.material.opacity = 0.85;
  }

  /** The line drawn for this key, for showing elsewhere. */
  wayOf(key: string): Way | null {
    const line = this.lines.get(key);
    if (!line) return null;
    const blocked = line.legs.findIndex((l) => l.route === null);
    return { points: line.steps.slice(line.reached), blockedAt: blocked < 0 ? null : blocked };
  }

  /** The nearest spot someone could stand on, or a vehicle could stop at. */
  openSpot(at: Vec3, drive: boolean): Vec3 | null {
    const spot = drive ? this.roads().nearestOpen(at, SNAP.drive) : this.walkers.nearestOpen(at, SNAP.walk);
    return spot && { x: spot.x, y: spot.y ?? standingHeight(this.map, spot.x, spot.z, at.y), z: spot.z };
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

  private search(from: Point, to: Point, drive?: number): readonly Waypoint[] | null {
    this.searched = true;
    if (drive === undefined) {
      closeForWalkers(this.walkers, this.cars, this.guns);
      return this.walkers.findPath(from, to);
    }
    const roads = this.roads();
    closeForDrivers(roads, this.cars.filter((c) => c.id !== drive));
    const route = roads.findPath(from, to);
    const end = route?.at(-1);
    return end && distance2d(end, to) > OFF_TARGET ? null : route;
  }

  private roads(): Nav {
    return (this.drivers ??= roadsOf(this.map));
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
    const line = { mesh, steps: [], reached: 0, legs: [], key: "", drawn: false };
    this.lines.set(key, line);
    return line;
  }

  private remove(key: string, { mesh }: Line): void {
    this.scene.remove(mesh);
    mesh.geometry.dispose();
    mesh.material.dispose();
    this.lines.delete(key);
  }

  /** Drape a ribbon over the ground along the route, as far as there is a way. */
  private lay(line: Line, from: Vec3, width: number): void {
    const steps: Waypoint[] = [{ x: from.x, z: from.z }];
    const blocked = line.legs.findIndex((l) => l.route === null);
    for (const p of line.legs.slice(0, blocked < 0 ? undefined : blocked).flatMap((l) => l.route ?? [])) {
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

const isSame = (a: Point, b: Point) => distance2d(a, b) < 0.3 && Math.abs((a.y ?? 0) - (b.y ?? 0)) < 1;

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
