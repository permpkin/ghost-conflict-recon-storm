import * as THREE from "three";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import type { LevelInfo } from "../../shared/level";
import { clamp } from "../../shared/math";
import { levelAir } from "../atmosphere";
import { drawFaces, type Looks, type Painter } from "../level-made";
import type { OriginalTree } from "../originals";
import type { EditMesh } from "./mesh";
import { type Side, sideKey, sidesOf } from "./shape";

/** Side of the squares that are drawn anew when something in them changes, in metres. */
const SQUARE = 30;
/** How close to a point or a side the mouse has to be, in pixels. */
const NEAR = 11;
const COLORS = { chosen: 0xe8c530, hover: 0xffffff, edges: 0x0c1418, points: 0xa9d4e8, hidden: 0xb06ad8, teams: [0x5fa8ff, 0xff6a4d], enemy: 0xd83a2a } as const;
const UP = new THREE.Vector3(0, 1, 0);

export interface Hit {
  face: number;
  at: THREE.Vector3;
}
export interface Shown {
  edges: boolean;
  hidden: boolean;
  /** Nothing above this height is drawn or can be chosen. */
  cut: number;
}
export type Handle = "translate" | "rotate" | "scale";

interface Square {
  faces: Set<number>;
  meshes: THREE.Mesh[];
  lines: THREE.LineSegments | null;
}

const isTyping = () => document.activeElement instanceof HTMLElement && /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName);

/** The level in 3D, with a camera that flies. Draws only when something changed. */
export class LevelView {
  readonly camera = new THREE.PerspectiveCamera(60, 1, 0.1, 3000);
  readonly gizmo: TransformControls;
  /** What the handles are on. */
  readonly pivot = new THREE.Object3D();
  shown: Shown = { edges: true, hidden: false, cut: Infinity };
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly squares = new Map<string, Square>();
  private readonly squareOf = new Map<number, string>();
  private readonly stale = new Set<string>();
  private readonly marks = new THREE.Group();
  private readonly things = new THREE.Group();
  private readonly dots: THREE.Points;
  private readonly lamps = { sky: new THREE.HemisphereLight(), sun: new THREE.DirectionalLight() };
  private readonly plane = new THREE.Plane(new THREE.Vector3(0, -1, 0), Infinity);
  private readonly caster = new THREE.Raycaster();
  private readonly keys = new Set<string>();
  private readonly hiddenLook = new THREE.MeshBasicMaterial({ color: COLORS.hidden, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false });
  private readonly edgeLook = new THREE.LineBasicMaterial({ color: COLORS.edges, transparent: true, opacity: 0.45 });
  private mesh: EditMesh<unknown> | null = null;
  private looks: Looks | null = null;
  private yaw = 0;
  private pitch = -0.5;
  private queued = false;
  private last = 0;
  private looking = false;
  /** What to go around with Alt and the left button. */
  private middle = new THREE.Vector3();

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
    this.camera.rotation.order = "YXZ";
    this.dots = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({ color: COLORS.points, size: 5, sizeAttenuation: false }));
    this.dots.frustumCulled = false;
    this.dots.visible = false;
    this.gizmo = new TransformControls(this.camera, canvas);
    this.gizmo.addEventListener("change", () => this.draw());
    this.scene.add(this.lamps.sky, this.lamps.sun, this.lamps.sun.target, this.things, this.marks, this.dots, this.pivot, this.gizmo.getHelper());
    new ResizeObserver(() => this.draw()).observe(canvas);
    this.steer();
  }

  // -- What is shown ---------------------------------------------------------------

  open(mesh: EditMesh<unknown>, looks: Looks, info: LevelInfo, trees: readonly OriginalTree[]): void {
    this.gizmo.detach();
    for (const s of this.squares.values()) this.empty(s);
    this.squares.clear();
    this.squareOf.clear();
    this.stale.clear();
    if (this.looks !== looks) this.looks?.dispose();
    this.mesh = mesh;
    this.looks = looks;
    this.setAir(info);
    this.things.clear();
    for (const b of info.boxes) {
      const tree = b.tree && trees[b.tree.model];
      if (!tree) continue;
      const o = new THREE.Mesh(tree.geometry, tree.material);
      o.position.set(b.x, b.y - b.hy, b.z);
      o.rotation.y = b.tree!.turn;
      o.scale.setScalar(b.tree!.scale);
      this.things.add(o);
    }
    this.refresh(mesh.live());
  }

  setAir(info: LevelInfo): void {
    const air = levelAir(info);
    this.scene.background = air.haze;
    // Material from converted levels asks for fog. Here it starts beyond everything.
    this.scene.fog = new THREE.Fog(air.haze, 5000, 6000);
    this.lamps.sky.color = air.sky;
    this.lamps.sky.groundColor = air.ground;
    this.lamps.sky.intensity = air.fill;
    this.lamps.sun.color = air.sun;
    this.lamps.sun.intensity = air.sunPower;
    this.lamps.sun.position.copy(air.toSun);
    this.draw();
  }

  /** Draw faces that changed, were added or were deleted. */
  refresh(faces: Iterable<number>): void {
    const { mesh } = this;
    if (!mesh) return;
    for (const i of faces) {
      const face = mesh.faces[i];
      const was = this.squareOf.get(i);
      if (was !== undefined) this.stale.add(was);
      const [x, , z] = face ? mesh.at(face.corners[0]) : [0, 0, 0];
      const now = face ? `${Math.floor(x / SQUARE)},${Math.floor(z / SQUARE)}` : undefined;
      if (now === was) continue;
      if (was !== undefined) this.squares.get(was)!.faces.delete(i);
      if (now === undefined) this.squareOf.delete(i);
      else {
        const square = this.squares.get(now) ?? { faces: new Set(), meshes: [], lines: null };
        this.squares.set(now, square);
        square.faces.add(i);
        this.squareOf.set(i, now);
        this.stale.add(now);
      }
    }
    this.draw();
  }

  /** Draw everything anew, after the looks or what is shown changed. */
  refreshAll(): void {
    for (const key of this.squares.keys()) this.stale.add(key);
    this.draw();
  }

  private empty(square: Square): void {
    for (const o of [...square.meshes, square.lines]) {
      if (!o) continue;
      this.scene.remove(o);
      o.geometry.dispose();
    }
    square.meshes = [];
    square.lines = null;
  }

  private build(): void {
    const { mesh, looks } = this;
    if (!mesh || !looks || this.stale.size === 0) return;
    for (const key of this.stale) {
      const square = this.squares.get(key);
      if (!square) continue;
      this.empty(square);
      square.meshes = drawFaces(mesh, square.faces, looks);
      const unseen = [...square.faces].filter((i) => mesh.face(i).look < 0);
      if (this.shown.hidden && unseen.length > 0) {
        const [made] = drawFaces({ points: mesh.points, faces: mesh.faces, facesAt: () => [] }, unseen, PLAIN);
        made.material = this.hiddenLook;
        square.meshes.push(made);
      }
      if (this.shown.edges) {
        const sides = new Map<string, Side>();
        for (const i of square.faces) if (this.shown.hidden || mesh.face(i).look >= 0) for (const s of sidesOf(mesh.face(i))) sides.set(sideKey(...s), s);
        square.lines = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute([...sides.values()].flatMap(([a, b]) => [...mesh.at(a), ...mesh.at(b)]), 3)), this.edgeLook);
      }
      for (const o of [...square.meshes, square.lines]) if (o) this.scene.add(o);
      if (square.faces.size === 0) this.squares.delete(key);
    }
    this.stale.clear();
  }

  /** Show small dots on these points, or none. */
  showDots(points: Iterable<number> | null): void {
    this.dots.visible = points !== null;
    if (points && this.mesh) this.place(this.dots.geometry, [...points].flatMap((p) => this.mesh!.at(p)));
    this.draw();
  }

  private place(g: THREE.BufferGeometry, numbers: number[]): void {
    g.dispose();
    g.setAttribute("position", new THREE.Float32BufferAttribute(numbers, 3));
  }

  /** Mark what is chosen and what is under the mouse. */
  mark(chosen: { points: Iterable<number>; sides: Iterable<Side>; faces: Iterable<number> }, hover: { points?: number[][]; lines?: number[][] }): void {
    const { mesh, marks } = this;
    if (!mesh) return;
    for (const o of marks.children as (THREE.Mesh | THREE.Points | THREE.LineSegments)[]) {
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
    }
    marks.clear();
    const geometry = (numbers: number[]) => new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(numbers, 3));
    const lines = (numbers: number[], color: number) => {
      if (numbers.length > 0) marks.add(new THREE.LineSegments(geometry(numbers), new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true })));
    };
    const dots = (numbers: number[], color: number, size: number) => {
      if (numbers.length > 0) marks.add(new THREE.Points(geometry(numbers), new THREE.PointsMaterial({ color, size, sizeAttenuation: false, depthTest: false, transparent: true })));
    };
    const faces = [...chosen.faces];
    if (faces.length > 0) {
      const stand = { points: mesh.points, faces: mesh.faces, facesAt: () => [] };
      for (const made of drawFaces(stand, faces, PLAIN)) {
        made.material = new THREE.MeshBasicMaterial({ color: COLORS.chosen, transparent: true, opacity: 0.32, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
        marks.add(made);
      }
      lines(faces.flatMap((i) => sidesOf(mesh.face(i)).flatMap(([a, b]) => [...mesh.at(a), ...mesh.at(b)])), COLORS.chosen);
    }
    lines([...chosen.sides].flatMap(([a, b]) => [...mesh.at(a), ...mesh.at(b)]), COLORS.chosen);
    dots([...chosen.points].flatMap((p) => mesh.at(p)), COLORS.chosen, 9);
    lines((hover.lines ?? []).flat(), COLORS.hover);
    dots((hover.points ?? []).flat(), COLORS.hover, 9);
    for (const o of marks.children) {
      o.renderOrder = 10;
      o.frustumCulled = false;
    }
    this.draw();
  }

  private readonly people = new THREE.Group();
  /** Show where the teams start and where enemies are. */
  showPeople(info: LevelInfo): void {
    const { people } = this;
    this.scene.add(people);
    people.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
    });
    people.clear();
    const stand = (at: { x: number; y?: number; z: number; yaw: number }, color: number, size: number) => {
      const look = new THREE.MeshBasicMaterial({ color });
      const o = new THREE.Group();
      o.add(new THREE.Mesh(new THREE.CapsuleGeometry(0.25 * size, 1.3, 2, 8).translate(0, 0.9, 0), look));
      // Points the way they look.
      o.add(new THREE.Mesh(new THREE.ConeGeometry(0.22 * size, 0.8 * size, 6).rotateX(-Math.PI / 2).translate(0, 1.2, -0.6 * size), look));
      o.position.set(at.x, at.y ?? 0, at.z);
      o.rotation.y = at.yaw;
      people.add(o);
    };
    info.spawns.forEach((s, team) => {
      for (const dx of [-1.5, 0, 1.5]) stand({ ...s, x: s.x + dx * Math.cos(s.yaw), z: s.z - dx * Math.sin(s.yaw) }, COLORS.teams[team], 1.3);
    });
    for (const g of info.guards) stand(g, COLORS.enemy, 1);
    this.draw();
  }

  draw = (): void => {
    if (this.queued) return;
    this.queued = true;
    requestAnimationFrame((now) => {
      this.queued = false;
      const seconds = Math.min(0.1, (now - this.last) / 1000);
      this.last = now;
      if (this.fly(seconds)) this.draw();
      this.render();
    });
  };

  private render(): void {
    const { clientWidth: w, clientHeight: h } = this.canvas;
    if (w === 0 || h === 0) return;
    this.build();
    this.plane.constant = this.shown.cut;
    this.renderer.clippingPlanes = this.shown.cut === Infinity ? [] : [this.plane];
    const { x, y } = this.renderer.getSize(new THREE.Vector2());
    if (x !== w || y !== h) this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.render(this.scene, this.camera);
  }

  // -- Finding things ----------------------------------------------------------------

  /** A place in the window as -1 to 1 each way. */
  private toLens(x: number, y: number): THREE.Vector2 {
    const box = this.canvas.getBoundingClientRect();
    return new THREE.Vector2(((x - box.left) / box.width) * 2 - 1, 1 - ((y - box.top) / box.height) * 2);
  }

  /** The face under a place in the window. */
  hit(x: number, y: number): Hit | null {
    this.build();
    this.camera.updateMatrixWorld();
    this.caster.setFromCamera(this.toLens(x, y), this.camera);
    const found = this.caster.intersectObjects([...this.squares.values()].flatMap((s) => s.meshes), false).find((f) => f.point.y <= this.shown.cut);
    return found ? { face: (found.object.userData.faces as number[])[found.faceIndex!], at: found.point } : null;
  }

  /** Where the line from a place in the window meets a level plane. */
  onPlane(x: number, y: number, height: number): THREE.Vector3 | null {
    this.camera.updateMatrixWorld();
    this.caster.setFromCamera(this.toLens(x, y), this.camera);
    const at = this.caster.ray.intersectPlane(new THREE.Plane(UP, -height), new THREE.Vector3());
    return at && at.distanceTo(this.camera.position) < 600 ? at : null;
  }

  /** Where a place in the level shows in the window, and how far away it is. Null behind the camera. */
  project(place: readonly number[]): { x: number; y: number; far: number } | null {
    const v = new THREE.Vector3(place[0], place[1], place[2]);
    const far = v.distanceTo(this.camera.position);
    v.project(this.camera);
    if (v.z > 1 || v.z < -1) return null;
    const box = this.canvas.getBoundingClientRect();
    return { x: box.left + ((v.x + 1) / 2) * box.width, y: box.top + ((1 - v.y) / 2) * box.height, far };
  }

  /** The point closest to the mouse that isn't behind something. */
  pointNear(x: number, y: number): number | null {
    const { mesh } = this;
    if (!mesh) return null;
    const hit = this.hit(x, y);
    const limit = hit ? hit.at.distanceTo(this.camera.position) * 1.02 + 0.15 : Infinity;
    let [best, found]: [number, number | null] = [NEAR, null];
    const m = new THREE.Matrix4().multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse).elements;
    const box = this.canvas.getBoundingClientRect();
    const [mx, my] = [((x - box.left) / box.width) * 2 - 1, 1 - ((y - box.top) / box.height) * 2];
    const eye = this.camera.position;
    const { points } = mesh;
    for (let p = 0; p * 3 < points.length; p++) {
      const [px, py, pz] = [points[p * 3], points[p * 3 + 1], points[p * 3 + 2]];
      const w = m[3] * px + m[7] * py + m[11] * pz + m[15];
      if (w <= 0 || py > this.shown.cut) continue;
      const dx = ((m[0] * px + m[4] * py + m[8] * pz + m[12]) / w - mx) * (box.width / 2);
      const dy = ((m[1] * px + m[5] * py + m[9] * pz + m[13]) / w - my) * (box.height / 2);
      const d = Math.hypot(dx, dy);
      if (d >= best || !this.canSee(p) || Math.hypot(px - eye.x, py - eye.y, pz - eye.z) > limit) continue;
      [best, found] = [d, p];
    }
    return found;
  }

  /** Whether any face at a point is shown. */
  private canSee(point: number): boolean {
    for (const f of this.mesh!.facesAt(point)) if (this.shown.hidden || this.mesh!.face(f).look >= 0) return true;
    return false;
  }

  /** The side closest to the mouse, of the faces around it, and how far along it. */
  sideNear(x: number, y: number, only?: number): { side: Side; t: number } | null {
    const { mesh } = this;
    if (!mesh) return null;
    const faces = only === undefined
      ? new Set([[0, 0], [NEAR, 0], [-NEAR, 0], [0, NEAR], [0, -NEAR]].map(([dx, dy]) => this.hit(x + dx, y + dy)?.face).filter((f) => f !== undefined))
      : [only];
    let [best, found]: [number, { side: Side; t: number } | null] = [only === undefined ? NEAR : Infinity, null];
    for (const f of faces) {
      for (const side of sidesOf(mesh.face(f))) {
        const [a, b] = side.map((p) => this.project(mesh.at(p)));
        if (!a || !b) continue;
        const [ex, ey] = [b.x - a.x, b.y - a.y];
        const s = clamp(((x - a.x) * ex + (y - a.y) * ey) / (ex * ex + ey * ey || 1), 0, 1);
        const d = Math.hypot(x - a.x - ex * s, y - a.y - ey * s);
        if (d >= best) continue;
        // The far half of a side looks shorter than the near one.
        best = d;
        found = { side, t: (s / b.far) / ((1 - s) / a.far + s / b.far) };
      }
    }
    return found;
  }

  // -- Camera ------------------------------------------------------------------------

  /** Bring a box into view. */
  frame(box: THREE.Box3): void {
    if (box.isEmpty()) return;
    const size = Math.max(2, box.getSize(new THREE.Vector3()).length());
    box.getCenter(this.middle);
    const back = this.camera.getWorldDirection(new THREE.Vector3()).multiplyScalar(-size * 0.95);
    this.camera.position.copy(this.middle).add(back);
    this.draw();
  }

  look(from: THREE.Vector3, to: THREE.Vector3): void {
    this.middle.copy(to);
    this.camera.position.copy(from);
    const way = to.clone().sub(from).normalize();
    this.turnTo(Math.atan2(-way.x, -way.z), Math.asin(way.y));
  }

  private turnTo(yaw: number, pitch: number): void {
    this.yaw = yaw;
    this.pitch = clamp(pitch, -1.55, 1.55);
    this.camera.rotation.set(this.pitch, this.yaw, 0);
    this.draw();
  }

  private fly(seconds: number): boolean {
    const { keys } = this;
    const on = (...names: string[]) => names.some((n) => keys.has(n));
    const letters = this.looking;
    const [x, y, z] = [
      Number(on("ArrowRight") || (letters && on("KeyD"))) - Number(on("ArrowLeft") || (letters && on("KeyA"))),
      Number(on("PageUp") || (letters && on("KeyE"))) - Number(on("PageDown") || (letters && on("KeyQ"))),
      Number(on("ArrowDown") || (letters && on("KeyS"))) - Number(on("ArrowUp") || (letters && on("KeyW"))),
    ];
    if (!x && !y && !z) return false;
    const step = new THREE.Vector3(x, 0, z).applyQuaternion(this.camera.quaternion).add(new THREE.Vector3(0, y, 0));
    this.camera.position.addScaledVector(step.normalize(), (on("ShiftLeft", "ShiftRight") ? 45 : 14) * seconds);
    return true;
  }

  /** Whether the mouse is turning or moving the camera. */
  get isSteering(): boolean {
    return this.steering !== null;
  }
  private steering: "turn" | "around" | "slide" | null = null;

  private steer(): void {
    const { canvas, camera } = this;
    canvas.addEventListener("contextmenu", (e) => e.preventDefault());
    canvas.addEventListener("pointerdown", (e) => {
      if (this.steering) return;
      if (e.button === 1 || (e.button === 2 && e.shiftKey)) this.steering = "slide";
      else if (e.button === 2) this.steering = "turn";
      else if (e.button === 0 && e.altKey) this.steering = "around";
      else return;
      this.looking = this.steering === "turn";
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener("pointermove", (e) => {
      const { steering } = this;
      if (!steering) return;
      const far = Math.max(2, camera.position.distanceTo(this.middle));
      if (steering === "slide") {
        const by = (Math.min(far, 150) * 1.2) / canvas.clientHeight;
        const move = new THREE.Vector3(-e.movementX * by, e.movementY * by, 0).applyQuaternion(camera.quaternion);
        camera.position.add(move);
        this.middle.add(move);
      }
      if (steering !== "slide") this.turnTo(this.yaw - e.movementX * 0.0045, this.pitch - e.movementY * 0.0045);
      if (steering === "around") camera.position.copy(this.middle).addScaledVector(camera.getWorldDirection(new THREE.Vector3()), -far);
      this.draw();
    });
    const stop = () => {
      this.steering = null;
      this.looking = false;
    };
    canvas.addEventListener("pointerup", stop);
    canvas.addEventListener("pointercancel", stop);
    canvas.addEventListener("wheel", (e) => {
      e.preventDefault();
      const hit = this.hit(e.clientX, e.clientY);
      const way = this.caster.ray.direction.clone();
      const far = hit ? hit.at.distanceTo(camera.position) : 30;
      const turns = clamp(-e.deltaY * (e.deltaMode === 1 ? 20 : 1), -240, 240) / 100;
      camera.position.addScaledVector(way, turns * clamp(far * 0.18, 0.15, 25));
      this.draw();
    }, { passive: false });
    addEventListener("keydown", (e) => {
      if (isTyping() || e.ctrlKey || e.metaKey) return;
      if (/^(Arrow|Page)/.test(e.code)) e.preventDefault();
      if (this.keys.size === 0) this.last = performance.now();
      this.keys.add(e.code);
      this.draw();
    });
    addEventListener("keyup", (e) => this.keys.delete(e.code));
    addEventListener("blur", () => this.keys.clear());
  }

  /** Keys belong to the camera while the right button is held. */
  get takesKeys(): boolean {
    return this.looking;
  }
}

/** Draws any face the same, for marks and for what can't be seen. */
const NOTHING = new THREE.Material();
const PLAIN: Painter = { of: () => ({ key: "", paint: { material: NOTHING, lit: "self", down: false } }), glowOf: () => 1 };
