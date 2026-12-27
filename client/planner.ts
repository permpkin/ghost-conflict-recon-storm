import { WHITE } from "../shared/map-file";
import { type BoxKind, type GameMap, terrainHeight } from "../shared/map";
import { distance2d, type Vec3 } from "../shared/math";
import { MAX_STOPS, type RosterEntry } from "../shared/protocol";
import type { Area } from "../shared/scenery";
import { Life } from "../shared/soldier";
import { VehicleStatus } from "../shared/fleet";
import { headingOf } from "../shared/quat";
import { find, make, makeButton } from "./dom";
import { FloorPlan } from "./editor/floor-plan";
import { type Land, Topo } from "./editor/topo";
import type { GroundPaths } from "./ground-paths";
import { ORDER_TEXT, ROLE_TEXT } from "./hud";
import { drawFacing, drawVehicle, ring, text } from "./map-marks";
import { MapWindow } from "./map-window";
import { hasArrived, pathKey, type Plan, type SquadOrders } from "./orders";
import type { SoldierState } from "./soldier-view";
import { bySquad, underKey } from "./squads";
import type { MarkedEnemy } from "./target-marks";
import type { CarState } from "./vehicle-view";

const ENEMY = "#e2543a";
const WATCHED = "#e8c530";
const YOU = "#e8c530";
const BLOCKED = "#ff5a42";
const FILL: Partial<Record<BoxKind, string>> = {
  wall: "#5d5346", brick: "#7a4a35", roof: "rgb(120 112 100 / 0.3)", metal: "#5b6670", crate: "#c69a52", supply: "#e8c530",
  sandbag: "#a08a55", rock: "#8b7c69", trunk: "#3f7a45", fence: "#8d6b45", barrel: "#c23f2a", glass: "#9fd3e6",
};
/** How clearly things on other storeys are drawn. */
const FADED = { open: 1, below: 0.45, above: 0.15 } as const;
/** Pixels: size of a waypoint, how close a click counts, and how far the mouse moves before it drags. */
const DOT = 8;
/** Pixels: the dashes of a path, the gaps between them, and how far they drift in a second. */
const DASH = 7;
const GAP = 5;
const DRIFT = 8;
const GRAB = 12;
const NEAR_LINE = 7;
const DRAG = 5;
const NOTICE_MS = 3500;
const HELP = "Pick teammates, then click the map to add waypoints";

interface Links {
  orders(): SquadOrders;
  paths(): GroundPaths;
  squad(): RosterEntry[];
  mine(): number | null;
  name(id: number): string;
  color(id: number): string;
  isAi(id: number): boolean;
  /** Called when the map goes away, with whether play goes on. */
  closed(resume: boolean): void;
}

/** A waypoint of one teammate, known by its place because numbers change as they pass some. */
interface Stop {
  id: number;
  at: Vec3;
}

type Drag =
  /** `press` turns into a waypoint when it is let go without moving. */
  | { kind: "press" | "pan"; at: PointerEvent; moved: boolean }
  | { kind: "stop"; at: PointerEvent; moved: boolean; stops: Stop[] }
  /** A new waypoint, pulled out of the line toward `stop`. */
  | { kind: "line"; at: PointerEvent; moved: boolean; stop: Stop };

const layer = () => document.createElement("canvas").getContext("2d")!;

/** The planning map on M: shows the squad from above, and edits the paths of AI teammates. The match goes on meanwhile. */
export class Planner {
  open = false;
  private map!: GameMap;
  private floors: FloorPlan | null = null;
  private topo = new Topo();
  /** Whether the ground has to be surveyed: everywhere, only in one area, or not at all. */
  private survey: Area | "all" | null = "all";
  private boxes: readonly unknown[] | null = null;
  private view = "";
  private readonly picked = new Set<number>();
  private drag: Drag | null = null;
  private pointer: PointerEvent | null = null;
  private notice = { text: "", until: 0 };
  private states: readonly SoldierState[] = [];
  private spotted: readonly number[] = [];
  private marked: readonly MarkedEnemy[] = [];
  private listed = "";
  private readonly root = find("plan");
  private readonly canvas = find<HTMLCanvasElement>("plan-map");
  private readonly list = find("plan-mates");
  private readonly note = find("plan-note");
  private readonly storeys = find("plan-storeys");
  private readonly slider = find<HTMLInputElement>("plan-cut");
  private readonly g = this.canvas.getContext("2d")!;
  private readonly ground = layer();
  private readonly things = layer();
  private readonly window = new MapWindow(this.canvas, () => this.map.size);
  private readonly tools: HTMLButtonElement[];

  constructor(private readonly links: Links) {
    this.tools = [
      makeButton("Remove last waypoint", () => this.removeLast()),
      makeButton("Clear path and hold", () => this.tell("hold")),
      makeButton("Follow me", () => this.tell("follow")),
    ];
    find("plan-tools").append(...this.tools);
    find("plan-close").addEventListener("click", () => this.close());
    this.slider.addEventListener("input", () => this.cutAt(Number(this.slider.value)));
    const { canvas } = this;
    canvas.addEventListener("pointerdown", (e) => this.press(e));
    canvas.addEventListener("pointermove", (e) => this.move(e));
    canvas.addEventListener("pointerup", (e) => this.release(e));
    canvas.addEventListener("pointercancel", () => (this.drag = null));
    canvas.addEventListener("pointerleave", () => (this.pointer = null));
    canvas.addEventListener("contextmenu", (e) => e.preventDefault());
    canvas.addEventListener("wheel", (e) => {
      e.preventDefault();
      this.window.zoomAt(e);
    }, { passive: false });
  }

  // -- Opening and closing -----------------------------------------------------

  /** Another map was loaded. */
  opened(map: GameMap): void {
    this.close(false);
    this.map = map;
    this.floors = null;
    this.topo = new Topo();
    this.survey = "all";
    this.picked.clear();
    this.window.reset();
  }

  /** The ground in this area changed. */
  groundChanged(area: Area): void {
    this.survey = this.survey ? "all" : area;
  }

  show(states: readonly SoldierState[]): void {
    this.open = true;
    this.root.hidden = false;
    this.links.orders().showAll = true;
    this.boxes = null;
    this.notice.until = 0;
    if (this.map.level && !this.floors) this.floors = new FloorPlan(this.map.level);
    this.storeys.hidden = !this.floors;
    const mine = this.links.mine();
    const own = mine === null ? undefined : states[mine];
    if (this.floors) {
      const { floors, slider } = this;
      slider.min = String(floors.low);
      slider.max = String(floors.high);
      // Look at the floor the player is on when something is above it.
      floors.cut = floors.high;
      if (own && floors.seen(own) === "below") floors.cut = own.y + 2;
      this.cutAt(floors.cut);
    }
    addEventListener("keydown", this.key);
  }

  close(resume = true): void {
    if (!this.open) return;
    this.open = false;
    this.root.hidden = true;
    this.drag = this.pointer = null;
    this.links.orders().showAll = false;
    removeEventListener("keydown", this.key);
    this.links.closed(resume);
  }

  // -- Editing -------------------------------------------------------------------

  private mates(): number[] {
    return this.links.orders().mates().filter((id) => this.links.isAi(id));
  }

  /** Those who are picked and can still be given orders. */
  private chosen(): number[] {
    return this.mates().filter((id) => this.picked.has(id));
  }

  /** What a teammate is doing, without a waypoint they have already reached. */
  private planOf(id: number): Plan {
    const plan = this.links.orders().planOf(id);
    const s = this.states[id];
    return s && hasArrived(s, plan.stops, plan.drive) ? { ...plan, stops: [] } : plan;
  }

  private say(message: string): void {
    this.notice = { text: message, until: performance.now() + NOTICE_MS };
  }

  private pick(id: number, more: boolean): void {
    if (!more) this.picked.clear();
    if (more && this.picked.has(id)) this.picked.delete(id);
    else this.picked.add(id);
  }

  private pickAll(): void {
    for (const id of this.mates()) this.picked.add(id);
  }

  /** The place under the pointer where this teammate could go, on the floor in view. */
  private spotFor(id: number, e: PointerEvent): Vec3 | null {
    const { x, z } = this.window.toMap(e);
    const y = this.floors ? this.floors.floorAt(x, z) : terrainHeight(this.map, x, z);
    return y === null ? null : this.links.paths().openSpot({ x, y, z }, this.links.orders().planOf(id).drive);
  }

  /** Change someone's path by putting a place under the pointer into it. */
  private put(id: number, e: PointerEvent, change: (stops: Vec3[], spot: Vec3) => void, fast = false): void {
    const spot = this.spotFor(id, e);
    if (!spot) return this.say(`${this.links.name(id)} can't get there`);
    const plan = this.planOf(id);
    const stops = plan.station ? [] : [...plan.stops];
    const hurried = stops.length > 0 && plan.fast;
    change(stops, spot);
    if (stops.length > MAX_STOPS) return this.say(`${MAX_STOPS} waypoints is the most ${this.links.name(id)} can remember`);
    this.links.orders().setPath(id, stops, fast || hurried);
  }

  private remove(stops: readonly Stop[]): void {
    for (const { id, at } of stops) this.links.orders().setPath(id, this.planOf(id).stops.filter((p) => !isShared(p, at)));
  }

  private removeLast(): void {
    for (const id of this.chosen()) {
      const { stops } = this.planOf(id);
      if (stops.length > 0) this.links.orders().setPath(id, stops.slice(0, -1));
    }
  }

  private tell(what: "follow" | "hold"): void {
    for (const id of this.chosen()) this.links.orders().tell(id, what);
  }

  private cutAt(height: number): void {
    const { floors } = this;
    if (!floors) return;
    floors.cut = Math.min(floors.high, Math.max(floors.low, height));
    this.slider.value = String(floors.cut);
    find("plan-height").textContent = `${floors.cut.toFixed(1)} m`;
    this.view = "";
  }

  // -- Input ---------------------------------------------------------------------

  private readonly key = (e: KeyboardEvent): void => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const slot = /^Digit([1-4])$/.exec(e.code);
    if (slot) {
      const under = underKey(this.links.squad(), Number(slot[1])).filter((id) => this.mates().includes(id));
      const more = under.filter((id) => !this.picked.has(id));
      (e.shiftKey && more.length > 0 ? more : under).forEach((id, i) => this.pick(id, e.shiftKey || i > 0));
    } else if (e.code === "KeyM" || e.code === "Escape") {
      if (!e.repeat) this.close();
    } else if (e.code === "KeyA") this.pickAll();
    else if (e.code === "Delete" || e.code === "Backspace") {
      const under = this.pointer ? this.stopsAt(this.pointer) : [];
      if (under.length > 0) this.remove(under);
      else this.removeLast();
    } else if (e.code === "KeyB") this.watch();
    else if (e.code === "BracketLeft" || e.code === "BracketRight") {
      this.cutAt((this.floors?.cut ?? 0) + (e.code === "BracketRight" ? 1 : -1));
    } else return;
    e.preventDefault();
  };

  /** Have those picked watch toward the pointer once they are at the end of their path. */
  private watch(): void {
    if (!this.pointer) return;
    const at = this.window.toMap(this.pointer);
    for (const id of this.chosen()) this.links.orders().tell(id, at);
  }

  private near(e: PointerEvent, p: { x: number; z: number }, pixels: number): boolean {
    return distance2d(this.window.toMap(e), p) < pixels * this.window.px;
  }

  private inView = (o: { x: number; y?: number; z: number }): boolean => !this.floors || this.floors.seen(o) !== "above";

  /** The waypoint under the pointer, for everyone picked who shares it, or else for one other teammate. */
  private stopsAt(e: PointerEvent): Stop[] {
    const all = this.mates().flatMap((id) => {
      const { stops, station } = this.planOf(id);
      return station ? [] : stops.map((at) => ({ id, at }));
    });
    const hits = all.filter(({ at }) => this.inView(at) && this.near(e, at, GRAB));
    const hit = hits.find(({ id }) => this.picked.has(id)) ?? hits[0];
    if (!hit) return [];
    return hits.filter((s) => s === hit || (this.picked.has(hit.id) && this.picked.has(s.id) && isShared(s.at, hit.at)));
  }

  /** The stretch of a picked teammate's path under the pointer, by the waypoint it leads to. */
  private lineAt(e: PointerEvent): Stop | null {
    for (const id of this.chosen()) {
      const { stops, station } = this.planOf(id);
      const points = station ? undefined : this.links.paths().wayOf(pathKey(id))?.points;
      if (!points) continue;
      const at = points.findIndex((p) => this.near(e, p, NEAR_LINE));
      if (at < 0) continue;
      // Count the waypoints between here and the traveller.
      let index = 0;
      for (const p of points.slice(0, at)) if (index < stops.length - 1 && distance2d(p, stops[index]) < 0.6) index++;
      return { id, at: stops[index] };
    }
    return null;
  }

  private press(e: PointerEvent): void {
    this.pointer = e;
    if (this.drag) return;
    this.canvas.setPointerCapture(e.pointerId);
    const base = { at: e, moved: false };
    if (e.button !== 0) {
      this.drag = { kind: "pan", ...base };
      return;
    }
    const stops = this.stopsAt(e);
    if (stops.length > 0) {
      if (!this.picked.has(stops[0].id)) this.pick(stops[0].id, e.shiftKey);
      this.drag = { kind: "stop", ...base, stops };
      return;
    }
    const mate = this.mates().find((id) => this.states[id] && this.near(e, this.states[id], GRAB + 2));
    if (mate !== undefined) return this.pick(mate, e.shiftKey);
    const line = this.lineAt(e);
    this.drag = line ? { kind: "line", ...base, stop: line } : { kind: "press", ...base };
  }

  private move(e: PointerEvent): void {
    const { drag, pointer } = this;
    if (drag) {
      drag.moved ||= Math.hypot(e.clientX - drag.at.clientX, e.clientY - drag.at.clientY) > DRAG;
      if (drag.moved && drag.kind === "pan" && pointer) {
        const [from, to] = [this.window.toMap(pointer), this.window.toMap(e)];
        this.window.pan(from.x - to.x, from.z - to.z);
      }
    }
    this.pointer = e;
  }

  private release(e: PointerEvent): void {
    const { drag } = this;
    if (!drag || e.button !== drag.at.button) return;
    this.drag = null;
    if (drag.kind === "pan") {
      if (!drag.moved && e.button === 2) this.remove(this.stopsAt(e));
    } else if (drag.kind === "stop") {
      if (!drag.moved) return;
      for (const { id, at } of drag.stops) {
        this.put(id, e, (stops, spot) => {
          const i = stops.findIndex((p) => isShared(p, at));
          if (i >= 0) stops[i] = spot;
        });
      }
    } else if (drag.kind === "line" && drag.moved) {
      const { id, at } = drag.stop;
      this.put(id, e, (stops, spot) => stops.splice(Math.max(0, stops.findIndex((p) => isShared(p, at))), 0, spot));
    } else if (!drag.moved) {
      const to = this.chosen();
      if (to.length === 0) this.say("Pick a teammate first");
      for (const id of to) this.put(id, e, (stops, spot) => stops.push(spot), e.shiftKey);
    }
  }

  // -- Drawing -------------------------------------------------------------------

  /** `spotted` are the enemies that somebody on the squad has in view. Vehicles that nobody sees are left out of `cars`. */
  update(states: readonly SoldierState[], cars: readonly (CarState | undefined)[], spotted: readonly number[], marked: readonly MarkedEnemy[]): void {
    this.marked = marked;
    this.states = states;
    this.spotted = spotted;
    if (!this.open) return;
    const { canvas, g, window: view } = this;
    const [w, h] = [Math.round(canvas.clientWidth * devicePixelRatio), Math.round(canvas.clientHeight * devicePixelRatio)];
    if (w === 0 || h === 0) return;
    if (canvas.width !== w || canvas.height !== h) for (const c of [canvas, this.ground.canvas, this.things.canvas]) Object.assign(c, { width: w, height: h });
    this.drawLand();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = "#0b151c";
    g.fillRect(0, 0, w, h);
    g.drawImage(this.ground.canvas, 0, 0);
    g.drawImage(this.things.canvas, 0, 0);
    view.aim(g);
    this.drawPeople(cars);
    this.fillPanel();
  }

  private drawLand(): void {
    const { map, floors, topo, window: { key, px } } = this;
    const moved = key !== this.view;
    if (this.survey && !floors) topo.update(landOf(map), this.survey === "all" ? undefined : this.survey);
    if (moved || this.survey) {
      this.clear(this.ground);
      if (floors) floors.draw(this.ground, map.size);
      else topo.draw(this.ground, map.size, px);
    }
    if (moved || this.boxes !== map.boxes) {
      this.clear(this.things);
      this.drawThings(this.things, px);
    }
    this.view = key;
    this.boxes = map.boxes;
    this.survey = null;
  }

  private clear(g: CanvasRenderingContext2D): void {
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, g.canvas.width, g.canvas.height);
    this.window.aim(g);
  }

  private fade(g: CanvasRenderingContext2D, o: { x: number; y?: number; z: number }, most = 1): void {
    g.globalAlpha = most * (this.floors ? FADED[this.floors.seen(o)] : 1);
  }

  private drawThings(g: CanvasRenderingContext2D, px: number): void {
    const { map } = this;
    g.fillStyle = "rgb(38 40 44 / 0.75)";
    for (const { x, z, w, d } of map.roads) g.fillRect(x - w / 2, z - d / 2, w, d);
    for (const f of map.foliage) {
      this.fade(g, f);
      g.fillStyle = f.kind === "bush" ? "rgb(74 122 52 / 0.6)" : "rgb(150 156 72 / 0.45)";
      g.beginPath();
      g.ellipse(f.x, f.z, f.rx, f.rz, 0, 0, Math.PI * 2);
      g.fill();
    }
    // Roofs go over what is under them.
    const solids = [...map.boxes].sort((a, b) => Number(a.kind === "roof") - Number(b.kind === "roof"));
    for (const { x, y, z, hx, hy, hz, kind } of solids) {
      this.fade(g, { x, y: y - hy, z });
      g.fillStyle = FILL[kind] ?? "#777";
      if (kind === "trunk" || kind === "barrel") {
        ring(g, x, z, Math.max(kind === "trunk" ? 1 : 0.4, 2.5 * px));
        g.fill();
        continue;
      }
      // Thin walls would vanish when zoomed out.
      const [w, d] = [Math.max(hx * 2, 2 * px), Math.max(hz * 2, 2 * px)];
      g.fillRect(x - w / 2, z - d / 2, w, d);
    }
    g.globalAlpha = 1;
  }

  private drawPeople(cars: readonly (CarState | undefined)[]): void {
    const { g, states, picked, window: { px } } = this;
    for (const c of cars) {
      if (!c || c.status === VehicleStatus.Gone) continue;
      this.fade(g, c);
      drawVehicle(g, c.kind, c.x, c.z, headingOf(c.q), c.status === VehicleStatus.Wreck ? "#57504a" : "#9fb0ba", px);
    }
    const mates = this.mates();
    // Those picked go on top.
    const order = [...mates].sort((a, b) => Number(picked.has(a)) - Number(picked.has(b)));
    const plans = new Map(order.map((id) => [id, this.preview(id)]));
    for (const [id, plan] of plans) this.drawPath(id, plan);
    g.globalAlpha = 1;
    this.drawStops(plans);
    // The player's own soldier, running to cover or carrying on with an order.
    const own = this.links.mine();
    const run = own === null || !states[own] ? undefined : this.links.paths().wayOf("me")?.points;
    if (run && run.length > 1) this.line([states[own!], ...run.slice(1)], YOU, 1.5);

    for (const { at, kind } of this.marked) {
      g.globalAlpha = 1;
      g.beginPath();
      for (const [x, z] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) g.lineTo(at.x + x * 10 * px, at.z + z * 10 * px);
      g.closePath();
      g.strokeStyle = kind === "monitor" ? WATCHED : ENEMY;
      g.lineWidth = (kind === "kill" ? 2.5 : 1.25) * px;
      g.stroke();
    }
    for (const id of this.spotted) {
      const s = states[id];
      if (!s) continue;
      this.fade(g, s);
      drawFacing(g, s.x, s.z, s.yaw, ENEMY, 5 * px, px);
    }
    const mine = this.links.mine();
    for (const { id } of this.links.squad()) {
      const s = states[id];
      if (!s || s.life === Life.Dead) continue;
      this.fade(g, s);
      if (picked.has(id) && mates.includes(id)) {
        ring(g, s.x, s.z, 13 * px);
        g.strokeStyle = "#fff";
        g.lineWidth = 2 * px;
        g.stroke();
      }
      drawFacing(g, s.x, s.z, s.yaw, id === mine ? YOU : this.links.color(id), 6.5 * px, px);
      const down = s.life === Life.Downed ? ", down" : "";
      text(g, id === mine ? `You${down}` : this.links.name(id) + down, s.x, s.z - 21 * px, id === mine ? YOU : this.links.color(id), px);
    }
    g.globalAlpha = 1;
  }

  /** Someone's plan, with the change being dragged right now. */
  private preview(id: number): Plan & { dragged: boolean } {
    const { drag, pointer } = this;
    const plan = this.planOf(id);
    if (!drag?.moved || !pointer) return { ...plan, dragged: false };
    const at = { ...this.window.toMap(pointer), y: Infinity };
    const stops = [...plan.stops];
    const held = drag.kind === "stop" ? drag.stops.find((s) => s.id === id) : drag.kind === "line" && drag.stop.id === id ? drag.stop : undefined;
    const i = held ? stops.findIndex((p) => isShared(p, held.at)) : -1;
    if (i < 0) return { ...plan, dragged: false };
    stops.splice(i, drag.kind === "stop" ? 1 : 0, at);
    return { ...plan, stops, dragged: true };
  }

  /** A thin dashed line, drifting toward its end unless it is `still`. */
  private line(points: readonly { x: number; z: number }[], color: string, width: number, still = false): void {
    const { g, window: { px } } = this;
    g.lineJoin = "round";
    // Counted from the end, so that the dashes don't jump as the start moves along.
    const length = points.reduce((sum, p, i) => (i === 0 ? 0 : sum + distance2d(points[i - 1], p)), 0);
    g.lineDashOffset = -length - (still ? 0 : (performance.now() / 1000) * DRIFT * px);
    g.beginPath();
    for (const p of points) g.lineTo(p.x, p.z);
    g.strokeStyle = "rgb(0 0 0 / 0.5)";
    g.lineWidth = (width + 1.5) * px;
    g.stroke();
    g.setLineDash([DASH * px, GAP * px]);
    g.strokeStyle = color;
    g.lineWidth = width * px;
    g.stroke();
    g.setLineDash([]);
  }

  private drawPath(id: number, { stops, dragged }: Plan & { dragged: boolean }): void {
    const { g } = this;
    const from = this.states[id];
    if (!from || stops.length === 0) return;
    const width = this.picked.has(id) ? 2 : 1.25;
    g.globalAlpha = this.picked.has(id) ? 1 : 0.7;
    const way = dragged ? null : this.links.paths().wayOf(pathKey(id));
    if (!way) return this.line([from, ...stops], this.links.color(id), width, true);
    if (way.points.length > 1) this.line([from, ...way.points.slice(1)], this.links.color(id), width);
    if (way.blockedAt !== null) this.line([from, ...stops].slice(way.blockedAt), BLOCKED, width, true);
  }

  /** Numbered waypoints. Ones that teammates share are split between their colors. */
  private drawStops(plans: ReadonlyMap<number, Plan>): void {
    const { g, window: { px } } = this;
    const groups: { at: Vec3; ids: number[]; label: string; yaw: number | null }[] = [];
    for (const [id, { stops, station, yaw }] of plans) {
      stops.forEach((at, i) => {
        const last = i === stops.length - 1;
        const label = station ? { man: "G", ride: "V", grab: "!", hide: "B" }[station.kind] : String(i + 1);
        const same = groups.find((o) => isShared(o.at, at));
        if (same) {
          same.ids.push(id);
          same.label = label;
          same.yaw ??= last ? yaw : null;
        } else groups.push({ at, ids: [id], label, yaw: last ? yaw : null });
      });
    }
    for (const { at, ids, label, yaw } of groups) {
      if (at.y !== Infinity) this.fade(g, at);
      ring(g, at.x, at.z, DOT * px);
      g.fillStyle = "rgb(8 18 26 / 0.8)";
      g.fill();
      const turn = (Math.PI * 2) / ids.length;
      ids.forEach((id, i) => {
        g.beginPath();
        g.arc(at.x, at.z, DOT * px, i * turn, (i + 1) * turn);
        g.strokeStyle = this.links.color(id);
        g.lineWidth = (this.picked.has(id) ? 2 : 1.25) * px;
        g.stroke();
      });
      if (yaw !== null) {
        // An arc on the side they will watch.
        const facing = Math.atan2(-Math.cos(yaw), -Math.sin(yaw));
        g.beginPath();
        g.arc(at.x, at.z, (DOT + 4) * px, facing - Math.PI / 4, facing + Math.PI / 4);
        g.strokeStyle = this.links.color(ids[0]);
        g.lineWidth = 2 * px;
        g.stroke();
      }
      text(g, label, at.x, at.z + 0.5 * px, "#fff", px * 0.8);
    }
    g.globalAlpha = 1;
  }

  // -- Panel ---------------------------------------------------------------------

  private fillPanel(): void {
    const mates = this.mates();
    const chosen = this.chosen();
    const several = bySquad(this.links.squad()).length > 1;
    const rows = this.links.squad().map(({ id, role }, slot) => {
      const ai = mates.includes(id);
      const { order, stops, station } = this.planOf(id);
      const blocked = ai && stops.length > 0 && (this.links.paths().wayOf(pathKey(id))?.blockedAt ?? null) !== null;
      const doing = order === "go" && !station && stops.length > 0 ? `${stops.length} ${stops.length === 1 ? "waypoint" : "waypoints"}` : ORDER_TEXT[order];
      const life = this.states[id]?.life;
      const what = id === this.links.mine() ? "You" : life === Life.Dead ? "Killed" : life === Life.Downed ? "Down" : !ai ? "Player" : blocked ? "No way there" : order === "go" && stops.length === 0 ? "At their waypoint" : doing;
      return { id, slot: several ? "" : `${slot + 1}  `, ai, role: ROLE_TEXT[role], what, blocked, name: this.links.name(id), picked: chosen.includes(id) };
    });
    const anyStop = chosen.some((id) => this.planOf(id).stops.length > 0);
    const note = performance.now() < this.notice.until ? this.notice.text : chosen.length === 0 ? HELP : "";
    const listed = JSON.stringify([rows, anyStop, note]);
    if (listed === this.listed) return;
    this.listed = listed;
    this.note.textContent = note;
    this.list.classList.toggle("several", several);
    this.tools.forEach((b, i) => (b.disabled = chosen.length === 0 || (i === 0 && !anyStop)));
    rows.forEach((r, i) => {
      let b = this.list.children[i] as HTMLButtonElement | undefined;
      if (!b) {
        b = makeButton("", () => undefined);
        // Reads who it stands for at the time, because places in the list are used again.
        b.addEventListener("click", (e) => this.pick(Number((e.currentTarget as HTMLElement).dataset.id), e.shiftKey));
        this.list.append(b);
      }
      b.dataset.id = String(r.id);
      b.disabled = !r.ai;
      b.setAttribute("aria-pressed", String(r.picked));
      const name = make("b", "", r.slot + r.name);
      if (r.ai) name.style.color = this.links.color(r.id);
      b.replaceChildren(name, make("small", "", r.role), make("span", r.blocked ? "blocked" : "", r.what));
    });
    while (this.list.children.length > rows.length) this.list.lastElementChild!.remove();
  }
}

const isShared = (a: { x: number; y?: number; z: number }, b: { x: number; y?: number; z: number }) =>
  distance2d(a, b) < 0.05 && !(Math.abs((a.y ?? 0) - (b.y ?? 0)) > 1);

/** The ground of a map being played, craters included, in the form the map editor surveys. */
function landOf({ size, samples, heights, ground, water }: GameMap): Land {
  const relief = heights.reduce((most, h) => Math.max(most, h), 1);
  return { samples, levels: heights.map((h) => (h / relief) * WHITE), ground: ground ?? new Uint16Array(samples * samples), body: { size, relief, water } };
}
