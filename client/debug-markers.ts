import * as THREE from "three";
import { enemySight, FIELD_OF_VIEW, FOCUS } from "../shared/ai";
import { ALARM } from "../shared/alarm";
import { climateOf } from "../shared/conditions";
import { JOBS } from "../shared/jobs";
import { type GameMap, raycastWorld, standingHeight } from "../shared/map";
import { aimDirection, angleDelta, distance2d, type Vec3 } from "../shared/math";
import type { Waypoint } from "../shared/nav";
import { type AlertRow, type JobRow, MOODS, type PostureRow, type RosterEntry } from "../shared/protocol";
import { eyePosition, HURRY, Life, SPEED, Stance } from "../shared/soldier";
import { openLight, STEALTH, visibility } from "../shared/stealth";
import type { GroundPaths } from "./ground-paths";
import type { SoldierState } from "./soldier-view";

const SETTING = "debug-markers";
let on = localStorage.getItem(SETTING) !== "off";
export const debugIsOn = (): boolean => on;
export function setDebug(show: boolean): void {
  on = show;
  localStorage.setItem(SETTING, on ? "on" : "off");
}

/** Enemies further from the camera than this get no markers. */
const SHOWN_WITHIN = 120;
/** Looks across each side of the fan and across the focus in its middle, places along each of them where the ground is measured, and steps around a circle. */
const SPREAD = { edge: 11, focus: 6 };
const RAYS = SPREAD.edge * 2 + SPREAD.focus;
const RINGS = 5;
const CIRCLE = 64;
/** Metres above the ground. */
const LIFT = 0.07;
/** What a look has to reach over the ground at its end: the chest of someone standing there. */
const CHEST = 1.1;
/** Most fans to work out again in one frame. */
const PER_FRAME = 4;
/** A fan turns and moves along with its enemy, and is only worked out again after this many metres, radians or seconds. */
const STALE = { moved: 0.3, turned: 0.12, reach: 0.4, age: 1 };
const LOOK_LENGTH = 25;
/** Seconds of walking that the line shows where nobody can tell where they are going. */
const HEADING = 1.5;
/** Most line ends in one frame. */
const LINE_ENDS = 4096;

const COLORS = { ease: "#6fe08a", wary: "#ffd24a", alert: "#ff5a43", hearing: "#5ab8ff" } as const;
const TINTS = Object.fromEntries(Object.entries(COLORS).map(([k, c]) => [k, new THREE.Color(c)])) as Record<keyof typeof COLORS, THREE.Color>;

/** What enemies can make out of the player right now. */
export interface Presence {
  /** Share of an enemy's sight range at which the player stands out. */
  stands: number;
  hidden: boolean;
  /** Metres that their steps or engine carry. */
  noise: number;
}

export interface Watched {
  states: readonly SoldierState[];
  roster: readonly RosterEntry[];
  isFoe(id: number): boolean;
  alerts: readonly AlertRow[];
  jobs: readonly JobRow[];
  postures: readonly PostureRow[];
  /** The way someone is about to go, or null when that isn't known. */
  wayOf(id: number): readonly Waypoint[] | null;
  you: Presence | null;
}

/** How far an enemy sees and hears: at most, and the player as they are now. */
interface Reach {
  far: number;
  near: number;
  side: number;
  /** Share of both that is left outside the focus. */
  edge: number;
  hears: number;
  heard: number;
}

interface Marker {
  group: THREE.Group;
  fan: THREE.BufferGeometry;
  rim: THREE.BufferGeometry;
  /** What the shapes were worked out for. */
  at: Vec3;
  yaw: number;
  reach: Reach | null;
  tint: THREE.Color | null;
  age: number;
  seen: boolean;
  /** Where they were in the last frame, and how fast they move. */
  last: Vec3;
  vx: number;
  vz: number;
}

/** Shows what enemies see and hear, where they look and where they are going. Only for missions against the AI. */
export class DebugMarkers {
  private readonly markers = new Map<number, Marker>();
  private readonly fill = new THREE.MeshBasicMaterial({
    vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
  });
  private readonly line = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false });
  /** Looks, headings and last known places, all drawn anew each frame. */
  private readonly strokes: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  private ends = 0;
  private readonly open: number;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly map: GameMap,
    private readonly paths: GroundPaths,
  ) {
    this.open = visibility(openLight(map), Stance.Stand, SPEED[Stance.Stand], false);
    this.strokes = new THREE.LineSegments(blank(LINE_ENDS), this.line);
    this.strokes.frustumCulled = false;
    this.strokes.visible = false;
    scene.add(this.strokes);
  }

  /** Call every frame while the lines on the ground are being drawn. Null takes everything away. */
  update(dt: number, eye: Vec3, watched: Watched | null): void {
    this.ends = 0;
    for (const m of this.markers.values()) m.seen = false;
    if (watched) this.drawAll(dt, eye, watched);
    for (const [id, m] of this.markers) if (!m.seen) this.remove(id, m);
    const { geometry } = this.strokes;
    this.strokes.visible = this.ends > 0;
    geometry.setDrawRange(0, this.ends);
    geometry.attributes.position.needsUpdate = geometry.attributes.color.needsUpdate = true;
  }

  private drawAll(dt: number, eye: Vec3, { states, roster, isFoe, alerts, jobs, postures, wayOf, you }: Watched): void {
    const rows = new Map(alerts.map((r) => [r[0], r]));
    const posture = new Map(postures);
    const asleep = new Set(jobs.flatMap(([id, kind, stage]) => (JOBS[kind] === "doze" && stage === 1 ? [id] : [])));
    const stale: { marker: Marker; s: SoldierState; reach: Reach; tint: THREE.Color }[] = [];
    states.forEach((s, id) => {
      const entry = roster[id];
      if (!s || !entry || s.hidden || s.life !== Life.Active || s.grip < 0 || !isFoe(id) || distance2d(s, eye) > SHOWN_WITHIN) return;
      const row = rows.get(id);
      const mood = row && MOODS[row[4]];
      const ready = posture.get(id) ?? 0;
      const tint = mood === "watching" || mood === "hunting" ? TINTS.alert : row || ready > 0 ? TINTS.wary : TINTS.ease;
      const marker = this.markers.get(id) ?? this.add(id, s);
      marker.seen = true;
      this.follow(marker, s, dt);
      const reach = this.reachOf(entry, ready, mood, asleep.has(id), you);
      if (isStale(marker, s, reach, tint)) stale.push({ marker, s, reach, tint });
      this.look(s, tint);
      if (row && mood !== "watching") this.lastKnown(s, row);
      const way = wayOf(id);
      const goal = way?.at(-1);
      if (goal) {
        this.paths.draw(`enemy ${id}`, s, [goal], { color: `#${tint.getHexString()}`, route: way! });
        this.cross({ x: goal.x, y: standingHeight(this.map, goal.x, goal.z, goal.y ?? s.y) + LIFT, z: goal.z }, 0.35, tint);
      } else if (way === null && Math.hypot(marker.vx, marker.vz) > 0.3) {
        const from = { x: s.x, y: s.y + LIFT * 2, z: s.z };
        this.stroke(from, { x: from.x + marker.vx * HEADING, y: from.y, z: from.z + marker.vz * HEADING }, tint, 0.9);
      }
    });
    stale.sort((a, b) => b.marker.age - a.marker.age);
    for (const { marker, s, reach, tint } of stale.slice(0, PER_FRAME)) this.shape(marker, s, reach, tint);
  }

  private reachOf(entry: RosterEntry, posture: 0 | 1 | 2, mood: (typeof MOODS)[number] | undefined, asleep: boolean, you: Presence | null): Reach {
    // Whoever knows of something isn't at ease, whatever the others think.
    const sight = asleep ? 0 : enemySight(this.map, entry, posture === 0 && mood ? 1 : posture, mood === "watching" ? "known" : mood ? "wary" : "unaware");
    const near = !you || asleep ? 0 : you.hidden ? STEALTH.reveal : Math.max(STEALTH.reveal, sight * you.stands);
    const ears = (entry.wave ? 1 : ALARM.hearing[posture]) * climateOf(this.map).hearing;
    return {
      far: Math.max(sight * this.open, near),
      near,
      edge: mood === "watching" ? 1 : FOCUS.edge.sight,
      side: mood ? FIELD_OF_VIEW.wary : FIELD_OF_VIEW.usual,
      hears: STEALTH.steps * HURRY[Stance.Stand] ** 2 * ears,
      heard: (you?.noise ?? 0) * ears,
    };
  }

  private follow(m: Marker, s: SoldierState, dt: number): void {
    if (dt > 0) {
      const share = 1 - Math.exp(-dt * 6);
      m.vx += ((s.x - m.last.x) / dt - m.vx) * share;
      m.vz += ((s.z - m.last.z) / dt - m.vz) * share;
    }
    m.last = { x: s.x, y: s.y, z: s.z };
    m.age += dt;
    m.group.position.set(s.x, s.y, s.z);
    m.group.rotation.y = s.yaw - m.yaw;
  }

  /** Work out the fan and the circles, seen from where the enemy stands. */
  private shape(m: Marker, s: SoldierState, reach: Reach, tint: THREE.Color): void {
    Object.assign(m, { at: { x: s.x, y: s.y, z: s.z }, yaw: s.yaw, reach, tint, age: 0 });
    m.group.rotation.y = 0;
    m.group.visible = true;
    const eye = eyePosition(s);
    const fill = new Pen(m.fan);
    const rim = new Pen(m.rim);
    const ground = (x: number, z: number, y: number) => ({ x: x - s.x, y: standingHeight(this.map, x, z, y) + LIFT - s.y, z: z - s.z });
    let before: Vec3 | null = null;
    looksAcross(reach.side).forEach(({ turn, focus }, i) => {
      const flat = aimDirection(s.yaw + turn, 0);
      const share = focus ? 1 : reach.edge;
      const free = reach.far > 0 ? this.clear(eye, flat, reach.far * share, s.y) : 0;
      const near = Math.min(free, reach.near > 0 ? Math.max(STEALTH.reveal, reach.near * share) : 0);
      let y = s.y;
      let edge: Vec3 = { x: 0, y: LIFT, z: 0 };
      for (const [from, to, alpha] of [[0, near, focus ? 0.34 : 0.12], [near, free, focus ? 0.2 : 0.04]] as const) {
        for (let k = 0; k < RINGS; k++) {
          const d = from + ((to - from) * k) / (RINGS - 1);
          const p = ground(s.x + flat.x * d, s.z + flat.z * d, y);
          y = p.y + s.y;
          fill.put(p, tint, alpha);
          if (k > 0 && BORDERS.includes(i)) rim.line(edge, p, tint, focus ? 0.8 : 0.3);
          edge = p;
        }
      }
      if (before) rim.line(before, edge, tint, focus ? 0.8 : 0.3);
      before = edge;
    });
    for (const [radius, alpha] of [[reach.hears, 0.45], [reach.heard, 0.95]] as const) {
      let last: Vec3 | null = null;
      for (let i = 0; i <= CIRCLE; i++) {
        const { x, z } = aimDirection((i / CIRCLE) * Math.PI * 2, 0);
        const p = ground(s.x + x * radius, s.z + z * radius, s.y);
        if (last) rim.line(last, p, TINTS.hearing, radius > 0 ? alpha : 0);
        last = p;
      }
    }
    const sphere = new THREE.Sphere(new THREE.Vector3(), Math.max(reach.far, reach.hears, reach.heard) + 10);
    m.fan.boundingSphere = m.rim.boundingSphere = sphere;
  }

  /** How far along the ground they would see someone's chest that way. */
  private clear(eye: Vec3, flat: Vec3, far: number, feet: number): number {
    const x = eye.x + flat.x * far;
    const z = eye.z + flat.z * far;
    const rise = standingHeight(this.map, x, z, feet) + CHEST - eye.y;
    const length = Math.hypot(far, rise);
    const hit = raycastWorld(this.map, eye, { x: (flat.x * far) / length, y: rise / length, z: (flat.z * far) / length }, length);
    return hit ? (hit.t / length) * far : far;
  }

  /** A line from their eyes to whatever they look at. */
  private look(s: SoldierState, tint: THREE.Color): void {
    const eye = eyePosition(s);
    const dir = aimDirection(s.yaw + s.twist, s.pitch + s.tilt);
    const t = raycastWorld(this.map, eye, dir, LOOK_LENGTH)?.t ?? LOOK_LENGTH;
    const end = { x: eye.x + dir.x * t, y: eye.y + dir.y * t, z: eye.z + dir.z * t };
    this.stroke(eye, end, tint, 0.9);
    this.cross(end, 0.15, tint);
  }

  /** Where they believe the player, or whatever they heard, to be. */
  private lastKnown(s: SoldierState, [, x, z, , , , level]: AlertRow): void {
    const at = { x, y: standingHeight(this.map, x, z, level ?? s.y) + 0.1, z };
    this.stroke({ x: s.x, y: s.y + 1, z: s.z }, at, TINTS.wary, 0.35);
    this.cross(at, 0.6, TINTS.wary);
    this.stroke(at, { ...at, y: at.y + 1.5 }, TINTS.wary, 0.9);
  }

  private cross(at: Vec3, size: number, tint: THREE.Color): void {
    for (const side of [-1, 1]) this.stroke({ x: at.x - size, y: at.y, z: at.z - size * side }, { x: at.x + size, y: at.y, z: at.z + size * side }, tint, 0.9);
  }

  private stroke(from: Vec3, to: Vec3, tint: THREE.Color, alpha: number): void {
    if (this.ends + 2 > LINE_ENDS) return;
    const { position, color } = this.strokes.geometry.attributes;
    for (const p of [from, to]) {
      position.setXYZ(this.ends, p.x, p.y, p.z);
      color.setXYZW(this.ends++, tint.r, tint.g, tint.b, alpha);
    }
  }

  private add(id: number, s: SoldierState): Marker {
    const fan = blank(RAYS * RINGS * 2);
    fan.setIndex(FAN_INDEX);
    const rim = blank(2 * (RAYS - 1 + BORDERS.length * 2 * RINGS + 2 * CIRCLE));
    const group = new THREE.Group();
    group.add(new THREE.Mesh(fan, this.fill), new THREE.LineSegments(rim, this.line));
    // Until its shapes are worked out there is nothing to show.
    group.visible = false;
    this.scene.add(group);
    const at = { x: s.x, y: s.y, z: s.z };
    const marker: Marker = { group, fan, rim, at, yaw: s.yaw, reach: null, tint: null, age: Infinity, seen: true, last: at, vx: 0, vz: 0 };
    this.markers.set(id, marker);
    return marker;
  }

  private remove(id: number, { group, fan, rim }: Marker): void {
    this.scene.remove(group);
    fan.dispose();
    rim.dispose();
    this.markers.delete(id);
  }
}

function isStale(m: Marker, s: SoldierState, reach: Reach, tint: THREE.Color): boolean {
  const was = m.reach;
  if (!was || m.tint !== tint || m.age > STALE.age || was.side !== reach.side || was.edge !== reach.edge) return true;
  if (distance2d(m.at, s) > STALE.moved || Math.abs(m.at.y - s.y) > STALE.moved || Math.abs(angleDelta(m.yaw, s.yaw)) > STALE.turned) return true;
  return (["far", "near", "hears", "heard"] as const).some((k) => Math.abs(was[k] - reach[k]) > STALE.reach);
}

/** Room for so many points, each with a colour that can be see-through. */
const blank = (points: number): THREE.BufferGeometry =>
  new THREE.BufferGeometry()
    .setAttribute("position", new THREE.BufferAttribute(new Float32Array(points * 3), 3).setUsage(THREE.DynamicDrawUsage))
    .setAttribute("color", new THREE.BufferAttribute(new Float32Array(points * 4), 4).setUsage(THREE.DynamicDrawUsage));

/** The looks that make up a fan, from one side to the other. Those where the focus begins and ends are there twice, once for each reach. */
function looksAcross(side: number): { turn: number; focus: boolean }[] {
  const across = (from: number, to: number, count: number, focus: boolean) =>
    Array.from({ length: count }, (_, i) => ({ turn: from + ((to - from) * i) / (count - 1), focus }));
  return [
    ...across(-side, -FOCUS.side, SPREAD.edge, false), ...across(-FOCUS.side, FOCUS.side, SPREAD.focus, true), ...across(FOCUS.side, side, SPREAD.edge, false),
  ];
}
/** Those drawn as lines: both sides of the fan, and of the focus. */
const BORDERS = [0, SPREAD.edge, SPREAD.edge + SPREAD.focus - 1, RAYS - 1];

/** Two sheets side by side along each look: as far as the player is noticed, and on from there. */
const FAN_INDEX = Array.from({ length: RAYS - 1 }, (_, i) =>
  Array.from({ length: RINGS * 2 - 1 }, (_, k) => {
    const [a, b] = [i * RINGS * 2 + k, (i + 1) * RINGS * 2 + k];
    return k === RINGS - 1 ? [] : [a, b, a + 1, a + 1, b, b + 1];
  }),
).flat(2);

/** Fills in the points of a geometry one after the other. */
class Pen {
  private n = 0;

  constructor(private readonly geometry: THREE.BufferGeometry) {
    geometry.attributes.position.needsUpdate = geometry.attributes.color.needsUpdate = true;
  }

  put(p: Vec3, tint: THREE.Color, alpha: number): void {
    const { position, color } = this.geometry.attributes;
    position.setXYZ(this.n, p.x, p.y, p.z);
    color.setXYZW(this.n++, tint.r, tint.g, tint.b, alpha);
  }

  line(from: Vec3, to: Vec3, tint: THREE.Color, alpha: number): void {
    this.put(from, tint, alpha);
    this.put(to, tint, alpha);
  }
}
