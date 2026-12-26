import * as THREE from "three";
import { closeForDrivers, closeForWalkers, roadsOf, type Traffic } from "../shared/driver";
import { type GameMap, standingHeight, terrainHeight } from "../shared/map";
import { distance2d, type Vec3 } from "../shared/math";
import { type Nav, navFor, type Point, type Waypoint } from "../shared/nav";
import { roomFor, type VehicleKind } from "../shared/vehicle";
import type { Area } from "../shared/scenery";
import { VAULT_TOP } from "../shared/vault";
import { drawnRatio } from "./resolution";

/** Seconds a route is kept while its end stays put: the stretch under way, and those after it. */
const REPLAN = { now: 0.8, later: 5 };
/** A way that ends further than this from where it should lead doesn't get there. */
const OFF_TARGET = 8;
/** How far from open ground a place to go may be picked: on foot, and at the wheel. */
const SNAP = { walk: 3, drive: 8 };
/** Metres between points on the line, and how far it floats so that bumps don't swallow it. */
const STEP = 0.6;
const LIFT = 0.09;
/** Metres. Far away a line stays at least this many pixels wide. */
const WIDTH = { walk: 0.035, drive: 0.06 };
const THINNEST = 1.6;
/** Metres from one dash to the next, and how fast they drift along, in metres a second. */
const DASH = 0.8;
const DRIFT = 0.5;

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
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  /** The line at each step, and which one the traveller has reached. */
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
  private readonly drivers = new Map<number, Nav>();
  /** Shared by all lines, so that they drift together. */
  private readonly drift = { value: 0 };
  private readonly pixels = { value: 1 };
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
    for (const nav of this.drivers.values()) nav.refresh(area);
  }

  /** What stands in the way right now. Call once per frame, before drawing. */
  begin(dt: number, cars: (Traffic & { id: number })[], guns: readonly Point[]): void {
    this.now += dt;
    this.searched = false;
    this.cars = cars;
    this.guns = guns;
    this.drift.value = ((this.now * DRIFT) / DASH) % 1;
    // At a coarse resolution, count the pixels that are drawn, so that no line gets thinner than one.
    this.pixels.value = innerHeight * Math.min(1, drawnRatio());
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
      if (line.legs.length === stops.length) this.lay(line, from);
    }
    if (!line) return;
    line.drawn = true;
    // Rub out the part already covered.
    const near = (i: number) => distance2d(line.steps[i], from);
    while (line.reached + 1 < line.steps.length && near(line.reached + 1) <= near(line.reached)) line.reached++;
    line.mesh.geometry.setDrawRange(line.reached * 6, Infinity);
    line.mesh.material.uniforms.color.value.set(style.color);
    line.mesh.material.uniforms.width.value = style.drive === undefined ? WIDTH.walk : WIDTH.drive;
  }

  /** The line drawn for this key, for showing elsewhere. */
  wayOf(key: string): Way | null {
    const line = this.lines.get(key);
    if (!line) return null;
    const blocked = line.legs.findIndex((l) => l.route === null);
    return { points: line.steps.slice(line.reached), blockedAt: blocked < 0 ? null : blocked };
  }

  /** The nearest spot someone could stand on, or a vehicle could stop at. */
  openSpot(at: Vec3, drive?: number): Vec3 | null {
    const spot = drive !== undefined ? this.roads(this.kindOf(drive)).nearestOpen(at, SNAP.drive) : this.walkers.nearestOpen(at, SNAP.walk);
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
  }

  private search(from: Point, to: Point, drive?: number): readonly Waypoint[] | null {
    this.searched = true;
    if (drive === undefined) {
      closeForWalkers(this.walkers, this.cars, this.guns);
      return this.walkers.findPath(from, to);
    }
    const kind = this.kindOf(drive);
    const roads = this.roads(kind);
    closeForDrivers(roads, this.cars.filter((c) => c.id !== drive), kind);
    const route = roads.findPath(from, to);
    const end = route?.at(-1);
    return end && distance2d(end, to) > OFF_TARGET ? null : route;
  }

  private kindOf(car: number): VehicleKind {
    return this.cars.find((c) => c.id === car)?.kind ?? "jeep";
  }

  private roads(kind: VehicleKind): Nav {
    const room = roomFor(kind);
    const roads = this.drivers.get(room) ?? roadsOf(this.map, kind);
    this.drivers.set(room, roads);
    return roads;
  }

  private add(key: string): Line {
    const material = new THREE.ShaderMaterial({
      uniforms: { color: { value: new THREE.Color() }, width: { value: WIDTH.walk }, drift: this.drift, pixels: this.pixels },
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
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

  /** Drape a line over the ground along the route, as far as there is a way. */
  private lay(line: Line, from: Vec3): void {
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
    // The way ahead, turned around for the second edge so that the shader puts it on the other side.
    const along = new Float32Array(steps.length * 6);
    const left = new Float32Array(steps.length * 2);
    const index: number[] = [];
    // Dashes keep their place on the ground as the start moves, because they are counted from the end.
    for (let i = steps.length - 2; i >= 0; i--) left.fill(left[i * 2 + 2] + distance2d(steps[i], steps[i + 1]), i * 2, i * 2 + 2);
    let y = from.y;
    const path = steps.map((p) => {
      // Up and over what will be vaulted.
      y = standingHeight(this.map, p.x, p.z, p.over ? Math.max(y, terrainHeight(this.map, p.x, p.z) + VAULT_TOP) : y);
      return new THREE.Vector3(p.x, y + LIFT, p.z);
    });
    path.forEach((p, i) => {
      const ahead = path[Math.min(path.length - 1, i + 1)].clone().sub(path[Math.max(0, i - 1)]).normalize();
      p.toArray(position, i * 6);
      p.toArray(position, i * 6 + 3);
      ahead.toArray(along, i * 6);
      ahead.negate().toArray(along, i * 6 + 3);
      if (i > 0) index.push(i * 2 - 2, i * 2 - 1, i * 2, i * 2, i * 2 - 1, i * 2 + 1);
    });
    line.mesh.geometry.dispose();
    line.mesh.geometry = new THREE.BufferGeometry()
      .setAttribute("position", new THREE.BufferAttribute(position, 3))
      .setAttribute("along", new THREE.BufferAttribute(along, 3))
      .setAttribute("left", new THREE.BufferAttribute(left, 1))
      .setIndex(index);
  }
}

const isSame = (a: Point, b: Point) => distance2d(a, b) < 0.3 && Math.abs((a.y ?? 0) - (b.y ?? 0)) < 1;

const VERTEX = /* glsl */ `
  attribute vec3 along;
  attribute float left;
  uniform float width;
  uniform float pixels;
  varying float vLeft;
  void main() {
    vec4 at = modelViewMatrix * vec4(position, 1.0);
    float pixel = 2.0 * max(-at.z, 0.0) / (projectionMatrix[1][1] * pixels);
    float reach = max(width, pixel * ${THINNEST.toFixed(1)}) * 0.5;
    // Turned to the camera, or stretches that cross the view would be too flat to see. Raised to stay clear of the ground.
    at.xyz += (modelViewMatrix * vec4(0.0, reach, 0.0, 0.0)).xyz;
    at.xyz += normalize(cross(at.xyz, (modelViewMatrix * vec4(along, 0.0)).xyz)) * reach;
    vLeft = left;
    gl_Position = projectionMatrix * at;
  }
`;

/** Dashes that drift toward the end. Where they are too small to tell apart they blend into a faint line. */
const FRAGMENT = /* glsl */ `
  uniform vec3 color;
  uniform float drift;
  varying float vLeft;
  void main() {
    float at = vLeft / ${DASH.toFixed(2)};
    float blur = fwidth(at);
    float off = abs(fract(at + drift) - 0.5);
    float dash = 1.0 - smoothstep(0.28 - blur * 0.5, 0.28 + blur * 0.5, off);
    gl_FragColor = vec4(color, 0.9 * mix(dash, 0.56, smoothstep(0.4, 1.0, blur)));
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;
