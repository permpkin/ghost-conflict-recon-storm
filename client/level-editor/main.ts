import * as THREE from "three";
import { Hard, isLevelId, isMadeId, type LevelInfo, parseLevel, Part } from "../../shared/level";
import { BY_SLOPE, type Face, type LevelSource, newMadeId, normalOf, packMade, parseMade } from "../../shared/level-source";
import { SURFACES } from "../../shared/surface";
import { find, make, makeButton } from "../dom";
import { Looks } from "../level-made";
import { type LevelModel, litBy, loadLevelModel } from "../level-view";
import { CONVERTED, fetchLevelFile, listConverted } from "../local-files";
import { deleteMade, fetchMade, listMade, saveMade } from "../made-levels";
import { loadOriginals } from "../originals";
import type { BuildAnswer, BuildJob } from "./build";
import { type Drawn, importLevel } from "./import";
import { EditMesh } from "./mesh";
import { addPiece, emptySource, type Measures, MEASURES, OWN_LOOKS, ownLook, type PieceKind, type PieceName, PIECES } from "./pieces";
import * as shape from "./shape";
import { type Side, sideKey, sidesOf } from "./shape";
import { GROUND_KEY, toHeightmap } from "./to-heightmap";
import { type Handle, LevelView } from "./view";

type Kind = "point" | "side" | "face";
type Tool = { type: "select" } | { type: "cut" } | { type: "draw" } | { type: "piece"; kind: PieceName } | { type: "start"; team: 0 | 1 };
/** Everything besides the polygons. Replaced as a whole, so that undo brings it back. */
interface Extra {
  info: LevelInfo;
  scatter: boolean;
}
/** Where a cut starts or ends: at a point, or somewhere along a side. */
type End = { point: number } | { side: Side; t: number };

const MAX_NAME = 40;
/** Pixels the mouse may move during a click. */
const CLICK = 4;
/** How far something new reaches at first, in metres. */
const REACH = 1;

// -- State -----------------------------------------------------------------------

const view = new LevelView(find<HTMLCanvasElement>("artboard"));
const canvas = find<HTMLCanvasElement>("artboard");
let tool: Tool = { type: "select" };
let kind: Kind = "face";
let handle: Handle = "translate";
const chosen = { point: new Set<number>(), side: new Map<string, Side>(), face: new Set<number>() };
const settings = { snap: 0.25, soft: 0, look: "own:concrete" };
const measures: Record<PieceName, Measures> = Object.fromEntries(
  Object.entries(PIECES as Record<string, PieceKind>).map(([k, p]) => [k, { width: 1, depth: 1, height: 1, count: 1, ...p.usual }]),
) as Record<PieceName, Measures>;

let mesh: EditMesh<Extra>;
let looks: Looks;
/** Names of looks, which faces refer to by number. Only ever grows. */
let names: string[] = [];
let base: string | null = null;
/** Id under which the level is saved, or null for a new one. */
let id: string | null = null;
/** The level as it was opened, which tells how far floors have moved since. */
let before: ArrayBuffer | null = null;
let unsaved = false;
let cutFrom: End | null = null;
let drawing: number[] = [];

const say = (text: string, bad = false) => {
  find("status").textContent = text;
  find("status").classList.toggle("bad", bad);
};
const problemOf = (error: unknown) => (error instanceof Error ? error.message : "Something went wrong");
const round = (v: number, by = 1000) => Math.round(v * by) / by;
const snapped = (v: number) => (settings.snap > 0 ? round(Math.round(v / settings.snap) * settings.snap) : round(v));
const lookNumber = (name: string) => (names.includes(name) ? names.indexOf(name) : names.push(name) - 1);
const setInfo = (more: Partial<LevelInfo>, scatter = mesh.extra.scatter) => (mesh.extra = { info: { ...mesh.extra.info, ...more }, scatter });

function openSource(source: LevelSource, info: LevelInfo, model: LevelModel | null, more: { id: string | null; before: ArrayBuffer | null }): void {
  names = [...source.looks];
  base = source.base;
  ({ id, before } = more);
  looks = new Looks(names, model, info.hour);
  mesh = new EditMesh<Extra>(source, { info, scatter: source.scatter }, onChange);
  for (const list of Object.values(chosen)) list.clear();
  unsaved = false;
  view.open(mesh, looks, info, model?.trees ?? []);
  view.showPeople(info);
  const [{ x, y = 0, z, yaw }] = info.spawns;
  const from = new THREE.Vector3(x + Math.sin(yaw) * 16, y + 11, z + Math.cos(yaw) * 16);
  view.look(from, new THREE.Vector3(x, y, z));
  find("problems").hidden = true;
  choose({ type: "select" });
  drawAll();
}

function onChange(faces: Set<number>): void {
  unsaved = true;
  view.refresh(faces);
  for (const i of chosen.face) if (!mesh.faces[i]) chosen.face.delete(i);
  for (const p of chosen.point) if (mesh.facesAt(p).size === 0) chosen.point.delete(p);
  for (const [key, side] of chosen.side) if (mesh.along(...side).length === 0) chosen.side.delete(key);
  if (mesh.isChanging) return;
  view.setAir(mesh.extra.info);
  view.showPeople(mesh.extra.info);
  drawAll();
}

/** Change the polygons as one step, and say so if it can't be done. */
function change<T>(run: () => T): T | null {
  if (mesh.isChanging) return null;
  try {
    const result = mesh.change(run);
    say("");
    return result;
  } catch (error) {
    say(problemOf(error), true);
    return null;
  }
}

// -- What is chosen ----------------------------------------------------------------

const chosenPoints = (): Set<number> =>
  kind === "point" ? chosen.point : kind === "side" ? new Set([...chosen.side.values()].flat()) : shape.pointsOf(mesh, chosen.face);
const chosenCount = () => chosen[kind].size;

function clearChosen(): void {
  chosen[kind].clear();
}

function setKind(next: Kind): void {
  const points = chosenPoints();
  const inside = (corners: readonly number[]) => corners.every((c) => points.has(c));
  const faces = next === kind ? [] : [...new Set([...points].flatMap((p) => [...mesh.facesAt(p)]))];
  if (next !== kind) {
    const had = { faces: new Set(chosen.face), was: kind };
    for (const list of Object.values(chosen)) list.clear();
    if (next === "point") for (const p of points) chosen.point.add(p);
    if (next === "face") for (const f of faces) if (inside(mesh.face(f).corners)) chosen.face.add(f);
    if (next === "side") {
      for (const f of had.was === "face" ? had.faces : faces) for (const s of sidesOf(mesh.face(f))) if (inside(s)) chosen.side.set(sideKey(...s), s);
    }
  }
  kind = next;
  choose({ type: "select" });
}

/** What the mouse is on, of the kind that is being chosen. */
function under(x: number, y: number): number | Side | null {
  if (kind === "point") return view.pointNear(x, y);
  if (kind === "side") return view.sideNear(x, y)?.side ?? null;
  return view.hit(x, y)?.face ?? null;
}

function pick(x: number, y: number, more: boolean): void {
  const found = under(x, y);
  if (!more) clearChosen();
  if (found !== null) {
    if (Array.isArray(found)) {
      const side = found as unknown as Side;
      if (!chosen.side.delete(sideKey(...side))) chosen.side.set(sideKey(...side), side);
    } else {
      const set = kind === "point" ? chosen.point : chosen.face;
      if (!set.delete(found as number)) set.add(found as number);
    }
  }
  drawAll();
}

/** Choose everything of the current kind inside a rectangle in the window. */
function pickInside(x0: number, y0: number, x1: number, y1: number, more: boolean): void {
  const inside = new Map<number, boolean>();
  const isIn = (p: number) => {
    let known = inside.get(p);
    if (known === undefined) {
      const at = mesh.at(p)[1] <= view.shown.cut ? view.project(mesh.at(p)) : null;
      inside.set(p, (known = at !== null && at.x >= x0 && at.x <= x1 && at.y >= y0 && at.y <= y1));
    }
    return known;
  };
  if (!more) clearChosen();
  for (const i of mesh.live()) {
    const face = mesh.face(i);
    if (face.look < 0 && !view.shown.hidden) continue;
    if (kind === "face" && face.corners.every(isIn)) chosen.face.add(i);
    if (kind === "point") for (const c of face.corners) if (isIn(c)) chosen.point.add(c);
    if (kind === "side") for (const s of sidesOf(face)) if (isIn(s[0]) && isIn(s[1])) chosen.side.set(sideKey(...s), s);
  }
  drawAll();
}

const placeOf = (end: End): [number, number, number] => {
  if ("point" in end) return mesh.at(end.point);
  const [a, b] = end.side.map((p) => mesh.at(p));
  return [0, 1, 2].map((k) => a[k] + (b[k] - a[k]) * end.t) as [number, number, number];
};

/** The place to cut that the mouse means. Points and middles pull it in. */
function cutEnd(x: number, y: number): End | null {
  const hit = view.hit(x, y);
  const near = hit && view.sideNear(x, y, hit.face);
  if (!near) return null;
  for (const p of near.side) {
    const at = view.project(mesh.at(p));
    if (at && Math.hypot(at.x - x, at.y - y) < 12) return { point: p };
  }
  return { side: near.side, t: Math.abs(near.t - 0.5) < 0.05 ? 0.5 : near.t };
}

/** The place in the level that a click means: a point that is there, a surface, or the ground. */
function placeAt(x: number, y: number, snapHeight = true): { at: [number, number, number]; point: number | null } | null {
  const point = view.pointNear(x, y);
  if (point !== null && tool.type === "draw") return { at: mesh.at(point), point };
  const hit = view.hit(x, y);
  const height = drawing.length > 0 ? mesh.at(drawing[0])[1] : 0;
  const at = hit?.at ?? view.onPlane(x, y, height);
  return at && { at: [snapped(at.x), hit && !snapHeight ? round(at.y) : snapped(at.y), snapped(at.z)], point: null };
}

/** Mark what is chosen, and what is under the mouse. */
function drawMarks(mouse?: { x: number; y: number }): void {
  const lines: number[][] = [];
  const points: number[][] = [];
  if (mouse && tool.type === "select" && !view.gizmo.axis) {
    const found = under(mouse.x, mouse.y);
    if (typeof found === "number") {
      if (kind === "point") points.push(mesh.at(found));
      else lines.push(...sidesOf(mesh.face(found)).map(([a, b]) => [...mesh.at(a), ...mesh.at(b)]));
    } else if (found) lines.push(found.flatMap((p) => mesh.at(p)));
  } else if (tool.type === "cut") {
    const end = mouse ? cutEnd(mouse.x, mouse.y) : null;
    for (const e of [cutFrom, end]) if (e) points.push(placeOf(e));
    if (cutFrom && end) lines.push([...placeOf(cutFrom), ...placeOf(end)]);
  } else if (tool.type === "draw") {
    const places = drawing.map((p) => mesh.at(p));
    const next = mouse ? placeAt(mouse.x, mouse.y) : null;
    if (next) places.push(next.at);
    points.push(...places);
    places.forEach((p, i) => i > 0 && lines.push([...places[i - 1], ...p]));
  } else if (mouse && tool.type !== "select") {
    const next = placeAt(mouse.x, mouse.y, false);
    if (next) points.push(next.at);
  }
  view.mark(
    { points: kind === "point" ? chosen.point : [], sides: kind === "side" ? chosen.side.values() : [], faces: kind === "face" ? chosen.face : [] },
    { lines, points },
  );
}

// -- Moving things -------------------------------------------------------------------

/** What is being dragged: where its points were, and how much each one follows. */
let dragged: { places: Map<number, { at: THREE.Vector3; share: number }>; from: THREE.Matrix4 } | null = null;

/** The points that move, and with soft reach those around them. */
function movers(): Map<number, { at: THREE.Vector3; share: number }> {
  const points = chosenPoints();
  const out = new Map([...points].map((p) => [p, { at: new THREE.Vector3(...mesh.at(p)), share: 1 }]));
  const { soft } = settings;
  if (soft <= 0) return out;
  // Sorted into squares as wide as the reach, so that each point only looks at those close by.
  const key = (x: number, z: number) => `${Math.floor(x / soft)},${Math.floor(z / soft)}`;
  const near = Map.groupBy([...out.values()].map((o) => o.at), (p) => key(p.x, p.z));
  for (let p = 0; p * 3 < mesh.points.length; p++) {
    if (points.has(p) || mesh.facesAt(p).size === 0) continue;
    const at = new THREE.Vector3(...mesh.at(p));
    let d = Infinity;
    for (const dx of [-soft, 0, soft]) for (const dz of [-soft, 0, soft]) for (const o of near.get(key(at.x + dx, at.z + dz)) ?? []) d = Math.min(d, o.distanceTo(at));
    if (d < soft) out.set(p, { at, share: (Math.cos((d / soft) * Math.PI) + 1) / 2 });
  }
  return out;
}

function moveBy(places: NonNullable<typeof dragged>["places"], how: THREE.Matrix4): void {
  for (const [p, { at, share }] of places) {
    const to = at.clone().applyMatrix4(how).lerp(at, 1 - share);
    mesh.movePoint(p, round(to.x, 1e5), round(to.y, 1e5), round(to.z, 1e5));
  }
}

view.gizmo.addEventListener("dragging-changed", ({ value }) => {
  if (value) {
    if (mesh.isChanging) return;
    mesh.begin();
    view.pivot.updateMatrix();
    dragged = { places: movers(), from: view.pivot.matrix.clone().invert() };
  } else {
    dragged = null;
    mesh.end();
    placeHandles();
  }
});
view.gizmo.addEventListener("objectChange", () => {
  if (!dragged) return;
  view.pivot.updateMatrix();
  moveBy(dragged.places, new THREE.Matrix4().multiplyMatrices(view.pivot.matrix, dragged.from));
  mesh.preview();
  drawMarks();
});

/** Put the handles in the middle of what is chosen. */
function placeHandles(): void {
  if (mesh.isChanging) return;
  const points = chosenPoints();
  if (tool.type !== "select" || points.size === 0) {
    view.gizmo.detach();
    return;
  }
  view.pivot.position.set(...shape.centre([...points].map((p) => mesh.at(p))));
  view.pivot.rotation.set(0, 0, 0);
  view.pivot.scale.setScalar(1);
  view.gizmo.setMode(handle);
  view.gizmo.setTranslationSnap(settings.snap || null);
  view.gizmo.setRotationSnap(settings.snap ? Math.PI / 24 : null);
  view.gizmo.attach(view.pivot);
}

// -- Actions -------------------------------------------------------------------------

const chooseFaces = (faces: Iterable<number>) => {
  if (kind !== "face") for (const list of Object.values(chosen)) list.clear();
  kind = "face";
  chosen.face.clear();
  for (const f of faces) chosen.face.add(f);
  choose({ type: "select" });
};

function needs(ok: boolean, what: string): asserts ok {
  if (!ok) throw new Error(what);
}

function removeChosen(): void {
  if (chosenCount() === 0) return;
  change(() => {
    const faces = kind === "face" ? [...chosen.face] : kind === "point" ? [...chosen.point].flatMap((p) => [...mesh.facesAt(p)]) : [...chosen.side.values()].flatMap((s) => mesh.along(...s));
    for (const f of new Set(faces)) mesh.setFace(f, null);
  });
}

function pullOut(): void {
  if (kind === "point") return;
  if (kind === "face") {
    if (chosen.face.size > 0) change(() => shape.extrude(mesh, chosen.face, REACH));
    return;
  }
  if (chosen.side.size === 0) return;
  const { tile, surface } = lookDefaults(settings.look);
  const sides = change(() => shape.extend(mesh, chosen.side.values(), [0, REACH, 0], { look: lookNumber(settings.look), part: BY_SLOPE, surface, tile }));
  if (!sides) return;
  chosen.side.clear();
  for (const s of sides) chosen.side.set(sideKey(...s), s);
  drawAll();
}

function fill(corners: number[]): void {
  const { tile, surface } = lookDefaults(settings.look);
  const made = change(() => {
    needs(shape.hasArea(mesh.points, corners), "These points lie on one line");
    return mesh.addFace({ corners, look: lookNumber(settings.look), part: BY_SLOPE, surface, tile, uv: null, over: null, glow: null });
  });
  if (made !== null) chooseFaces([made]);
}

const ACTIONS: Record<Kind, { label: string; key?: string; run: () => void }[]> = {
  point: [
    { label: "Cut between them", key: "K", run: () => change(() => needs(shape.connect(mesh, chosen.point) > 0, "Choose two points of the same polygon that aren't neighbours")) },
    { label: "Merge into one", key: "M", run: () => change(() => {
      needs(chosen.point.size > 1, "Choose two or more points");
      const left = shape.weld(mesh, chosen.point);
      chosen.point.clear();
      chosen.point.add(left);
    }) },
    { label: "Make a polygon", run: () => {
      if (chosen.point.size < 3) return say("Choose three or more points", true);
      fill(shape.ringOf(mesh, chosen.point, view.camera.position));
    } },
    { label: "Delete", key: "X", run: removeChosen },
  ],
  side: [
    { label: "Split in the middle", key: "K", run: () => {
      const made = change(() => [...chosen.side.values()].map((s) => shape.splitSide(mesh, ...s)));
      if (!made?.length) return;
      chosen.side.clear();
      kind = "point";
      for (const p of made) chosen.point.add(p);
      drawAll();
    } },
    { label: "Pull up a new polygon", key: "E", run: pullOut },
    { label: "Delete", key: "X", run: removeChosen },
  ],
  face: [
    { label: "Pull out", key: "E", run: pullOut },
    { label: "Split into pieces", key: "K", run: () => {
      const made = change(() => shape.subdivide(mesh, chosen.face));
      if (made) chooseFaces(made);
    } },
    { label: "Join into one", key: "J", run: () => change(() => needs(shape.join(mesh, chosen.face), "Choose polygons that lie side by side, without a hole between them")) },
    { label: "Copy", key: "Ctrl+D", run: () => {
      const made = change(() => shape.duplicate(mesh, chosen.face));
      if (made) chooseFaces(made);
    } },
    { label: "Turn around", run: () => change(() => shape.flip(mesh, chosen.face)) },
    { label: "Add the rest of the surface", key: "L", run: () => chooseFaces(shape.flatNeighbours(mesh, chosen.face)) },
    { label: "Add all connected", run: () => chooseFaces(shape.connected(mesh, chosen.face)) },
    { label: "Delete", key: "X", run: removeChosen },
  ],
};

/** What a new face with a look starts out with. */
const lookDefaults = (name: string) => (name.startsWith("own:") ? ownLook(name) : { tile: 2, surface: 0 });

function paint(name: string): void {
  settings.look = name;
  if (kind === "face" && chosen.face.size > 0) {
    const look = lookNumber(name);
    change(() => {
      for (const i of chosen.face) {
        const face = mesh.face(i);
        if (face.look === look) continue;
        if (name.startsWith("own:")) {
          const { tile, surface } = ownLook(name);
          mesh.setFace(i, { ...face, look, tile, surface, uv: null, over: null, glow: null });
          // Its place on the picture suits any other picture as well, but not the light painted for the old one.
        } else mesh.setFace(i, { ...face, look, over: null });
      }
    });
  }
  drawSettings();
}

/** Change the chosen faces, each in the same way. */
const alter = (more: Partial<Face>) => change(() => {
  for (const i of chosen.face) mesh.setFace(i, { ...mesh.face(i), ...more });
});

// -- Panels --------------------------------------------------------------------------

function field(label: string, input: HTMLElement): HTMLElement {
  const row = make("label", "field", label, input);
  return row;
}

function numberField(label: string, value: number, [least, most]: readonly [number, number], step: number, set: (v: number) => void): HTMLElement {
  const input = make("input", "");
  Object.assign(input, { type: "number", min: String(least), max: String(most), step: String(step), value: String(round(value)) });
  input.addEventListener("change", () => {
    const v = input.valueAsNumber;
    if (Number.isFinite(v)) set(Math.min(most, Math.max(least, v)));
    else input.value = String(round(value));
  });
  return field(label, input);
}

function choiceField(label: string, options: [value: string, label: string][], value: string | null, set: (v: string) => void): HTMLElement {
  const select = make("select", "");
  if (value === null) select.append(new Option("Different ones", "", true, true));
  select.append(...options.map(([v, text]) => new Option(text, v, false, v === value)));
  select.addEventListener("change", () => select.value !== "" && set(select.value));
  return field(label, select);
}

function checkField(label: string, value: boolean, set: (v: boolean) => void): HTMLElement {
  const input = make("input", "");
  Object.assign(input, { type: "checkbox", checked: value });
  input.addEventListener("change", () => set(input.checked));
  const row = make("label", "field", label, make("span", "", input));
  return row;
}

const PURPOSES: [string, string][] = [
  [String(BY_SLOPE), "By slope: floor or wall"],
  [String(Part.Floor | Part.Shot), "Floor to stand on"],
  [String(Part.Wall | Part.Shot), "Wall"],
  [String(Part.Wall), "Stops people, not bullets"],
  [String(Part.Shot), "Stops bullets, not people"],
  ["0", "Nothing, only to look at"],
];
const SURFACE_CHOICES: [string, string][] = [
  ["0", "Nothing special"],
  ...SURFACES.map((s, i): [string, string] => [String(i + 1), s[0].toUpperCase() + s.slice(1)]),
  [String(Hard.Metal), "Metal"], [String(Hard.Wood), "Wood"],
];

/** One value that all chosen faces have, or null. */
function common<T>(of: (f: Face) => T): T | null {
  const values = new Set([...chosen.face].map((i) => of(mesh.face(i))));
  return values.size === 1 ? [...values][0] : null;
}

function drawSettings(): void {
  const title = find("settings-title");
  const box = find("settings");
  const count = chosenCount();
  if (tool.type === "piece") {
    const piece: PieceKind = PIECES[tool.kind];
    const mine = measures[tool.kind];
    title.textContent = piece.label;
    const label = { width: "Width, m", depth: "Depth, m", height: "Height, m", count: piece.counts ?? "" };
    box.replaceChildren(...(Object.keys(piece.usual) as (keyof Measures)[]).map((m) => numberField(label[m], mine[m], MEASURES[m], m === "count" ? 1 : 0.1, (v) => (mine[m] = v))));
    return;
  }
  if (tool.type !== "select" && tool.type !== "draw") {
    title.textContent = tool.type === "cut" ? "Cut" : `Team ${tool.team + 1} start`;
    box.replaceChildren(make("p", "", hintFor()));
    return;
  }
  const words = { point: ["point", "points"], side: ["side", "sides"], face: ["polygon", "polygons"] }[kind];
  title.textContent = tool.type === "draw" ? "New polygon" : count === 0 ? "Nothing chosen" : `${count} ${words[count === 1 ? 0 : 1]}`;
  const parts: HTMLElement[] = [];
  if (tool.type === "select" && count > 0) {
    const points = chosenPoints();
    const middle = shape.centre([...points].map((p) => mesh.at(p)));
    const places = make("div", "places", ...["X", "Y", "Z"].map((axis, k) => {
      const input = make("input", "");
      Object.assign(input, { type: "number", step: "0.1", value: String(round(middle[k])) });
      input.addEventListener("change", () => {
        const by = input.valueAsNumber - middle[k];
        if (!Number.isFinite(by)) return;
        const move = new THREE.Matrix4().makeTranslation(k === 0 ? by : 0, k === 1 ? by : 0, k === 2 ? by : 0);
        change(() => moveBy(movers(), move));
      });
      return make("label", "", axis, input);
    }));
    parts.push(places, make("div", "actions", ...ACTIONS[kind].map(({ label, key, run }) => {
      const b = makeButton(label, run);
      if (key) b.append(make("kbd", "", key));
      return b;
    })));
  }
  if (kind === "face" && count > 0 && tool.type === "select") {
    const part = common((f) => f.part);
    const known = PURPOSES.some(([v]) => v === String(part));
    const uv = common((f) => f.uv !== null);
    parts.push(
      choiceField("Works as", part === null || known ? PURPOSES : [...PURPOSES, [String(part), "Floor and wall"]], part === null ? null : String(part), (v) => alter({ part: Number(v) })),
      choiceField("Made of", SURFACE_CHOICES, common((f) => String(f.surface)), (v) => alter({ surface: Number(v) })),
      choiceField("Picture laid", [...(uv === false ? [] : [["own", "As it was"] as [string, string]]), ["size", "By size"]], uv === null ? null : uv ? "own" : "size", (v) => v === "size" && alter({ uv: null })),
      numberField("Picture size, m", common((f) => f.tile) ?? 2, [0.1, 100], 0.1, (tile) => alter({ tile, uv: null })),
    );
  }
  if (kind === "face" || tool.type === "draw") parts.push(make("h3", "", chosen.face.size > 0 ? "Material" : "Material for new polygons"), pictures());
  box.replaceChildren(...parts);
}

const thumbnails = new Map<Looks, HTMLElement>();
/** Every look to pick from. Made once for each level that is opened. */
function pictures(): HTMLElement {
  let box = thumbnails.get(looks);
  if (!box) {
    thumbnails.clear();
    // Many materials share a picture and differ only in the light laid over it. Those that glow come last.
    const byPicture = new Map<string, string>();
    for (const name of looks.fromLevel.sort((a, b) => Number(a.includes("|self|")) - Number(b.includes("|self|")))) {
      const picture = name.split("|")[0];
      if (!byPicture.has(picture)) byPicture.set(picture, name);
    }
    const all = [...Object.entries(OWN_LOOKS).map(([k, { label }]) => [`own:${k}`, label]), ...[...byPicture].map(([picture, name]) => [name, picture.replace(/\.\w+$/, "")])];
    box = make("div", "pictures", ...all.map(([name, label]) => {
      const small = make("canvas", "");
      small.width = small.height = 64;
      const image = looks.pictureOf(name)?.image as CanvasImageSource | undefined;
      if (image) small.getContext("2d")!.drawImage(image, 0, 0, 64, 64);
      const b = makeButton("", () => paint(name));
      Object.assign(b, { title: label, ariaLabel: label });
      b.dataset.look = name;
      b.append(small);
      return b;
    }));
    thumbnails.set(looks, box);
  }
  const picture = (name: string) => (name.startsWith("own:") ? name : name.split("|")[0]);
  const look = chosen.face.size > 0 && tool.type === "select" ? common((f) => f.look) : null;
  const shown = look === null ? (chosen.face.size > 0 && tool.type === "select" ? "" : settings.look) : (names[look] ?? "");
  for (const b of box.querySelectorAll<HTMLElement>("button")) b.setAttribute("aria-pressed", String(picture(b.dataset.look!) === picture(shown)));
  return box;
}

function drawViewSettings(): void {
  const { shown } = view;
  let [low, high] = [Infinity, -Infinity];
  for (let i = 1; i < mesh.points.length; i += 3) [low, high] = [Math.min(low, mesh.points[i]), Math.max(high, mesh.points[i])];
  const cut = make("input", "");
  const [from, to] = [Math.floor(low), Math.ceil(high) + 1];
  Object.assign(cut, { type: "range", min: String(from), max: String(to), step: "0.25", value: String(Math.min(shown.cut, to)) });
  const value = make("output", "", shown.cut === Infinity ? "Off" : `${shown.cut} m`);
  cut.addEventListener("input", () => {
    shown.cut = cut.valueAsNumber >= to ? Infinity : cut.valueAsNumber;
    value.textContent = shown.cut === Infinity ? "Off" : `${shown.cut} m`;
    view.draw();
  });
  const row = field("Hide above", cut);
  row.append(value);
  find("view-settings").replaceChildren(
    row,
    checkField("Edges", shown.edges, (v) => {
      shown.edges = v;
      view.refreshAll();
    }),
    checkField("Unseen walls", shown.hidden, (v) => {
      shown.hidden = v;
      view.refreshAll();
    }),
    choiceField("Snap to", [["0", "Nothing"], ["0.05", "5 cm"], ["0.1", "10 cm"], ["0.25", "25 cm"], ["0.5", "50 cm"], ["1", "1 m"]], String(settings.snap), (v) => {
      settings.snap = Number(v);
      placeHandles();
    }),
    numberField("Soft reach, m", settings.soft, [0, 60], 1, (v) => (settings.soft = v)),
    make("p", "note", "Soft reach pulls points nearby along, for hills and dips."),
  );
}

function drawLevelSettings(): void {
  const { info, scatter } = mesh.extra;
  find<HTMLInputElement>("level-name").value = info.name;
  const color = make("input", "");
  Object.assign(color, { type: "color", value: `#${info.fog.color.toString(16).padStart(6, "0")}` });
  color.addEventListener("change", () => change(() => setInfo({ fog: { ...info.fog, color: Number.parseInt(color.value.slice(1), 16) } })));
  find("level-settings").replaceChildren(
    numberField("Time of day", info.hour, [0, 24], 0.5, (hour) => change(() => setInfo({ hour }))),
    field("Fog", color),
    numberField("Fog reach, m", info.fog.far, [30, 600], 10, (far) => change(() => setInfo({ fog: { ...info.fog, near: round(far * 0.13), far }, sight: Math.min(1, far / 110) }))),
    checkField("Auto enemies", scatter, (v) => change(() => setInfo({}, v))),
    make("p", "note", scatter ? "Saving places up to 20 enemies by itself." : `Keeps the ${info.guards.length} enemies where they are.`),
  );
}

/** Draw the panels, marks and handles anew. */
function drawAll(): void {
  find<HTMLButtonElement>("undo").disabled = !mesh.canUndo;
  find<HTMLButtonElement>("redo").disabled = !mesh.canRedo;
  for (const b of find("tools").querySelectorAll<HTMLElement>("button[data-is]")) b.setAttribute("aria-pressed", String(isOn(b.dataset.is!)));
  find("hint").textContent = hintFor();
  drawSettings();
  drawViewSettings();
  drawLevelSettings();
  view.showDots(kind === "point" && tool.type === "select" ? dotsShown() : null);
  placeHandles();
  drawMarks();
}

function* dotsShown(): Generator<number> {
  for (let p = 0; p * 3 < mesh.points.length; p++) {
    if ([...mesh.facesAt(p)].some((f) => view.shown.hidden || mesh.face(f).look >= 0)) yield p;
  }
}

function hintFor(): string {
  const camera = "Right-drag to look, with WASD to fly. Scroll to move in and out";
  switch (tool.type) {
    case "select":
      return `Click to choose, Shift-click for more, drag for a box. ${camera}`;
    case "cut":
      return cutFrom ? "Click another side of the same polygon to cut across. Esc stops" : "Click a side or corner of a polygon where the cut starts";
    case "draw":
      return "Click the corners one by one. Click the first again or press Enter to finish, Esc to stop";
    case "piece":
      return "Set its measures on the right, then click where it goes";
    case "start":
      return "Click where the squad starts. It looks the way you do";
  }
}

function choose(next: Tool): void {
  tool = next;
  cutFrom = null;
  drawing = [];
  drawAll();
}

const isOn = (name: string) =>
  name === (tool.type === "piece" ? `piece:${tool.kind}` : tool.type === "start" ? `start:${tool.team}` : tool.type) ||
  (tool.type === "select" && name === `kind:${kind}`) || (tool.type === "select" && name === `handle:${handle}`);

function buildTools(): void {
  const group = (label: string, buttons: [is: string, label: string, run: () => void, key?: string][]) => [
    make("h2", "", label),
    make("div", "", ...buttons.map(([is, text, run, key]) => {
      const b = makeButton(text, run);
      b.dataset.is = is;
      if (key) b.append(make("kbd", "", key));
      return b;
    })),
  ];
  const handles = (h: Handle) => () => {
    handle = h;
    choose({ type: "select" });
  };
  find("tools").replaceChildren(
    ...group("Choose", [["kind:point", "Points", () => setKind("point"), "1"], ["kind:side", "Sides", () => setKind("side"), "2"], ["kind:face", "Polygons", () => setKind("face"), "3"]]),
    ...group("Change", [["handle:translate", "Move", handles("translate"), "G"], ["handle:rotate", "Turn", handles("rotate"), "R"], ["handle:scale", "Scale", handles("scale"), "S"], ["cut", "Cut", () => choose({ type: "cut" }), "C"]]),
    ...group("Add", [
      ["draw", "Polygon", () => choose({ type: "draw" }), "P"],
      ...(Object.entries(PIECES) as [PieceName, PieceKind][]).map(([k, p]): [string, string, () => void] => [`piece:${k}`, p.label, () => choose({ type: "piece", kind: k })]),
    ]),
    ...group("Starts", [["start:0", "Team 1", () => choose({ type: "start", team: 0 })], ["start:1", "Team 2", () => choose({ type: "start", team: 1 })]]),
  );
}

// -- Mouse and keys --------------------------------------------------------------------

function click(x: number, y: number, more: boolean): void {
  if (tool.type === "select") return pick(x, y, more);
  if (tool.type === "cut") {
    const end = cutEnd(x, y);
    if (!end) return;
    const from = cutFrom;
    if (!from) cutFrom = end;
    else {
      const made = change(() => {
        const both = [from, end].map((e) => ("side" in e ? sideKey(...e.side) : null));
        needs(both[0] === null || both[0] !== both[1], "The cut has to end on another side");
        const [a, b] = [from, end].map((e) => ("point" in e ? e.point : shape.splitSide(mesh, ...e.side, e.t)));
        needs([...mesh.facesAt(a)].some((f) => mesh.facesAt(b).has(f) && shape.splitFace(mesh, f, a, b) !== null), "Both ends have to lie on the same polygon");
        return b;
      });
      // Go on from there, unless it couldn't be done.
      cutFrom = made === null ? null : { point: made };
    }
    find("hint").textContent = hintFor();
    return drawMarks({ x, y });
  }
  const place = placeAt(x, y, tool.type === "draw");
  if (!place) return;
  const { at, point } = place;
  if (tool.type === "draw") {
    const first = drawing[0];
    const start = first === undefined ? null : view.project(mesh.at(first));
    if (point === first && point !== null || (start && drawing.length > 2 && Math.hypot(start.x - x, start.y - y) < 12)) return finishDrawing();
    drawing.push(point ?? mesh.addPoint(...at));
    return drawMarks({ x, y });
  }
  if (tool.type === "start") {
    const { team } = tool;
    const spawns = [...mesh.extra.info.spawns] as LevelInfo["spawns"];
    spawns[team] = { x: at[0], y: at[1], z: at[2], yaw: round(view.camera.rotation.y) };
    change(() => setInfo({ spawns }));
    return choose({ type: "select" });
  }
  const { kind: piece } = tool;
  const made = change(() => addPiece(mesh, piece, measures[piece], at, lookNumber));
  if (made) chooseFaces(made);
}

function finishDrawing(): void {
  const corners = [...new Set(drawing)];
  drawing = [];
  if (corners.length < 3) {
    drawMarks();
    return say("A polygon needs three corners or more", true);
  }
  // Seen from here, it shows its front.
  const n = normalOf(mesh.points, corners);
  const [x, y, z] = shape.centre(corners.map((c) => mesh.at(c)));
  const eye = view.camera.position;
  if ((eye.x - x) * n.x + (eye.y - y) * n.y + (eye.z - z) * n.z < 0) corners.reverse();
  fill(corners);
}

let pressed: { x: number; y: number; more: boolean; band: boolean } | null = null;
const band = find("band");
canvas.addEventListener("pointerdown", (e) => {
  (document.activeElement as HTMLElement | null)?.blur();
  if (e.button !== 0 || e.altKey || view.isSteering || view.gizmo.axis) return;
  pressed = { x: e.clientX, y: e.clientY, more: e.shiftKey, band: false };
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener("pointermove", (e) => {
  if (view.isSteering || dragged) return;
  if (!pressed) return drawMarks({ x: e.clientX, y: e.clientY });
  pressed.band ||= tool.type === "select" && Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y) > CLICK;
  if (!pressed.band) return;
  const box = canvas.getBoundingClientRect();
  band.hidden = false;
  Object.assign(band.style, {
    left: `${Math.min(pressed.x, e.clientX) - box.left}px`, top: `${Math.min(pressed.y, e.clientY) - box.top}px`,
    width: `${Math.abs(e.clientX - pressed.x)}px`, height: `${Math.abs(e.clientY - pressed.y)}px`,
  });
});
canvas.addEventListener("pointerup", (e) => {
  if (!pressed || e.button !== 0) return;
  const { x, y, more, band: wide } = pressed;
  pressed = null;
  band.hidden = true;
  if (!wide) return click(e.clientX, e.clientY, more);
  pickInside(Math.min(x, e.clientX), Math.min(y, e.clientY), Math.max(x, e.clientX), Math.max(y, e.clientY), more);
});
canvas.addEventListener("pointercancel", () => {
  pressed = null;
  band.hidden = true;
});

const press = (label: string) => ACTIONS[kind].find((a) => a.key === label)?.run();
const KEYS: Record<string, () => void> = {
  1: () => setKind("point"), 2: () => setKind("side"), 3: () => setKind("face"),
  g: () => ((handle = "translate"), choose({ type: "select" })),
  r: () => ((handle = "rotate"), choose({ type: "select" })),
  s: () => ((handle = "scale"), choose({ type: "select" })),
  c: () => choose({ type: "cut" }), p: () => choose({ type: "draw" }),
  e: () => press("E"), k: () => press("K"), m: () => press("M"), j: () => press("J"), l: () => press("L"),
  x: removeChosen, delete: removeChosen, backspace: removeChosen,
  f: () => {
    const box = new THREE.Box3();
    for (const p of chosenPoints()) box.expandByPoint(new THREE.Vector3(...mesh.at(p)));
    view.frame(box);
  },
  enter: () => tool.type === "draw" && finishDrawing(),
  escape: () => {
    if (tool.type === "select") clearChosen();
    choose({ type: "select" });
  },
};
addEventListener("keydown", (e) => {
  const at = document.activeElement;
  if (at && /^(INPUT|SELECT)$/.test(at.tagName)) return;
  if (document.querySelector("dialog[open]") || dragged) return;
  const key = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && (key === "z" || key === "y" || key === "d")) {
    e.preventDefault();
    if (key === "d") press("Ctrl+D");
    else if (key === "y" || e.shiftKey) mesh.redo();
    else mesh.undo();
    return;
  }
  // While the right button is held, letters fly the camera.
  if (e.ctrlKey || e.metaKey || e.altKey || view.takesKeys || !Object.hasOwn(KEYS, key)) return;
  e.preventDefault();
  KEYS[key]();
});

// -- Opening and saving ----------------------------------------------------------------

const BLANK: LevelInfo = {
  name: "New level", hour: 11, sight: 1, size: 0, fog: { color: 0xaeb8ac, near: 26, far: 200 },
  spawns: [{ x: 0, y: 0, z: 30, yaw: 0 }, { x: 0, y: 0, z: -30, yaw: 3.142 }],
  guards: [], routes: [], entries: [], foliage: [], boxes: [], covers: [], points: 0, triangles: 0, walk: { n: 0, cell: 0.5, places: 0 },
};

function openBlank(): void {
  const start = new EditMesh<null>(emptySource(), null);
  const used: string[] = [];
  start.change(() => addPiece(start, "ground", measures.ground, [0, 0, 0], (name) => (used.includes(name) ? used.indexOf(name) : used.push(name) - 1)));
  openSource({ ...emptySource(), looks: used, ...start.toSource() }, BLANK, null, { id: null, before: null });
  history.replaceState(null, "", location.pathname);
}

const renamed = (name: string, end: string): string => `${name.slice(0, MAX_NAME - end.length)}${end}`;

/** A converted level always opens as a copy, your own only when asked. */
async function openLevel(from: string, asCopy = false): Promise<void> {
  say("Opening the level…");
  if (isMadeId(from)) {
    const { level, source } = parseMade(await fetchMade(from));
    const { info } = parseLevel(from, level);
    const model = source.base === null ? null : await loadLevelModel(source.base);
    if (asCopy) {
      openSource(source, { ...info, name: renamed(info.name, " copy") }, model, { id: null, before: level });
      history.replaceState(null, "", location.pathname);
      say(`Opened a copy of “${info.name}”`);
      return;
    }
    openSource(source, info, model, { id: from, before: level });
    history.replaceState(null, "", `?${new URLSearchParams({ level: from })}`);
    say(`Opened “${info.name}”`);
    return;
  }
  const [bytes, model] = await Promise.all([fetchLevelFile(`${from}.bin`, "GRLV"), loadLevelModel(from)]);
  if (!bytes) throw new Error("That level wasn't converted");
  const level = parseLevel(from, bytes);
  const drawn = model.pieces.map(({ geometry: { attributes: a, index }, from: material }): Drawn => ({
    look: material.name, position: a.position.array, uv: a.uv.array, over: a.uv1?.array ?? null,
    glow: litBy(material) === "corners" ? (a.color?.array ?? null) : null, index: index!.array,
  }));
  const source = importLevel(level, drawn);
  for (const { geometry } of model.pieces) geometry.dispose();
  const info = { ...level.info, name: renamed(level.info.name, " edited") };
  openSource(source, info, model, { id: null, before: bytes });
  history.replaceState(null, "", location.pathname);
  say(`Opened a copy of “${level.info.name}”`);
}

let worker: Worker | null = null;
let lastJob = 0;
/** Build the level as it is played, in the background. Shows what is wrong, and returns null then. */
async function build(): Promise<BuildAnswer & { level: Uint8Array } | null> {
  worker ??= new Worker(new URL("./build.ts", import.meta.url), { type: "module" });
  const job: BuildJob = { id: ++lastJob, source: toSource(), info: mesh.extra.info, before };
  const running = worker;
  const answer = await new Promise<BuildAnswer>((resolve, reject) => {
    const done = ({ data }: MessageEvent<BuildAnswer>) => {
      if (data.id !== job.id) return;
      running.removeEventListener("message", done);
      resolve(data);
    };
    running.addEventListener("message", done);
    running.addEventListener("error", (e) => {
      // It may be in any state now, so the next one starts afresh.
      running.terminate();
      worker = null;
      reject(new Error(e.message || "The level couldn't be built"));
    }, { once: true });
    running.postMessage(job);
  });
  const box = find("problems");
  box.hidden = answer.problems.length === 0;
  box.querySelector("ul")!.replaceChildren(...answer.problems.map((p) => make("li", "", p)));
  return answer.level ? { ...answer, level: answer.level } : null;
}

const toSource = (): LevelSource => ({ base, looks: names, scatter: mesh.extra.scatter, ...mesh.toSource() });

const busy = ["save", "play", "ground", "open", "new"].map((b) => find<HTMLButtonElement>(b));
/** Run something that takes a while, with the buttons off. */
async function during<T>(what: string, run: () => Promise<T>): Promise<T | null> {
  say(what);
  for (const b of busy) b.disabled = true;
  try {
    return await run();
  } catch (error) {
    console.error(what, error);
    say(problemOf(error), true);
    return null;
  } finally {
    for (const b of busy) b.disabled = false;
  }
}

const save = () => during("Working out where people can walk…", async () => {
  // Whatever changes while this runs isn't in the file.
  const { extra, faces } = mesh;
  const count = faces.length;
  const source = toSource();
  unsaved = false;
  try {
    const built = await build();
    if (!built) {
      unsaved = true;
      say("Not saved yet. See the list on the right", true);
      return null;
    }
    const to = id ?? newMadeId();
    const [stamp] = crypto.getRandomValues(new Uint32Array(1));
    await saveMade(to, packMade({ stamp: stamp || 1, level: built.level, source }));
    id = to;
    history.replaceState(null, "", `?${new URLSearchParams({ level: to })}`);
    say([`Saved “${extra.info.name}” with ${count === 1 ? "one polygon" : `${source.faces.length} polygons`}`, ...built.notes].join(". "));
    return to;
  } catch (error) {
    unsaved = true;
    throw error;
  }
});

find("save").addEventListener("click", () => void save());
find("play").addEventListener("click", async () => {
  const saved = await save();
  if (saved && !unsaved) location.href = `/?${new URLSearchParams({ map: saved })}`;
});
find("undo").addEventListener("click", () => mesh.undo());
find("redo").addEventListener("click", () => mesh.redo());
find("new").addEventListener("click", () => void showLibrary(true));
find("open").addEventListener("click", () => void showLibrary(false));
find<HTMLInputElement>("level-name").addEventListener("change", (e) => {
  const input = e.target as HTMLInputElement;
  const name = input.value.replace(/\s+/g, " ").trim().slice(0, MAX_NAME) || mesh.extra.info.name;
  input.value = name;
  if (name !== mesh.extra.info.name) change(() => setInfo({ name }));
});
addEventListener("beforeunload", (e) => {
  if (unsaved) e.preventDefault();
});

let asked = false;
/** Opening another level loses changes, so that takes a second click. */
function mayLeave(): boolean {
  if (!unsaved || asked) {
    asked = false;
    return true;
  }
  asked = true;
  setTimeout(() => (asked = false), 6000);
  say("Your changes aren't saved. Do it again to leave them behind", true);
  return false;
}

/** The levels to open, or for a new level, those to start from. */
async function showLibrary(asNew: boolean): Promise<void> {
  if (!mayLeave()) return;
  const dialog = find<HTMLDialogElement>("library");
  const list = dialog.querySelector("ul")!;
  const note = find("library-note");
  const choice = (name: string, detail: string, run: () => void) => {
    const b = makeButton(name, () => {
      dialog.close();
      run();
    });
    if (detail) b.append(make("small", "", detail));
    return make("li", "", b);
  };
  const entry = (name: string, detail: string, from: string) =>
    choice(name, detail, () => void during("Opening the level…", () => openLevel(from, asNew)));
  find("library-title").textContent = asNew ? "Start a new level" : "Open a level";
  list.replaceChildren();
  if (asNew) list.append(choice("Empty level", "Flat ground to build on", () => {
    openBlank();
    say("Started an empty level");
  }));
  note.textContent = "Loading levels…";
  dialog.showModal();
  try {
    const [made, converted] = await Promise.all([listMade(), listConverted()]);
    if (asNew) {
      const groups = Map.groupBy([...converted, ...made.map(({ id, name }) => ({ id, name, game: "My levels" }))], (l) => l.game ?? "Ghost Recon");
      for (const [game, levels] of groups) list.append(make("li", "", make("h3", "", `Copy from ${game}`)), ...levels.map((l) => entry(l.name, "", l.id)));
      note.textContent = converted.length > 0 ? "" : "Ghost Recon levels show here after npm run convert.";
      return;
    }
    list.append(
      ...made.map((m) => {
        const li = entry(m.name, `Yours. Changed ${new Date(m.updated).toLocaleString()}`, m.id);
        li.append(deleteButton(m.id, li, note));
        return li;
      }),
      ...converted.map((l) => entry(l.name, `${l.game ?? "Ghost Recon"}. Opens as a copy`, l.id)),
    );
    note.textContent = list.children.length > 0 ? "" : "There are no levels yet.";
  } catch (error) {
    note.textContent = problemOf(error);
  }
}

/** Asks for a second click, because a deleted level can't be brought back. */
function deleteButton(from: string, li: HTMLElement, note: HTMLElement): HTMLButtonElement {
  let armed = false;
  const b = makeButton("Delete", () => {
    if (!armed) {
      armed = true;
      b.textContent = "Delete for good?";
      return;
    }
    b.disabled = true;
    deleteMade(from).then(() => {
      if (id === from) id = null;
      li.remove();
    }, (error: unknown) => (note.textContent = problemOf(error)));
  });
  return b;
}

const groundChoice = find<HTMLDialogElement>("ground-choice");
find("ground").addEventListener("click", () => {
  groundChoice.returnValue = "";
  groundChoice.showModal();
});
groundChoice.addEventListener("close", () => {
  const which = groundChoice.returnValue;
  if (which !== "lowest" && which !== "highest") return;
  // Opened now, while the browser still counts it as part of the click.
  const tab = window.open("", "_blank");
  void during("Measuring the ground…", async () => {
    const built = await build();
    if (!built) {
      tab?.close();
      return say("The level needs fixing first. See the list on the right", true);
    }
    const { buffer, byteOffset, byteLength } = built.level;
    const file = toHeightmap(parseLevel("", buffer.slice(byteOffset, byteOffset + byteLength) as ArrayBuffer), which);
    localStorage.setItem(GROUND_KEY, JSON.stringify(file));
    if (tab) tab.location.href = "/editor.html?ground";
    else location.href = "/editor.html?ground";
    say("Opened the ground in the map editor");
  });
});

// -- Start -------------------------------------------------------------------------------

buildTools();
if (CONVERTED) await loadOriginals();
const wanted = new URLSearchParams(location.search).get("level");
openBlank();
if (wanted !== null && isLevelId(wanted)) await during("Opening the level…", () => openLevel(wanted));
if (import.meta.env.DEV) Object.assign(window, { debug: { view, get mesh() { return mesh; } } });
