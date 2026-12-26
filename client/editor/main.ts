import { CONVERTED, fetchLevel, listLevels } from "../local-files";
import {
  isFoliage, ITEM_KINDS, type ItemKind, ITEMS, type ItemSpec, type MapItem, usualItem,
} from "../../shared/items";
import { KIT_KINDS, KITS } from "../../shared/kits";
import { isLevelId, type Level, levelMap } from "../../shared/level";
import { contentsOf } from "../../shared/level-edit";
import { type Biome, BIOMES, type EnemyZone, type Route, type Site, type Spawn, type VehicleSpawn, type WaveEntry, terrainHeight } from "../../shared/map";
import { buildMap } from "../../shared/map-build";
import { cleanMapName, fitsLevel, isLevelEdit, LIMITS, MAP_SIZES, type MapSize, parseMapFile, parseSaved, type SavedFile, WHITE } from "../../shared/map-file";
import { BUILT_IN, BUILT_IN_IDS, isBuiltIn } from "../../shared/maps";
import { ApiError } from "../api";
import { deleteMap, fetchMap, listMaps, saveMap } from "../maps";
import { Artboard } from "./artboard";
import { VEHICLE_KINDS, type VehicleKind, VEHICLES } from "../../shared/vehicle";
import { type Surface, SURFACES } from "../../shared/surface";
import { compassPoint, MAX_WIND, USUAL_WIND, type Wind } from "../../shared/wind";
import { type Brush, brushOn, dab } from "./brush";
import { GROUND_KEY } from "../level-editor/to-heightmap";
import { blankMap, MapDocument, type Ref, round, type Traveller } from "./document";
import type { FloorPlan } from "./floor-plan";
import { contourGap, SURFACE_LOOK } from "./topo";
import type { Viewer } from "./viewer";

type Tool =
  | { type: "select" }
  | { type: "brush"; brush: Brush }
  | { type: "surface"; surface: Surface | null }
  | { type: "item"; kind: ItemKind }
  | { type: "zone" }
  | { type: "guard" }
  | { type: "route" }
  | { type: "stand" }
  | { type: "entry"; by: WaveEntry["by"] }
  | { type: "site"; use: Site["use"] }
  | { type: "vehicle"; kind: VehicleKind };

function find<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing #${id}`);
  return el as T;
}

const DRAFT = "mapDraft";
/** Off until the last draft is open, which takes a while with a level, so that it isn't written over before. */
let keeps = false;
/** Smallest and largest brush radius in metres. */
const BRUSH_SIZE = [4, 50] as const;
const PAINT_SIZE = [3, 50] as const;
const BRUSH_LABELS: Record<Brush, string> = {
  raise: "Raise", lower: "Lower", smooth: "Smooth", level: "Level", paint: "Set height", roughen: "Roughen",
};
const BIOME_LABELS: Record<Biome, string> = { desert: "Desert", forest: "Forest", swamp: "Swamp", city: "City" };

// -- State ----------------------------------------------------------------------

let tool: Tool = { type: "brush", brush: "raise" };
let selected: Ref | null = null;
const brush = { radius: 14, strength: 40, height: 40 };
const paint = { radius: 8, cover: 100 };
/** The brush in use, if any, for shaping or painting the ground. */
const brushInUse = () => (tool.type === "brush" ? brush : tool.type === "surface" ? paint : null);
/** What the next placed object looks like. Remembers the last settings for each kind. */
const nextItem = new Map<ItemKind, MapItem>();
const nextZone: EnemyZone = { x: 0, z: 0, radius: 12, count: 4 };
const nextSpawn: Spawn = { x: 0, z: 0, yaw: 0 };
const nextVehicle: VehicleSpawn = { x: 0, z: 0, yaw: 0, kind: "jeep", team: 1, crew: 2 };
/** The route being drawn. It joins the map with its second point, and `index` says where. */
let drawing: { points: Route["points"]; index: number | null; traveller: Traveller | null } | null = null;
let pointer: { x: number; z: number } | null = null;

const itemFor = (kind: ItemKind): MapItem => {
  let o = nextItem.get(kind);
  if (!o) nextItem.set(kind, (o = usualItem(kind, 0, 0)));
  return o;
};

let refreshTimer = 0;
const status = find("status");

function say(text: string, bad = false): void {
  status.textContent = text;
  status.classList.toggle("bad", bad);
}

const doc: MapDocument = new MapDocument(blankMap(), null, () => {
  // The first call comes from the constructor, before anything else here exists.
  queueMicrotask(refresh);
});
const board = new Artboard(find("artboard"), doc);

/** Bring everything on screen in line with the map. The slow parts wait until editing pauses. */
function refresh(): void {
  if (selected && !doc.get(selected)) selected = null;
  // Undo can take back a route while it is being drawn.
  if (drawing && (drawing.index === null || !doc.body.routes[drawing.index])) drawing = null;
  // The last complaint may no longer be true.
  if (status.classList.contains("bad")) say("");
  redraw();
  drawSettings();
  drawMapSettings();
  find<HTMLButtonElement>("undo").disabled = !doc.canUndo;
  find<HTMLButtonElement>("redo").disabled = !doc.canRedo;
  scheduleCheck();
}

function scheduleCheck(): void {
  clearTimeout(refreshTimer);
  refreshTimer = window.setTimeout(keepAndCheck, 300);
}

function keepAndCheck(): void {
  const file = doc.toFile();
  if (keeps || doc.canUndo) localStorage.setItem(DRAFT, JSON.stringify({ file, id: doc.id }));
  const answer = findProblems(file);
  const id = checks;
  answer.then((problems) => {
    // Only the newest answer still fits the map.
    if (id === checks) showProblems(problems);
  }, checkFailed);
}

const checker = new Worker(new URL("./check.ts", import.meta.url), { type: "module" });
let checks = 0;

/** What makes a map unplayable. */
const findProblems = (file: SavedFile) =>
  new Promise<string[]>((resolve, reject) => {
    const id = ++checks;
    const done = new AbortController();
    checker.addEventListener("message", ({ data }: MessageEvent<{ id: number; problems: string[] }>) => {
      if (data.id !== id) return;
      done.abort();
      resolve(data.problems);
    }, done);
    checker.addEventListener("error", (e) => {
      done.abort();
      reject(new Error(e.message));
    }, done);
    checker.postMessage({ id, file });
  });

function checkFailed(error: unknown): void {
  console.error("Map check failed", error);
  say("Couldn't check this map for problems", true);
}

function showProblems(problems: string[]): void {
  const box = find("problems");
  box.hidden = problems.length === 0;
  box.querySelector("ul")!.replaceChildren(
    ...problems.map((p) => {
      const li = document.createElement("li");
      li.textContent = p;
      return li;
    }),
  );
}

// -- Artboard ---------------------------------------------------------------------

let drawQueued = false;

/** Update the picture once before the next frame, however often this is called. */
function draw(): void {
  if (drawQueued) return;
  drawQueued = true;
  requestAnimationFrame(drawNow);
}

/** Like `draw`, after the map itself changed. */
function redraw(): void {
  board.groundChanged();
  board.thingsChanged();
  draw();
}

function drawNow(): void {
  drawQueued = false;
  board.draw(selected, pointer && { ...pointer, brush: brushInUse()?.radius ?? null, ghost: ghost(pointer) });
  find("hint").textContent = hint();
}

function ghost({ x, z }: { x: number; z: number }) {
  switch (tool.type) {
    case "item":
      return board.ghostOf({ ...itemFor(tool.kind), x, z });
    case "vehicle":
      return board.ghostOf({ ...nextVehicle, kind: tool.kind, x, z });
    case "zone":
      return board.enemyGhost(x, z, nextZone.radius, nextZone.count, 0);
    case "guard":
      return board.enemyGhost(x, z, null, 1, nextSpawn.yaw);
    case "stand":
      return board.standGhost(x, z, nextSpawn.yaw);
    case "entry":
      return board.entryGhost({ x, z, by: tool.by });
    case "site":
      return board.siteGhost({ x, z, use: tool.use });
    case "route": {
      const from = drawing && (drawing.index === null ? drawing.points : doc.body.routes[drawing.index].points).at(-1);
      return board.routeGhost(from ? [from, { x, z }] : [{ x, z }]);
    }
    default:
      return null;
  }
}

function hint(): string {
  const high = pointer && (board.plan ? board.plan.floorAt(pointer.x, pointer.z) : doc.metresAt(pointer.x, pointer.z));
  const at = high === null ? "" : `${high.toFixed(1)} m high. `;
  switch (tool.type) {
    case "brush":
      return `${at}Drag to ${BRUSH_LABELS[tool.brush].toLowerCase()}. [ and ] change the brush size. Scroll to zoom, right-drag to move around.`;
    case "surface":
      return `Drag to ${tool.surface ? "paint" : "clear the paint"}. [ and ] change the brush size. Scroll to zoom, right-drag to move around.`;
    case "select":
      if (selected?.list === "routes") return "Drag to move this point. Delete removes it.";
      if (selected) return "Drag to move, R to turn, Delete to remove.";
      return board.plan ? `${at}Click something to change it. [ and ] take storeys off and put them back.` : "Click something to change it.";
    case "item":
      return paints(tool.kind) ? "Click to place one, or drag to scatter several." : "Click to place. R turns it.";
    case "route":
      return drawing?.points.length ? "Click to add the next point. Enter finishes the route." : "Click where the route starts.";
    case "stand":
      return "Click where the squad starts in wave mode. Without this it starts at the team 1 start. R turns it.";
    case "entry":
      return `Click where waves arrive ${tool.by === "foot" ? "on foot" : "in vehicles"}. Without any, the game picks places around the squad.`;
    case "site":
      return tool.use === "toilet" ? "Click where enemies nearby go to relieve themselves." : "Click where enemies take the dead once they stop searching.";
    default:
      return tool.type === "zone" ? "Click to place. Enemies start at random spots inside." : "Click to place. R turns it.";
  }
}

const paints = (kind: ItemKind) => ITEMS[kind].group === "Trees and rocks" || isFoliage(kind);
const vary = (v: number, [lo, , hi]: ItemSpec["h"]) => round(Math.min(hi, Math.max(lo, v * (0.8 + Math.random() * 0.4))));

/** Where something put here would go. On a level that is the floor in view, and null without one. */
function spotAt({ x, z }: { x: number; z: number }): { x: number; y?: number; z: number } | null {
  if (!board.plan) return { x: round(x), z: round(z) };
  const y = board.plan.floorAt(x, z);
  if (y === null) say("There is no floor here", true);
  return y === null ? null : { x: round(x), y: round(y), z: round(z) };
}

/** Returns false when it can't go there or a limit is reached. */
function place(x: number, z: number): boolean {
  const at = spotAt({ x, z });
  if (!at) return false;
  const { body, limits } = doc;
  const full = (what: string, max: number) => {
    say(`A map can have ${max} ${what} at most`, true);
    return false;
  };
  switch (tool.type) {
    case "item": {
      if (body.items.length >= limits.items) return full("objects", limits.items);
      const o = { ...itemFor(tool.kind), ...at };
      const spec = ITEMS[tool.kind];
      if (paints(tool.kind)) Object.assign(o, { w: vary(o.w, spec.w), d: vary(o.d, spec.d), h: vary(o.h, spec.h) });
      body.items.push(o);
      break;
    }
    case "zone":
      if (body.zones.length >= limits.zones) return full("enemy zones", limits.zones);
      body.zones.push({ ...nextZone, ...at });
      break;
    case "guard":
      if (body.guards.length >= limits.enemies) return full("enemies", limits.enemies);
      body.guards.push({ ...nextSpawn, ...at });
      break;
    case "vehicle":
      if (body.vehicles.length >= limits.vehicles) return full("vehicles", limits.vehicles);
      body.vehicles.push({ ...nextVehicle, kind: tool.kind, ...(nextVehicle.crew && { crew: Math.min(nextVehicle.crew, VEHICLES[tool.kind].seats.length) }), ...at });
      break;
    case "stand":
      // There is only one, so placing it again moves it.
      body.stands = [{ ...nextSpawn, ...at }];
      break;
    case "entry":
      if (body.entries.length >= limits.entries) return full("wave entry points", limits.entries);
      body.entries.push({ ...at, by: tool.by });
      break;
    case "site":
      if (body.sites.length >= limits.sites) return full("toilets and places for bodies", limits.sites);
      body.sites.push({ ...at, use: tool.use });
      break;
    case "route":
      return placePoint(at);
  }
  return true;
}

function placePoint(at: Route["points"][number]): boolean {
  const { routes } = doc.body;
  if (!drawing && routes.length >= doc.limits.routes) {
    say(`A map can have ${doc.limits.routes} routes at most`, true);
    return false;
  }
  if (!drawing?.points.length) drawing = { points: [at], index: null, traveller: drawing?.traveller ?? null };
  else if (drawing.index === null) {
    drawing.index = routes.push({ end: "return", points: [...drawing.points, at] }) - 1;
    if (drawing.traveller) drawing.traveller.route = drawing.index;
  } else {
    const { points } = routes[drawing.index];
    points.push(at);
    if (points.length >= LIMITS.routePoints[1]) finishRoute();
  }
  return true;
}

/** Stop drawing and show the settings of the new route. */
function finishRoute(): void {
  const index = drawing?.index;
  choose({ type: "select" });
  if (index == null) return;
  selected = { list: "routes", index, point: doc.body.routes[index].points.length - 1 };
  drawSettings();
  draw();
}

/** Draw a route that this enemy or vehicle will follow. */
function drawRouteFrom(o: Traveller): void {
  if (doc.body.routes.length >= doc.limits.routes) return say(`A map can have ${doc.limits.routes} routes at most`, true);
  choose({ type: "route" });
  drawing = { points: [], index: null, traveller: o };
  draw();
}

const inside = (p: { x: number; z: number }) => Math.max(Math.abs(p.x), Math.abs(p.z)) <= doc.body.size / 2;

interface Drag {
  kind: "pan" | "move" | "stroke" | "scatter";
  from: { x: number; z: number };
  /** Offset from the pointer to the object being moved. */
  grip?: { x: number; z: number };
  target?: number;
  moved?: boolean;
}
let drag: Drag | null = null;

board.window.canvas.addEventListener("pointerdown", (e) => {
  const p = board.window.toMap(e);
  board.window.canvas.setPointerCapture(e.pointerId);
  pointer = p;
  if (e.button !== 0) {
    drag = { kind: "pan", from: p };
    return;
  }
  if (tool.type === "select") {
    selected = doc.pick(p.x, p.z, board.window.slack, board.inView);
    const o = selected && doc.get(selected);
    drag = o ? { kind: "move", from: p, grip: { x: o.x - p.x, z: o.z - p.z } } : null;
    drawSettings();
    draw();
    return;
  }
  if (brushInUse()) {
    doc.begin();
    drag = { kind: "stroke", from: p, target: tool.type === "brush" && tool.brush === "paint" ? (brush.height / 100) * WHITE : doc.levelAt(p.x, p.z) };
    lastDab = performance.now();
    requestAnimationFrame(stroke);
    return;
  }
  if (!inside(p)) return;
  if (tool.type === "route" && !drawing?.points.length) {
    // One point isn't a route yet, so there is nothing to undo.
    const at = spotAt(p);
    if (at) placePoint(at);
    draw();
    return;
  }
  if (!spotAt(p)) return;
  doc.begin();
  if (place(p.x, p.z) && tool.type === "item" && paints(tool.kind)) drag = { kind: "scatter", from: p };
  doc.changed();
});

board.window.canvas.addEventListener("pointermove", (e) => {
  const p = board.window.toMap(e);
  pointer = p;
  if (drag?.kind === "pan") {
    board.window.pan(drag.from.x - p.x, drag.from.z - p.z);
    pointer = board.window.toMap(e);
  } else if (drag?.kind === "move" && selected && drag.grip) {
    if (!drag.moved) {
      if (Math.hypot(p.x - drag.from.x, p.z - drag.from.z) < board.window.slack) return;
      doc.begin();
      drag.moved = true;
    }
    doc.moveTo(selected, p.x + drag.grip.x, p.z + drag.grip.z);
    board.thingsChanged();
  } else if (drag?.kind === "scatter" && Math.hypot(p.x - drag.from.x, p.z - drag.from.z) > 4.5 && inside(p)) {
    drag.from = p;
    const loose = () => (Math.random() - 0.5) * 3;
    const edge = doc.body.size / 2;
    const clampIn = (v: number) => Math.min(edge, Math.max(-edge, v));
    if (!place(clampIn(p.x + loose()), clampIn(p.z + loose()))) drag = null;
    board.thingsChanged();
  }
  draw();
});

function endDrag(): void {
  const changed = drag?.kind === "stroke" || drag?.kind === "scatter" || drag?.moved;
  drag = null;
  if (changed) doc.changed();
}
board.window.canvas.addEventListener("pointerup", endDrag);
board.window.canvas.addEventListener("pointercancel", endDrag);
board.window.canvas.addEventListener("pointerleave", () => {
  if (drag) return;
  pointer = null;
  draw();
});
board.window.canvas.addEventListener("contextmenu", (e) => e.preventDefault());
board.window.canvas.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    board.window.zoomAt(e);
    pointer = board.window.toMap(e);
    draw();
  },
  { passive: false },
);

let lastDab = 0;
/** Holding the brush still keeps working the ground, like an airbrush. */
function stroke(now: number): void {
  const { radius } = brushInUse() ?? {};
  if (drag?.kind !== "stroke" || !radius || !pointer) return;
  const dt = Math.min(0.05, Math.max(0, (now - lastDab) / 1000));
  lastDab = now;
  const half = doc.body.size / 2;
  // Fill the gap since the last frame, so quick strokes stay in one piece.
  const { from } = drag;
  const steps = Math.max(1, Math.ceil(Math.hypot(pointer.x - from.x, pointer.z - from.z) / (radius / 3)));
  for (let i = 1; i <= steps; i++) {
    const at = {
      x: (from.x + ((pointer.x - from.x) * i) / steps + half) / 2,
      z: (from.z + ((pointer.z - from.z) * i) / steps + half) / 2,
      radius: radius / 2,
    };
    if (tool.type === "surface") brushOn(doc.ground, doc.samples, { ...at, surface: tool.surface, cover: paint.cover / 100 });
    if (tool.type !== "brush") continue;
    dab(doc.levels, doc.samples, {
      ...at,
      brush: tool.brush,
      // Full strength moves the ground by about 25 metres per second.
      amount: (dt * 25 * (brush.strength / 100)) / doc.body.relief / steps,
      target: drag.target ?? 0,
    });
  }
  drag.from = pointer;
  board.groundChanged({
    minX: Math.min(from.x, pointer.x) - radius, maxX: Math.max(from.x, pointer.x) + radius,
    minZ: Math.min(from.z, pointer.z) - radius, maxZ: Math.max(from.z, pointer.z) + radius,
  });
  draw();
  requestAnimationFrame(stroke);
}

new ResizeObserver(() => {
  const { clientWidth: w, clientHeight: h } = board.window.canvas;
  board.window.canvas.width = Math.round(w * devicePixelRatio);
  board.window.canvas.height = Math.round(h * devicePixelRatio);
  // Setting the size cleared the canvas, so don't wait for the next frame.
  drawNow();
}).observe(board.window.canvas);

// -- Tools -------------------------------------------------------------------------

function buildTools(): void {
  const nav = find("tools");
  nav.replaceChildren();
  const { level } = doc;
  const group = (title: string, tools: [string, Tool][]) => {
    const h = document.createElement("h2");
    h.textContent = title;
    const box = document.createElement("div");
    for (const [label, t] of tools) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.dataset.tool = JSON.stringify(t);
      if (t.type === "surface" && t.surface) {
        const swatch = document.createElement("i");
        swatch.style.background = `rgb(${SURFACE_LOOK[t.surface].colour.join(" ")})`;
        b.prepend(swatch);
      }
      b.addEventListener("click", () => choose(t));
      box.append(b);
    }
    nav.append(h, box);
  };
  const items = (name: ItemSpec["group"]) =>
    ITEM_KINDS.filter((k) => ITEMS[k].group === name && (!level || fitsLevel(k))).map((kind): [string, Tool] => [ITEMS[kind].label, { type: "item", kind }]);
  group("Edit", [["Select and move", { type: "select" }]]);
  if (!level) group("Terrain", Object.entries(BRUSH_LABELS).map(([b, label]) => [label, { type: "brush", brush: b as Brush }]));
  if (!level) group("Paint the ground", [
    ...SURFACES.map((surface): [string, Tool] => [SURFACE_LOOK[surface].label, { type: "surface", surface }]),
    ["Clear paint", { type: "surface", surface: null }],
  ]);
  for (const name of ["Trees and rocks", "Foliage", "Buildings", "Walls", "Props"] as const) if (items(name).length > 0) group(name, items(name));
  const guard: [string, Tool] = ["Enemy spawn point", { type: "guard" }];
  group("Enemies", level ? [guard] : [["Enemy zone", { type: "zone" }], guard]);
  group("Between fights", [["Toilet", { type: "site", use: "toilet" }], ["Place for bodies", { type: "site", use: "bodies" }]]);
  group("Wave mode", [
    ["Squad start", { type: "stand" }], ["Entry on foot", { type: "entry", by: "foot" }], ["Vehicle entry", { type: "entry", by: "vehicle" }],
  ]);
  group("Routes", [["Draw a route", { type: "route" }]]);
  group("Vehicles", VEHICLE_KINDS.map((kind) => [VEHICLES[kind].name, { type: "vehicle", kind }]));
}

function choose(t: Tool): void {
  tool = t;
  drawing = null;
  if (t.type !== "select") selected = null;
  const key = JSON.stringify(t);
  for (const b of document.querySelectorAll<HTMLButtonElement>("#tools button")) {
    b.setAttribute("aria-pressed", String(b.dataset.tool === key));
  }
  drawSettings();
  draw();
}

// -- Settings ------------------------------------------------------------------------

interface Slider {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  show?: (v: number) => string;
  set(v: number): void;
}

/** `edits` says whether this changes the map, and so belongs in the undo history. */
function slider({ label, value, min, max, step, show = String, set }: Slider, edits: boolean): HTMLElement {
  const root = document.createElement("label");
  root.className = "field";
  const input = Object.assign(document.createElement("input"), { type: "range", min: String(min), max: String(max), step: String(step) });
  input.value = String(value);
  const out = document.createElement("output");
  out.textContent = show(value);
  let started = false;
  input.addEventListener("input", () => {
    if (edits && !started) doc.begin();
    started = true;
    set(Number(input.value));
    out.textContent = show(Number(input.value));
    if (!edits) return draw();
    redraw();
    scheduleCheck();
  });
  input.addEventListener("change", () => {
    started = false;
    if (edits) doc.changed();
  });
  root.append(label, input, out);
  return root;
}

function picker<T extends string | number | undefined>(
  label: string, value: T, options: readonly (readonly [T, string])[], set: (v: T) => void, edits: boolean,
): HTMLElement {
  const root = document.createElement("label");
  root.className = "field";
  const input = document.createElement("select");
  input.append(...options.map(([v, text], i) => new Option(text, String(i), false, v === value)));
  input.addEventListener("change", () => {
    if (edits) doc.begin();
    set(options[Number(input.value)][0]);
    if (edits) doc.changed();
    else draw();
  });
  root.append(label, input);
  return root;
}

function checkbox(label: string, text: string, value: boolean, set: (v: boolean) => void): HTMLElement {
  const root = document.createElement("label");
  root.className = "field";
  const input = Object.assign(document.createElement("input"), { type: "checkbox", checked: value });
  input.addEventListener("change", () => {
    doc.begin();
    set(input.checked);
    doc.changed();
  });
  const choice = document.createElement("span");
  choice.append(input, text);
  root.append(label, choice);
  return root;
}

/** Swap the fields but keep keyboard focus on the one in use. */
function fill(box: HTMLElement, fields: HTMLElement[]): void {
  const controls = () => [...box.querySelectorAll<HTMLElement>("input, select, button")];
  const at = controls().indexOf(document.activeElement as HTMLElement);
  box.replaceChildren(...fields);
  if (at >= 0) controls()[at]?.focus();
}

const metres = (v: number) => `${v} m`;

function itemFields(o: MapItem, edits: boolean): HTMLElement[] {
  const spec = ITEMS[o.kind];
  if (o.kind === "supply") {
    return [picker("Holds", o.kit, KIT_KINDS.map((k) => [k, KITS[k].label[0].toUpperCase() + KITS[k].label.slice(1)] as const), (v) => (o.kit = v), edits)];
  }
  const names = {
    w: spec.group === "Walls" ? "Length" : "Width",
    d: o.kind === "road" ? "Length" : "Depth",
    h: spec.storeys ? "Storeys" : "Height",
  };
  return (["w", "d", "h"] as const).flatMap((key) => {
    const [min, , max] = spec[key];
    if (min === max) return [];
    const whole = key === "h" && spec.storeys;
    const step = whole ? 1 : max - min > 20 ? 0.5 : 0.1;
    return [slider({ label: names[key], value: o[key], min, max, step, show: whole ? String : metres, set: (v) => (o[key] = v) }, edits)];
  });
}

const zoneFields = (o: EnemyZone, edits: boolean) => [
  slider({ label: "Radius", value: o.radius, min: LIMITS.zoneRadius[0], max: LIMITS.zoneRadius[1], step: 1, show: metres, set: (v) => (o.radius = v) }, edits),
  slider({ label: "Enemies", value: o.count, min: 1, max: LIMITS.zoneCount, step: 1, set: (v) => (o.count = v) }, edits),
];
const routeField = (o: Traveller) =>
  picker<number | undefined>("Route", o.route, [[undefined, "None"], ...doc.body.routes.map((_, i) => [i, `Route ${i + 1}`] as const)], (v) => {
    if (v === undefined) delete o.route;
    else o.route = v;
  }, true);

/** Which storey of a level something is on, where there are several. */
function floorField(o: { x: number; y?: number; z: number }): HTMLElement[] {
  const floors = doc.floorsAt(o.x, o.z);
  if (floors.length < 2 || o.y === undefined) return [];
  const { y } = o;
  const here = floors.reduce((best, f) => (Math.abs(f - y) < Math.abs(best - y) ? f : best));
  return [picker("Floor at", here, floors.map((f) => [f, `${f} m`] as const), (v) => doc.setFloor(o, v), true)];
}

/** Vehicles belong to an enemy crew, or wait empty near a team's start. */
function vehicleFields(o: VehicleSpawn, kind: VehicleSpawn["kind"], edits: boolean): HTMLElement[] {
  const crewed = (o.crew ?? 0) > 0;
  const user = picker(
    "For", crewed ? 2 : o.team, [[2, "Enemy crew"], [0, "Players, team 1"], [1, "Players, team 2"]] as const,
    (v) => {
      o.crew = v === 2 ? 2 : 0;
      o.team = v === 0 ? 0 : 1;
      if (v !== 2) delete o.route;
      if (!edits) drawSettings();
    }, edits,
  );
  if (!crewed) return [user];
  // The slider's range depends on the vehicle, and the crew set for another may not fit in this one.
  const crew = Math.min(o.crew!, VEHICLES[kind].seats.length);
  return [user, slider({ label: "Crew", value: crew, min: 1, max: VEHICLES[kind].seats.length, step: 1, set: (v) => (o.crew = v) }, edits)];
}

const ENTRY_KINDS = [["foot", "On foot"], ["vehicle", "In vehicles"]] as const;
const SITE_USES = [["toilet", "Toilet"], ["bodies", "Bodies"]] as const;
const ROUTE_ENDS = [["return", "Go back and forth"], ["stay", "One way, then stay"]] as const;

function button(label: string, run: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = label;
  b.addEventListener("click", run);
  return b;
}

function drawSettings(): void {
  const box = find("settings");
  const title = (text: string, ...fields: HTMLElement[]) => {
    find("settings-title").textContent = text;
    fill(box, fields);
  };
  const o = selected && doc.get(selected);
  if (selected && o) {
    const row = document.createElement("div");
    row.className = "row";
    if (selected.list === "routes") {
      const { index } = selected;
      row.append(button("Remove point", removeIt), button("Remove route", () => removeRoute(index)));
      const route = doc.body.routes[index];
      return title(`Route ${index + 1}`, picker("At the end", route.end, ROUTE_ENDS, (v) => (route.end = v), true), ...floorField(o), row);
    }
    if ("turn" in o || "yaw" in o) row.append(button("Turn", turnIt));
    if (selected.list !== "spawns") row.append(button("Remove", removeIt));
    row.append(button("Show in 3D", () => void show3d(o)));
    const travels = selected.list === "zones" || selected.list === "guards" || ("crew" in o && (o.crew ?? 0) > 0);
    const extra = [...floorField(o), ...(travels ? [routeField(o as Traveller)] : [])];
    if (travels) row.append(button("Draw a route", () => drawRouteFrom(o as Traveller)));
    if ("by" in o) title("Wave entry point", picker("Arrive", o.by, ENTRY_KINDS, (v) => (o.by = v), true), ...extra, row);
    else if ("use" in o) title("Place for enemies", picker("Used for", o.use, SITE_USES, (v) => (o.use = v), true), ...extra, row);
    else if (selected.list === "stands") title("Wave mode start", ...extra, row);
    else if ("turn" in o) title(ITEMS[o.kind].label, ...itemFields(o, true), ...extra, row);
    else if ("radius" in o) title("Enemy zone", ...zoneFields(o, true), ...extra, row);
    else if ("kind" in o) title(VEHICLES[o.kind].name, ...vehicleFields(o, o.kind, true), ...extra, row);
    else title(selected.list === "guards" ? "Enemy spawn point" : `Team ${selected.index + 1} start`, ...extra, row);
    return;
  }
  switch (tool.type) {
    case "select":
      return title("Nothing selected");
    case "brush": {
      const fields = [
        slider({ label: "Brush size", value: brush.radius, min: BRUSH_SIZE[0], max: BRUSH_SIZE[1], step: 1, show: metres, set: (v) => (brush.radius = v) }, false),
        slider({ label: "Strength", value: brush.strength, min: 5, max: 100, step: 5, show: (v) => `${v}%`, set: (v) => (brush.strength = v) }, false),
      ];
      if (tool.brush === "paint") {
        const show = (v: number) => `${((v / 100) * doc.body.relief).toFixed(1)} m`;
        fields.push(slider({ label: "Height", value: brush.height, min: 0, max: 100, step: 1, show, set: (v) => (brush.height = v) }, false));
      }
      return title(`${BRUSH_LABELS[tool.brush]} brush`, ...fields);
    }
    case "surface":
      return title(
        tool.surface ? `${SURFACE_LOOK[tool.surface].label} paint` : "Clear paint",
        slider({ label: "Brush size", value: paint.radius, min: PAINT_SIZE[0], max: PAINT_SIZE[1], step: 1, show: metres, set: (v) => (paint.radius = v) }, false),
        slider({ label: "Cover", value: paint.cover, min: 10, max: 100, step: 5, show: (v) => `${v}%`, set: (v) => (paint.cover = v) }, false),
      );
    case "item":
      return title(ITEMS[tool.kind].label, ...itemFields(itemFor(tool.kind), false));
    case "zone":
      return title("Enemy zone", ...zoneFields(nextZone, false));
    case "stand":
      return title("Wave mode start");
    case "entry":
      return title("Wave entry point");
    case "guard":
      return title("Enemy spawn point");
    case "vehicle":
      return title(VEHICLES[tool.kind].name, ...vehicleFields(nextVehicle, tool.kind, false));
    case "route":
      return title("Route", button("Finish route", finishRoute));
  }
}

const clock = (hour: number) => `${String(Math.floor(hour) % 24).padStart(2, "0")}:${String(Math.round((hour % 1) * 60)).padStart(2, "0")}`;

function windFields(): HTMLElement[] {
  // Older maps have none of their own until it is set.
  const wind = doc.body.wind ?? USUAL_WIND;
  const set = (change: Partial<Wind>) => (doc.body.wind = { ...(doc.body.wind ?? USUAL_WIND), ...change });
  return [
    slider({ label: "Wind", value: wind.speed, min: 0, max: MAX_WIND, step: 0.5, show: (v) => (v === 0 ? "None" : `${v} m/s`), set: (speed) => set({ speed }) }, true),
    slider({ label: "Wind blows toward", value: wind.toward, min: 0, max: 345, step: 15, show: (v) => `${compassPoint(v)}, ${v}°`, set: (toward) => set({ toward }) }, true),
  ];
}

function drawMapSettings(): void {
  const { body } = doc;
  const name = find<HTMLInputElement>("map-name");
  if (document.activeElement !== name) name.value = body.name;
  if (doc.level && board.plan) return drawLevelSettings(doc.level, board.plan);
  const wet = body.water !== null;
  const fields = [
    picker("Landscape", body.biome, BIOMES.map((b) => [b, BIOME_LABELS[b]] as const), (v) => (body.biome = v), true),
    slider({ label: "Time of day", value: body.hour, min: 0, max: 24, step: 0.5, show: clock, set: (v) => (body.hour = v) }, true),
    picker<MapSize>("Size", body.size as MapSize, MAP_SIZES.map((s) => [s, `${s} × ${s} m`] as const), resizeMap, true),
    slider({ label: "Highest", value: body.relief, min: LIMITS.relief[0], max: LIMITS.relief[1], step: 1, show: metres, set: setRelief }, true),
    checkbox("Water", "Enable water", wet, (on) => (body.water = on ? doc.lowGround() : null)),
  ];
  fields.push(...windFields());
  if (wet) {
    const note = document.createElement("p");
    note.className = "note";
    const cover = () => (note.textContent = `${Math.round(doc.flooded() * 100)}% of the map is under water`);
    cover();
    fields.push(slider({
      label: "Water level", value: body.water!, min: 0, max: body.relief, step: 0.1, show: metres,
      set: (v) => {
        body.water = v;
        cover();
      },
    }, true), note);
  }
  const gap = contourGap(body.relief);
  find("legend").textContent = `Contour lines every ${gap} m, bold every ${gap * 5} m`;
  fill(find("map-settings"), fields);
}

/** The level itself stays as it is, so there is only the choice of what to look at. */
function drawLevelSettings({ info }: Level, plan: FloorPlan): void {
  const note = document.createElement("p");
  note.textContent = `${info.name}, ${info.size} × ${info.size} m. Its ground, buildings and trees stay as they are.`;
  const { low, high } = plan;
  find("legend").textContent = `From ${low} m to ${high} m high. Dark lines are walls, and nobody can walk on grey ground`;
  fill(find("map-settings"), [
    note, slider({ label: "Show up to", value: plan.cut, min: low, max: high, step: 0.5, show: metres, set: cutAt }, false),
    ...windFields(),
  ]);
}

/** Take everything above this height off the level. */
function cutAt(height: number): void {
  const { plan } = board;
  if (!plan) return;
  plan.cut = Math.min(plan.high, Math.max(plan.low, height));
  if (selected) {
    const o = doc.get(selected);
    if (o && !board.inView(o)) selected = null;
    drawSettings();
  }
  redraw();
}

function resizeMap(size: MapSize): void {
  const lost = doc.resize(size);
  board.window.reset();
  say(lost > 0 ? `${lost} ${lost === 1 ? "object" : "objects"} on the land cut off ${lost === 1 ? "was" : "were"} removed. Undo brings everything back` : "");
}

function setRelief(v: number): void {
  doc.body.relief = v;
  if (doc.body.water !== null) doc.body.water = Math.min(doc.body.water, v);
}

// -- Actions -------------------------------------------------------------------------

function turnIt(): void {
  const o = selected && doc.get(selected);
  if (o) {
    doc.begin();
    doc.turn(o);
    doc.changed();
    return;
  }
  if (tool.type === "item") doc.turn(itemFor(tool.kind));
  else if (tool.type === "vehicle") doc.turn(nextVehicle);
  else if (tool.type === "guard" || tool.type === "stand") doc.turn(nextSpawn);
  draw();
}

function removeRoute(index: number): void {
  doc.begin();
  doc.removeRoute(index);
  selected = null;
  doc.changed();
}

function removeIt(): void {
  if (!selected || selected.list === "spawns") return;
  doc.begin();
  doc.remove(selected);
  selected = null;
  doc.changed();
}

addEventListener("keydown", (e) => {
  if (document.querySelector("dialog[open]")) return;
  const key = e.key.toLowerCase();
  const typing = e.target instanceof HTMLInputElement && e.target.type !== "range";
  if (typing) return;
  if ((e.ctrlKey || e.metaKey) && (key === "z" || key === "y")) {
    e.preventDefault();
    if (drag) return;
    if (key === "y" || e.shiftKey) doc.redo();
    else doc.undo();
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (key === "r") turnIt();
  else if (key === "delete" || key === "backspace") removeIt();
  else if (tool.type === "route" && (key === "escape" || key === "enter")) {
    // Enter would also press the button that has the focus.
    e.preventDefault();
    finishRoute();
  } else if (key === "escape") choose({ type: "select" });
  else if ((key === "[" || key === "]") && board.plan) {
    cutAt(board.plan.cut + (key === "]" ? 1 : -1));
    drawMapSettings();
  }
  else if ((key === "[" || key === "]") && brushInUse()) {
    const [used, [least, most]] = tool.type === "surface" ? [paint, PAINT_SIZE] : [brush, BRUSH_SIZE];
    used.radius = Math.min(most, Math.max(least, used.radius + (key === "]" ? 2 : -2)));
    drawSettings();
    draw();
  }
});

find<HTMLInputElement>("map-name").addEventListener("change", (e) => {
  const input = e.target as HTMLInputElement;
  const name = cleanMapName(input.value);
  input.value = name || doc.body.name;
  if (!name || name === doc.body.name) return;
  doc.begin();
  doc.body.name = name;
  doc.changed();
});

function openFile({ file, id, level }: Opened): void {
  selected = null;
  doc.open(file, id, level);
  board.opened();
  buildTools();
  // The tool in use may not be there any more.
  choose(level ? { type: "select" } : tool);
}

/** Anything the editor can have open. */
interface Opened {
  file: SavedFile;
  id: string | null;
  /** For edited levels. */
  level: Level | null;
}

/** Get the level that a file needs, if it needs one. */
const withLevel = async (file: SavedFile, id: string | null): Promise<Opened> => ({ file, id, level: isLevelEdit(file) ? await fetchLevel(file.level) : null });

/** Check the map right away and list what is wrong. Null if the check itself failed. */
async function checked(file: SavedFile): Promise<string[] | null> {
  clearTimeout(refreshTimer);
  try {
    const problems = await findProblems(file);
    showProblems(problems);
    return problems;
  } catch (error) {
    checkFailed(error);
    return null;
  }
}

let viewer: Viewer | null = null;

/** Build the map as the game draws it and open it on top, optionally close to one spot. */
async function show3d(at?: { x: number; y?: number; z: number }): Promise<void> {
  say("Building the 3D view…");
  const file = doc.toFile();
  const problems = await checked(file);
  if (!problems) return;
  // Too many overlapping walls could freeze the page, just as they would the server.
  if (problems.some((p) => p.startsWith("There are too many"))) return say("This map is too crowded to show in 3D", true);
  const dialog = find<HTMLDialogElement>("view");
  try {
    if (!viewer) {
      const { Viewer } = await import("./viewer");
      if (CONVERTED) await (await import("../originals")).loadOriginals();
      viewer = new Viewer(find("scene"));
    }
    const files = isLevelEdit(file) ? await (await import("../level-view")).loadLevel(file.level) : undefined;
    const map = files && isLevelEdit(file) ? levelMap(files.level, file) : buildMap(doc.toMap());
    dialog.showModal();
    viewer.show(map, files);
    const near = at ?? (files && map.spawns[0]);
    if (near) viewer.lookAt(near.x, terrainHeight(map, near.x, near.z, near.y), near.z);
    say("");
  } catch (error) {
    dialog.close();
    console.error("3D view failed", error);
    say("Couldn't open the 3D view", true);
  }
}
find("view").addEventListener("close", () => viewer?.clear());
find("view-3d").addEventListener("click", () => void show3d());

async function save(): Promise<string | null> {
  const file = doc.toFile();
  const problems = await checked(file);
  if (!problems) return null;
  if (problems.length > 0) {
    say("Not saved yet. See the list on the right", true);
    return null;
  }
  say("Saving…");
  const buttons = ["save", "play"].map((id) => find<HTMLButtonElement>(id));
  for (const b of buttons) b.disabled = true;
  try {
    const { id, listed } = await saveMap(file, doc.id);
    doc.id = id;
    localStorage.setItem(DRAFT, JSON.stringify({ file, id: doc.id }));
    say(listed ? `Saved “${file.name}” for everyone to play` : `Saved “${file.name}”. Only people with its link can play it`);
    return doc.id;
  } catch (error) {
    if (error instanceof ApiError) showProblems(error.problems);
    else console.error("Save failed", error);
    say(error instanceof ApiError ? error.message : "Couldn't reach the server. Your work is kept in this browser", true);
    return null;
  } finally {
    for (const b of buttons) b.disabled = false;
  }
}

find("save").addEventListener("click", () => void save());
find("play").addEventListener("click", async () => {
  const id = await save();
  if (id) location.href = `/?${new URLSearchParams({ map: id })}`;
});
find("undo").addEventListener("click", doc.undo);
find("redo").addEventListener("click", doc.redo);
find("new").addEventListener("click", () => showLibrary(true));
find("open").addEventListener("click", () => showLibrary(false));

/** Opening replaces the current map, so the list also offers a way back to it. */
let replaced: Opened | null = null;

async function load(id: string, mine: boolean): Promise<void> {
  if (isLevelId(id)) return loadOriginal(id);
  const file = await fetchMap(id);
  swap(await withLevel(mine ? file : { ...file, name: cleanMapName(`${file.name.slice(0, LIMITS.name - 5)} copy`) }, mine ? id : null));
  say(mine ? `Opened “${file.name}”` : `Opened a copy of “${file.name}”`);
}

/** Start an edited version of a level from what it comes with. */
async function loadOriginal(id: string): Promise<void> {
  const level = await fetchLevel(id);
  swap({ file: contentsOf(level), id: null, level });
  say(`Opened a copy of “${level.info.name}”`);
}

function swap(next: Opened): void {
  keeps = true;
  replaced = { file: doc.toFile(), id: doc.id, level: doc.level };
  openFile(next);
}

function showLibrary(fresh: boolean): void {
  if (fresh) {
    swap({ file: blankMap(), id: null, level: null });
    say("Started a new map. Open lists the one you were working on");
    return;
  }
  const dialog = find<HTMLDialogElement>("library");
  const list = dialog.querySelector("ul")!;
  const note = find("library-note");
  const fail = (error: unknown) => (note.textContent = error instanceof Error ? error.message : "Something went wrong");
  const entry = (name: string, detail: string, run: () => void | Promise<void>) => {
    const li = document.createElement("li");
    const b = button(name, () => {
      note.textContent = `Opening “${name}”…`;
      Promise.resolve(run()).then(() => dialog.close(), fail);
    });
    const small = document.createElement("small");
    small.textContent = detail;
    b.append(small);
    li.append(b);
    return li;
  };
  list.replaceChildren(
    ...BUILT_IN_IDS.map((id) => entry(BUILT_IN[id]().name, "Built in. Opens as a copy", () => load(id, false))),
  );
  if (replaced) {
    const before = replaced;
    list.prepend(entry(before.file.name, "The map you had open before this one", () => swap(before)));
  }
  note.textContent = "Loading saved maps…";
  Promise.all([listMaps(), listLevels()]).then(([maps, levels]) => {
    note.textContent = "";
    const names = new Map(levels.map((l) => [l.id, l.name]));
    for (const m of maps.sort((a, b) => Number(b.mine) - Number(a.mine))) {
      const { mine } = m;
      const about = `${m.level ? (names.get(m.level) ?? "Level that isn't here") : BIOME_LABELS[m.biome]}, ${m.size} m, ${m.enemies} ${m.enemies === 1 ? "enemy" : "enemies"}`;
      const li = entry(m.name, mine ? `Yours. ${about}` : `${about}. Opens as a copy`, () => load(m.id, mine));
      if (mine) li.append(deleteButton(m.id, li, fail));
      list.append(li);
    }
    list.append(...levels.map((l) => entry(l.name, `${l.game ?? "Ghost Recon"}. Opens as a copy, with the level itself fixed`, () => load(l.id, false))));
  }, fail);
  dialog.showModal();
}

/** Asks for a second click, because a deleted map can't be brought back. */
function deleteButton(id: string, li: HTMLElement, fail: (error: unknown) => void): HTMLButtonElement {
  let armed = false;
  const b = button("Delete", () => {
    if (!armed) {
      armed = true;
      b.textContent = "Delete for good?";
      return;
    }
    b.disabled = true;
    deleteMap(id).then(() => {
      if (doc.id === id) doc.id = null;
      li.remove();
    }, fail);
  });
  return b;
}

// -- Start ---------------------------------------------------------------------------

function readDraft(): Omit<Opened, "level"> | null {
  try {
    const { file, id } = JSON.parse(localStorage.getItem(DRAFT) ?? "null") as { file: unknown; id: unknown };
    const result = parseSaved(file);
    return "file" in result ? { file: result.file, id: typeof id === "string" ? id : null } : null;
  } catch {
    // No draft, or one from an older version of the editor.
    return null;
  }
}

buildTools();
choose(tool);

async function start(): Promise<void> {
  const draft = readDraft();
  try {
    if (draft) openFile(await withLevel(draft.file, draft.id));
    keeps = true;
  } catch (error) {
    // Its level may be back later, so the draft stays as it is until another map is opened.
    say(error instanceof Error ? error.message : "The last map couldn't be opened", true);
  }
  const query = new URLSearchParams(location.search);
  if (query.has("ground")) return openGround();
  const linked = query.get("map");
  if (!linked) return;
  const mine = !isBuiltIn(linked) && !isLevelId(linked) && (await listMaps()).some((m) => m.id === linked && m.mine);
  await load(linked, mine);
}

/** The ground of a level, handed over by the 3D level editor. */
function openGround(): void {
  const result = parseMapFile(JSON.parse(localStorage.getItem(GROUND_KEY) ?? "null"));
  localStorage.removeItem(GROUND_KEY);
  history.replaceState(null, "", location.pathname);
  if ("error" in result) return;
  swap({ file: result.file, id: null, level: null });
  say("Opened the ground of a level as a new map. Open lists the one you were working on");
}

start().catch((error: unknown) => say(error instanceof Error ? error.message : "That map couldn't be opened", true));
