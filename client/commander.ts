import * as THREE from "three";
import { type GameMap, raycastWorld, standingHeight, terrainHeight } from "../shared/map";
import { clamp, damp, distance2d, headingTo, pointAlong, type Vec3 } from "../shared/math";
import { MAX_STOPS, type RosterEntry } from "../shared/protocol";
import { Life, SQUAD_SPACING } from "../shared/soldier";
import { find, make, makeButton } from "./dom";
import type { GroundPaths } from "./ground-paths";
import { hasArrived, RING_FROM_ABOVE, type SquadOrders } from "./orders";
import type { SoldierState } from "./soldier-view";
import { markPaint, SpotRing } from "./spot-ring";
import type { Sandbox } from "./sandbox";
import { bySquad, underKey } from "./squads";

const ENEMY = "#ff4a35";
/** How steeply the camera looks down, and its narrow lens, which keeps lines nearly parallel. */
const PITCH = -0.8;
export const COMMAND_FOV = 32;
/** Metres from the camera to what it looks at: closest, at first, and farthest. */
const FAR = { least: 18, usual: 48, most: 78 };
/** Share of that distance the view moves in a second, and radians it turns. */
const PAN = 0.75;
const TURN = 1.9;
/** Pixels the mouse moves before it drags, and how close to a soldier a click counts. */
const DRAG = 6;
const GRAB = 26;
const PICK_RANGE = 400;
/** Metres above the floor that everything is cut away from at first, to look under roofs, and for each press after that. */
const CUT = { first: 2.2, step: 1 };
/** How squads line up when several are sent to one place, and metres between the rows. */
const SQUADS_PER_ROW = 2;
const ROW_SPACING = 3;
const LOOK_MS = 500;
const NOTICE_MS = 3500;
const HELD = new Set(["KeyW", "KeyA", "KeyS", "KeyD", "KeyQ", "KeyE", "KeyV", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);

interface Links {
  orders(): SquadOrders;
  paths(): GroundPaths;
  squad(): RosterEntry[];
  name(id: number): string;
  color(id: number): string;
  isAi(id: number): boolean;
  /** The server gets to know what we look at. */
  look(at: { x: number; z: number }): void;
  openMap(): void;
  /** Mark the enemy under the pointer: a short press steps through, a long one has them killed on command. */
  markKey(state: "down" | "up" | "cancel"): void;
  goCode(): void;
  silencers(): void;
  /** Go back to the ground, as this soldier if there is one. */
  leave(as: number | null): void;
  /** The menu that puts things on the debug map. */
  sandbox(): Sandbox;
  /** Something else has the keyboard. */
  busy(): boolean;
}

/** Everything a commander can tell those picked, besides pointing. New orders only need an entry here. */
interface Action {
  key: string;
  shown: string;
  label: string;
  run(): void;
}

export interface Sight {
  from: Vec3;
  dir: Vec3;
}

/** `at` is where the button went down. With `right`, `spot` is the ground there. */
interface Drag {
  button: number;
  at: PointerEvent;
  moved: boolean;
  spot: Vec3 | null;
}

/** Commanding a squad from above, as in a strategy game: all of its soldiers are AI and go where they are sent. */
export class Commander {
  open = false;
  /** The panel to leave the match or change squads is up. */
  paused = false;
  private map!: GameMap;
  private scene!: THREE.Scene;
  private states: readonly SoldierState[] = [];
  private readonly picked = new Set<number>();
  private readonly keys = new Set<string>();
  private readonly focus = { x: 0, y: 0, z: 0 };
  private yaw = 0;
  private far = FAR.usual;
  private distance = FAR.usual;
  /** Height that everything above is cut away from, or null. */
  private cut: number | null = null;
  private readonly plane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 0);
  private readonly planes = [this.plane];
  /** Look at the squad as soon as there is one to look at. */
  private arriving = false;
  private drag: Drag | null = null;
  private pointer: PointerEvent | null = null;
  private lookedAt = 0;
  private notice = { text: "", until: 0 };
  private readonly rings = new Map<string, { ring: SpotRing; paint: THREE.MeshBasicMaterial; used: boolean }>();
  private readonly root = find("command");
  private readonly box = find("command-box");
  private readonly cards = find("squad");
  private readonly actions: Action[] = [
    { key: "Tab", shown: "Tab", label: "Pick everyone", run: () => this.pickAll() },
    { key: "Space", shown: "Space", label: "Look at those picked", run: () => this.centre() },
    { key: "KeyH", shown: "H", label: "Stop and hold", run: () => this.hold() },
    { key: "KeyB", shown: "B", label: "Watch toward the pointer", run: () => this.watch() },
    { key: "KeyN", shown: "N", label: "Mark: spotted, watch, off", run: () => this.links.markKey("down") },
    { key: "", shown: "Hold N", label: "Kill on command", run: () => this.say("Point at an enemy and hold N") },
    { key: "KeyJ", shown: "J", label: "Go code: kill them now", run: () => this.links.goCode() },
    { key: "KeyK", shown: "K", label: "Silencers on or off", run: () => this.links.silencers() },
    { key: "BracketLeft", shown: "[", label: "Cut roofs away", run: () => this.cutBy(-1) },
    { key: "BracketRight", shown: "]", label: "Bring roofs back", run: () => this.cutBy(1) },
    { key: "KeyM", shown: "M", label: "Planning map", run: () => this.links.openMap() },
    { key: "KeyO", shown: "O", label: "Fight as a soldier", run: () => this.leave() },
  ];

  constructor(
    private readonly camera: THREE.PerspectiveCamera,
    private readonly links: Links,
  ) {
    for (const { key, shown, label, run } of this.actions) {
      const b = makeButton("", run);
      b.dataset.key = key;
      b.append(make("kbd", "", shown), label);
      // Keys go to the view, not to the last button.
      b.addEventListener("pointerdown", (e) => e.preventDefault());
      find("command-tools").append(b);
    }
    const { root } = this;
    root.addEventListener("pointerdown", (e) => this.press(e));
    root.addEventListener("pointermove", (e) => this.move(e));
    root.addEventListener("pointerup", (e) => this.release(e));
    root.addEventListener("pointercancel", () => this.drop());
    root.addEventListener("pointerleave", () => (this.pointer = null));
    root.addEventListener("contextmenu", (e) => e.preventDefault());
    root.addEventListener("wheel", (e) => {
      e.preventDefault();
      this.far = clamp(this.far * Math.exp(e.deltaY * 0.0012), FAR.least, FAR.most);
    }, { passive: false });
    this.cards.addEventListener("click", (e) => {
      if (!this.open) return;
      const at = e.target as Element;
      const card = at.closest<HTMLElement>(".card");
      const column = at.closest<HTMLElement>(".column");
      if (card) this.pick([Number(card.dataset.id)], e.shiftKey);
      else if (column) this.pick(underKey(this.links.squad(), Number(column.dataset.squad) + 1), e.shiftKey);
    });
    addEventListener("keyup", (e) => {
      this.keys.delete(e.code);
      if (this.open && e.code === "KeyN") this.links.markKey("up");
    });
    addEventListener("blur", () => this.letGo());
  }

  // -- Opening and closing -----------------------------------------------------

  /** Another map was loaded. */
  opened(map: GameMap, scene: THREE.Scene): void {
    this.close();
    [this.map, this.scene] = [map, scene];
    Object.assign(this.focus, { x: 0, y: 0, z: 0 });
    this.rings.clear();
  }

  show(yaw: number): void {
    if (this.open) return;
    this.open = this.arriving = true;
    this.paused = false;
    this.root.hidden = false;
    document.body.classList.add("commanding");
    this.yaw = yaw;
    this.far = this.distance = FAR.usual;
    this.cut = null;
    this.picked.clear();
    this.pickAll();
    addEventListener("keydown", this.key);
  }

  close(): void {
    if (!this.open) return;
    this.open = this.paused = false;
    this.root.hidden = true;
    document.body.classList.remove("commanding");
    this.letGo();
    this.links.orders().selection = null;
    for (const { ring, paint } of this.rings.values()) {
      this.scene.remove(ring.group);
      paint.dispose();
    }
    this.rings.clear();
    removeEventListener("keydown", this.key);
  }

  /** Release everything held, because something else takes the mouse and keyboard. */
  letGo(): void {
    this.links.markKey("cancel");
    this.keys.clear();
    this.drop();
  }

  get scoreboard(): boolean {
    return this.keys.has("KeyV");
  }

  /** What to cut away while drawing. */
  get cuts(): THREE.Plane[] {
    return this.open && this.cut !== null ? this.planes : [];
  }

  /** What fog and culling have to reach further by. */
  get height(): number {
    return this.open ? this.distance : 0;
  }

  private leave(): void {
    if (this.links.sandbox().open) return;
    const [one, ...others] = this.chosen();
    this.links.leave(one !== undefined && others.length === 0 && this.states[one]?.life === Life.Active ? one : null);
  }

  // -- Picking -------------------------------------------------------------------

  /** AI soldiers of the squad who aren't dead. */
  private mates(): number[] {
    return this.links.orders().mates().filter((id) => this.links.isAi(id));
  }

  private chosen(): number[] {
    return this.mates().filter((id) => this.picked.has(id));
  }

  private pickAll(): void {
    for (const id of this.mates()) this.picked.add(id);
  }

  /** Pick these. With `more` the others stay picked, and these are let go if all of them were picked already. */
  private pick(ids: readonly number[], more: boolean): void {
    const mates = this.mates();
    const fit = ids.filter((id) => mates.includes(id));
    if (fit.length === 0) return;
    const undo = more && fit.every((id) => this.picked.has(id));
    if (!more) this.picked.clear();
    for (const id of fit) {
      if (undo) this.picked.delete(id);
      else this.picked.add(id);
    }
  }

  /** Move the view over those picked, or over everyone. */
  private centre(): boolean {
    const chosen = this.chosen();
    const at = (chosen.length > 0 ? chosen : this.links.orders().mates()).flatMap((id) => (this.states[id] ? [this.states[id]] : []));
    if (at.length === 0) return false;
    const mean = (k: "x" | "y" | "z") => at.reduce((sum, s) => sum + s[k], 0) / at.length;
    Object.assign(this.focus, { x: mean("x"), y: mean("y"), z: mean("z") });
    return true;
  }

  // -- Pointing --------------------------------------------------------------------

  /** Where the pointer points, or null when it isn't over the ground. */
  get pointing(): Sight | null {
    return this.pointer && !this.paused ? this.sight(this.pointer) : null;
  }

  /** The line from the camera through the pointer, starting below whatever is cut away. */
  private sight(e: { clientX: number; clientY: number }): Sight {
    const { camera, cut } = this;
    const to = new THREE.Vector3((e.clientX / innerWidth) * 2 - 1, 1 - (e.clientY / innerHeight) * 2, 0.5).unproject(camera);
    const { x, y, z } = to.sub(camera.position).normalize();
    const from = { x: camera.position.x, y: camera.position.y, z: camera.position.z };
    const dir = { x, y, z };
    return { from: cut !== null && from.y > cut && y < 0 ? pointAlong(from, dir, (from.y - cut) / -y) : from, dir };
  }

  /** The ground under the pointer. On maps with a single floor, that is what lies below a roof. */
  private ground({ from, dir }: Sight): Vec3 | null {
    const map = this.map.level ? this.map : { ...this.map, boxes: [] };
    const hit = raycastWorld(map, from, dir, PICK_RANGE);
    if (!hit) return null;
    const p = pointAlong(from, dir, hit.t);
    return { x: p.x, y: terrainHeight(this.map, p.x, p.z, p.y + 0.5), z: p.z };
  }

  private onScreen({ x, y, z }: Vec3): { x: number; y: number } | null {
    const p = new THREE.Vector3(x, y + 1, z).project(this.camera);
    return p.z > 1 ? null : { x: ((p.x + 1) / 2) * innerWidth, y: ((1 - p.y) / 2) * innerHeight };
  }

  private mateAt(e: PointerEvent): number | null {
    let best: number | null = null;
    let bestD = GRAB;
    for (const id of this.mates()) {
      const p = this.states[id] && this.onScreen(this.states[id]);
      const d = p ? Math.hypot(p.x - e.clientX, p.y - e.clientY) : Infinity;
      if (d < bestD) [best, bestD] = [id, d];
    }
    return best;
  }

  private press(e: PointerEvent): void {
    if (this.drag || this.paused || e.target !== this.root) return;
    e.preventDefault();
    if (e.button === 2 && this.links.sandbox().cancel()) return;
    this.pointer = e;
    this.root.setPointerCapture(e.pointerId);
    this.drag = { button: e.button, at: e, moved: false, spot: e.button === 2 || this.links.sandbox().armed ? this.ground(this.sight(e)) : null };
  }

  private move(e: PointerEvent): void {
    const { drag, pointer } = this;
    this.pointer = e.target === this.root ? e : null;
    if (!drag) return;
    drag.moved ||= Math.hypot(e.clientX - drag.at.clientX, e.clientY - drag.at.clientY) > DRAG;
    if (!drag.moved) return;
    if (drag.button === 1 && pointer) {
      const [from, to] = [this.ground(this.sight(pointer)), this.ground(this.sight(e))];
      if (from && to) this.slide(from.x - to.x, from.z - to.z);
    } else if (drag.button === 0 && !this.links.sandbox().armed) {
      const [x, y] = [Math.min(drag.at.clientX, e.clientX), Math.min(drag.at.clientY, e.clientY)];
      this.box.hidden = false;
      this.box.style.cssText = `left:${x}px;top:${y}px;width:${Math.abs(e.clientX - drag.at.clientX)}px;height:${Math.abs(e.clientY - drag.at.clientY)}px`;
    }
  }

  private release(e: PointerEvent): void {
    const { drag } = this;
    if (!drag || e.button !== drag.button) return;
    this.drop();
    const sandbox = this.links.sandbox();
    if (drag.button === 0 && sandbox.armed) {
      sandbox.click(this.sight(drag.at), drag.spot, drag.moved ? this.ground(this.sight(e)) : null, this.yaw);
    } else if (drag.button === 0) {
      if (drag.moved) this.pickInside(drag.at, e);
      else {
        const mate = this.mateAt(e);
        if (mate !== null) this.pick([mate], e.shiftKey);
        else if (!e.shiftKey) this.picked.clear();
      }
    } else if (drag.button === 2) {
      const sight = this.sight(e);
      const station = drag.moved ? null : this.links.orders().stationAt(sight);
      if (this.chosen().length === 0) this.say("Pick soldiers first: click them, or drag a box around them");
      else if (station) this.links.orders().sendTo(this.chosen(), station, e.altKey);
      else if (drag.spot) this.send(drag.spot, drag.moved ? this.ground(sight) : null, e.shiftKey, e.altKey);
    }
  }

  private drop(): void {
    this.drag = null;
    this.box.hidden = true;
  }

  private pickInside(a: PointerEvent, b: PointerEvent): void {
    if (!b.shiftKey) this.picked.clear();
    const inside = (v: number, p: number, q: number) => v >= Math.min(p, q) && v <= Math.max(p, q);
    for (const id of this.mates()) {
      const p = this.states[id] && this.onScreen(this.states[id]);
      if (p && inside(p.x, a.clientX, b.clientX) && inside(p.y, a.clientY, b.clientY)) this.picked.add(id);
    }
  }

  // -- Orders ----------------------------------------------------------------------

  /** Whoever is driven by someone who is picked too stays aboard. */
  private walkers(): number[] {
    const chosen = this.chosen();
    return chosen.filter((id) => !chosen.includes(this.links.orders().driverOf(id) ?? -1));
  }

  /**
   * A place for each of those picked: side by side, facing `toward` or else the way they are going. Whoever is
   * furthest left goes furthest left, so that nobody crosses over. Squads stay together, two to a row, with those
   * closest to the front in the first one.
   */
  private lineUp(at: Vec3, toward: Vec3 | null): { id: number; spot: Vec3 | null }[] {
    const ids = this.walkers().filter((id) => this.states[id]);
    if (ids.length === 0) return [];
    const middle = {
      x: ids.reduce((sum, id) => sum + this.states[id].x, 0) / ids.length,
      z: ids.reduce((sum, id) => sum + this.states[id].z, 0) / ids.length,
    };
    const yaw = toward ? headingTo(at, toward) : headingTo(middle, at);
    const right = { x: Math.cos(yaw), z: -Math.sin(yaw) };
    const across = (id: number) => this.states[id].x * right.x + this.states[id].z * right.z;
    const behind = (id: number) => this.states[id].x * right.z * -1 + this.states[id].z * right.x;
    const mean = (of: (id: number) => number, members: number[]) => members.reduce((sum, id) => sum + of(id), 0) / members.length;
    const squads = bySquad(this.links.squad().filter((r) => ids.includes(r.id)))
      .map(({ members }) => members.map((r) => r.id).sort((a, b) => across(a) - across(b)))
      .sort((a, b) => mean(behind, a) - mean(behind, b));
    const rows: number[][] = [];
    for (let i = 0; i < squads.length; i += SQUADS_PER_ROW) {
      rows.push(squads.slice(i, i + SQUADS_PER_ROW).sort((a, b) => mean(across, a) - mean(across, b)).flat());
    }
    const places = rows.flatMap((row, r) => row.map((id, i) => ({ id, off: (i - (row.length - 1) / 2) * SQUAD_SPACING, back: r * ROW_SPACING })));
    const paths = this.links.paths();
    return places.map(({ id, off, back }) => {
      const { drive } = this.links.orders().planOf(id);
      const [x, z] = [at.x + right.x * off - right.z * back, at.z + right.z * off + right.x * back];
      const beside = { x, y: standingHeight(this.map, x, z, at.y + 0.5), z };
      return { id, spot: paths.openSpot(beside, drive) ?? paths.openSpot(at, drive) };
    });
  }

  /** Send those picked to a spot, after where they are going already with `more`, and in a hurry with `fast`. */
  private send(at: Vec3, toward: Vec3 | null, more: boolean, fast: boolean): void {
    const orders = this.links.orders();
    for (const { id, spot } of this.lineUp(at, toward)) {
      if (!spot) {
        this.say(`${this.links.name(id)} can't get there`);
        continue;
      }
      const { stops, station, drive, fast: hurried } = orders.planOf(id);
      const before = more && !station && !hasArrived(this.states[id], stops, drive) ? stops : [];
      if (before.length >= MAX_STOPS) {
        this.say(`${MAX_STOPS} waypoints is the most ${this.links.name(id)} can remember`);
        continue;
      }
      orders.setPath(id, [...before, spot], fast || (before.length > 0 && hurried));
      if (toward) orders.tell(id, { x: spot.x + toward.x - at.x, z: spot.z + toward.z - at.z });
    }
  }

  private hold(): void {
    for (const id of this.walkers()) this.links.orders().tell(id, "hold");
  }

  /** Those on their way or waiting where they were sent watch toward the pointer. Others turn on the spot. */
  private watch(): void {
    const at = this.pointer && this.ground(this.sight(this.pointer));
    if (!at) return;
    const orders = this.links.orders();
    for (const id of this.walkers()) {
      const s = this.states[id];
      const { order } = orders.planOf(id);
      if (s && order !== "go" && order !== "man") orders.setPath(id, [{ x: s.x, y: s.y, z: s.z }]);
      orders.tell(id, at);
    }
  }

  say(message: string): void {
    this.notice = { text: message, until: performance.now() + NOTICE_MS };
  }

  /** A word on what went wrong, or on what the pointer is over. */
  get prompt(): string {
    if (this.paused) return "";
    if (performance.now() < this.notice.until) return this.notice.text;
    if (this.links.sandbox().open && (this.links.sandbox().armed || this.mates().length === 0)) return "";
    if (this.mates().length === 0) return "Nobody is left to command. O to take a soldier in another squad";
    if (!this.pointer || this.drag || this.chosen().length === 0) return "";
    const station = this.links.orders().stationAt(this.sight(this.pointer));
    return station ? `Right-click: ${this.links.orders().describe(station)}` : "";
  }

  // -- Keys and camera ---------------------------------------------------------------

  private readonly key = (e: KeyboardEvent): void => {
    if (e.ctrlKey || e.metaKey || e.altKey || this.links.busy()) return;
    if (e.code === "Escape") {
      if (!this.paused && this.links.sandbox().cancel()) return;
      this.paused = !this.paused;
      this.letGo();
      return;
    }
    if (this.paused) return;
    if (this.links.sandbox().key(e.code)) {
      e.preventDefault();
      return;
    }
    const slot = /^Digit([1-4])$/.exec(e.code);
    const action = this.actions.find((a) => a.key === e.code);
    if (HELD.has(e.code)) this.keys.add(e.code);
    else if (slot) {
      if (!e.repeat) this.pick(underKey(this.links.squad(), Number(slot[1])), e.shiftKey);
    } else if (action) {
      if (!e.repeat) action.run();
    } else return;
    e.preventDefault();
  };

  private cutBy(steps: 1 | -1): void {
    const floor = this.focus.y;
    if (this.cut === null) {
      if (steps < 0) this.cut = floor + CUT.first;
      return;
    }
    this.cut += steps * CUT.step;
    // Nothing worth seeing is that far above the floor.
    if (this.cut > floor + 20) this.cut = null;
  }

  private slide(dx: number, dz: number): void {
    const edge = this.map.size / 2;
    this.focus.x = clamp(this.focus.x + dx, -edge, edge);
    this.focus.z = clamp(this.focus.z + dz, -edge, edge);
  }

  private axis(plus: string, minus: string, arrowPlus = "", arrowMinus = ""): number {
    const on = (a: string, b: string) => (this.keys.has(a) || this.keys.has(b) ? 1 : 0);
    return on(plus, arrowPlus) - on(minus, arrowMinus);
  }

  /** What the camera looks at. */
  get centreOfView(): Vec3 {
    return this.focus;
  }

  place(dt: number, states: readonly SoldierState[]): void {
    this.states = states;
    const { focus, camera } = this;
    for (const id of this.picked) if (!this.mates().includes(id)) this.picked.delete(id);
    // On the debug map the view stays where it is when the first soldiers arrive.
    if (this.links.sandbox().open) this.arriving = false;
    if (this.arriving && this.centre()) {
      this.arriving = false;
      this.pickAll();
    }
    this.distance = damp(this.distance, this.far, 10, dt);
    this.yaw += this.axis("KeyQ", "KeyE") * TURN * dt;
    const step = this.distance * PAN * dt;
    const [right, ahead] = [this.axis("KeyD", "KeyA", "ArrowRight", "ArrowLeft") * step, this.axis("KeyW", "KeyS", "ArrowUp", "ArrowDown") * step];
    const [sin, cos] = [Math.sin(this.yaw), Math.cos(this.yaw)];
    if (right !== 0 || ahead !== 0) this.slide(right * cos - ahead * sin, -right * sin - ahead * cos);
    const floor = terrainHeight(this.map, focus.x, focus.z, focus.y + 1);
    // On levels, places without any floor give the lowest one.
    if (!this.map.level || Math.abs(floor - focus.y) < 12) focus.y = damp(focus.y, floor, 6, dt);
    const back = Math.cos(PITCH) * this.distance;
    camera.position.set(focus.x + sin * back, focus.y - Math.sin(PITCH) * this.distance, focus.z + cos * back);
    camera.rotation.set(PITCH, this.yaw, 0, "YXZ");
    camera.updateMatrixWorld();
    if (this.cut !== null) this.plane.constant = this.cut;
    if (performance.now() - this.lookedAt > LOOK_MS) {
      this.lookedAt = performance.now();
      this.links.look(focus);
    }
  }

  /** Circles under those picked and under enemies in view, and the places being pointed out. */
  mark(spotted: readonly number[]): void {
    this.links.orders().selection = this.picked;
    for (const id of this.chosen()) this.circle(`mate${id}`, this.states[id], this.links.color(id), this.states[id]?.yaw ?? null);
    for (const id of spotted) this.circle(`foe${id}`, this.states[id], ENEMY, this.states[id]?.yaw ?? null);
    const { drag, pointer } = this;
    const sight = drag?.button === 0 ? this.sight(drag.at) : this.pointing;
    const over = sight && this.links.sandbox().armed ? this.ground(sight) : null;
    const facing = drag?.button === 0 && drag.moved && pointer ? this.ground(this.sight(pointer)) : null;
    this.links.sandbox().update(sight, over, facing, this.yaw, this.camera.position);
    if (drag?.button === 2 && drag.moved && drag.spot && pointer) {
      const toward = this.ground(this.sight(pointer));
      if (toward && distance2d(toward, drag.spot) > 0.3) {
        const yaw = headingTo(drag.spot, toward);
        for (const { id, spot } of this.lineUp(drag.spot, toward)) if (spot) this.circle(`spot${id}`, spot, this.links.color(id), yaw);
      }
    }
    for (const [key, mark] of this.rings) {
      if (!mark.used) {
        this.scene.remove(mark.ring.group);
        mark.paint.dispose();
        this.rings.delete(key);
      }
      mark.used = false;
    }
  }

  private circle(key: string, at: Vec3 | undefined, color: string, yaw: number | null): void {
    if (!at) return;
    let mark = this.rings.get(key);
    if (!mark) {
      const paint = markPaint();
      mark = { ring: new SpotRing(this.map, paint), paint, used: true };
      this.rings.set(key, mark);
      this.scene.add(mark.ring.group);
    }
    mark.used = true;
    mark.paint.color.set(color);
    mark.ring.show(at, this.camera.position, yaw, false, RING_FROM_ABOVE);
  }
}
