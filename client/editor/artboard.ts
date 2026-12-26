import { footprint, isBuilding, isFoliage, isTree, type MapItem } from "../../shared/items";
import type { Route, Site, WaveEntry } from "../../shared/map";
import { headingTo } from "../../shared/math";
import { SQUAD_SPACING } from "../../shared/soldier";
import { joinRoute } from "../../shared/route";
import type { Area } from "../../shared/scenery";
import { type VehicleKind, VEHICLES } from "../../shared/vehicle";
import { drawFacing, drawVehicle, ring, text } from "../map-marks";
import { MapWindow } from "../map-window";
import type { MapDocument, Ref } from "./document";
import { FloorPlan } from "./floor-plan";
import { Topo } from "./topo";

const TEAM = ["#6fb7e0", "#e08a5b"];
const ENEMY = "#e2543a";
const PICKED = "#e8c530";
const ROUTE = "#7fe0b0";
const WAVE = "#d58cf0";
const SITE = "#f0b8a0";
export const SITE_LABELS: Record<Site["use"], string> = { toilet: "Toilet", bodies: "Bodies" };

const FILL: Partial<Record<MapItem["kind"], string>> = {
  pine: "#3f7a45", oak: "#5d8f3c", palm: "#8f9a45", cypress: "#5f7d57", dead: "#8a7763",
  bush: "rgb(74 122 52 / 0.7)", grass: "rgb(150 156 72 / 0.55)",
  rock: "#9b8a74", road: "rgb(38 40 44 / 0.8)", crate: "#c69a52", supply: "#e8c530", barrel: "#c23f2a", lamp: "#ffe9a8", floodlight: "#ffe9a8",
  house: "#c9a36b", hut: "#8b9aa3", cabin: "#a0754a", block: "#a9a9a4",
  wall: "#e0c48f", brickwall: "#c27a55", fence: "#b58d5c", sandbags: "#d9bd7f",
};

export interface Cursor {
  x: number;
  z: number;
  /** Brush radius in metres, or null when placing or selecting. */
  brush: number | null;
  /** What a click would place. */
  ghost: ((g: CanvasRenderingContext2D) => void) | null;
}

/** How clearly things on other storeys are drawn. */
const FADED = { open: 1, below: 0.45, above: 0.15 } as const;

const layer = () => document.createElement("canvas").getContext("2d")!;

/**
 * The map seen from above, with everything placed on it. North is up. The ground and the placed things are each
 * kept as a picture, so following the pointer costs next to nothing.
 */
export class Artboard {
  private readonly g: CanvasRenderingContext2D;
  private readonly topo = new Topo();
  /** Stands in for the terrain on converted levels. */
  plan: FloorPlan | null = null;
  private readonly ground = layer();
  private readonly things = layer();
  private readonly stale = { survey: true, ground: true, things: true };
  /** Where the ground changed since the last survey, or everywhere. */
  private changed: Area | undefined;
  private view = "";
  readonly window: MapWindow;

  constructor(
    canvas: HTMLCanvasElement,
    private readonly doc: MapDocument,
  ) {
    this.g = canvas.getContext("2d")!;
    this.window = new MapWindow(canvas, () => doc.body.size);
  }

  /** Whether something isn't hidden in or taken off with a higher storey. */
  inView = (o: { x: number; y?: number; z: number }): boolean => !this.plan || this.plan.seen(o) !== "above";

  /** Start on another map. */
  opened(): void {
    this.plan = this.doc.level && new FloorPlan(this.doc.level);
    this.window.reset();
    this.groundChanged();
    this.thingsChanged();
  }

  /** The terrain, its paint or the water changed: anywhere, or only the ground in this area. */
  groundChanged(area?: Area): void {
    const { stale } = this;
    // Several changes in one frame are rare enough to survey everything.
    this.changed = stale.survey ? undefined : area;
    stale.survey = stale.ground = true;
  }

  /** Something placed on the map changed. */
  thingsChanged(): void {
    this.stale.things = true;
  }

  /** Empty a layer, ready for drawing in metres. */
  private clear(g: CanvasRenderingContext2D): void {
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, g.canvas.width, g.canvas.height);
    this.window.aim(g);
  }

  draw(selected: Ref | null, cursor: Cursor | null): void {
    const { g, window: { canvas, key: view, px }, stale, topo, ground, things } = this;
    const { width, height } = canvas;
    if (width === 0 || height === 0) return;
    if (view !== this.view) {
      this.view = view;
      stale.ground = stale.things = true;
      for (const { canvas: c } of [ground, things]) if (c.width !== width || c.height !== height) Object.assign(c, { width, height });
    }
    if (stale.survey && !this.plan) topo.update(this.doc, this.changed);
    if (stale.ground) {
      this.clear(ground);
      if (this.plan) this.plan.draw(ground, this.doc.body.size);
      else topo.draw(ground, this.doc.body.size, px);
    }
    if (stale.things) {
      this.clear(things);
      this.drawThings(things, px);
    }
    stale.survey = stale.ground = stale.things = false;

    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = "#0b151c";
    g.fillRect(0, 0, width, height);
    g.drawImage(ground.canvas, 0, 0);
    g.drawImage(things.canvas, 0, 0);
    this.window.aim(g);
    this.drawMarks(g, selected, cursor, px);
  }

  private drawThings(g: CanvasRenderingContext2D, px: number): void {
    const { doc } = this;
    const { items, zones, guards, spawns, vehicles, routes, stands, entries, sites } = doc.body;
    const fade = (o: { x: number; y?: number; z: number }) => (g.globalAlpha = this.plan ? FADED[this.plan.seen(o)] : 1);
    for (const o of items) if (o.kind === "road") drawItem(g, o, px);
    for (const o of items) {
      fade(o);
      if (o.kind !== "road") drawItem(g, o, px);
    }
    vehicles.forEach((v) => {
      fade(v);
      drawVehicle(g, v.kind, v.x, v.z, v.yaw, v.crew ? ENEMY : TEAM[v.team], px);
    });
    zones.forEach((z) => drawZone(g, z.x, z.z, z.radius, z.count, px));
    guards.forEach((o) => {
      fade(o);
      drawFacing(g, o.x, o.z, o.yaw, ENEMY, 1.3, px);
    });
    spawns.forEach((s, team) => {
      fade(s);
      for (let i = 0; i < 4; i++) drawFacing(g, s.x + (i - 1.5) * SQUAD_SPACING, s.z, s.yaw, TEAM[team], 0.8, px);
      text(g, `Team ${team + 1}`, s.x, s.z + 3.4, TEAM[team], px);
    });

    stands.forEach((s) => {
      fade(s);
      drawStand(g, s.x, s.z, s.yaw, px);
    });
    entries.forEach((e) => {
      fade(e);
      drawEntry(g, e, px);
    });
    sites.forEach((s) => {
      fade(s);
      drawSite(g, s, px);
    });
    g.globalAlpha = 1;

    // A dashed line ties each traveller to where it joins its route.
    g.strokeStyle = ROUTE;
    g.lineWidth = px;
    g.setLineDash([3 * px, 4 * px]);
    for (const o of doc.travellers) {
      if (o.route === undefined) continue;
      const join = routes[o.route].points[joinRoute(routes[o.route], o).to];
      g.beginPath();
      g.moveTo(o.x, o.z);
      g.lineTo(join.x, join.z);
      g.stroke();
    }
    g.setLineDash([]);
    routes.forEach((r, i) => drawRoute(g, r, `Route ${i + 1}`, px));
  }

  /** The selection, the brush and what a click would place. */
  private drawMarks(g: CanvasRenderingContext2D, selected: Ref | null, cursor: Cursor | null, px: number): void {
    const { doc } = this;
    const o = selected && doc.get(selected);
    if (o) {
      g.strokeStyle = PICKED;
      g.lineWidth = 2 * px;
      let [w, d] = [4, 4];
      if ("turn" in o) ({ w, d } = isTree(o.kind) ? { w: 2, d: 2 } : footprint(o));
      else if ("radius" in o) w = d = o.radius * 2;
      else if (selected.list === "spawns" || selected.list === "stands") w = 8;
      else if (selected.list === "routes") w = d = 2;
      else if ("kind" in o) w = d = VEHICLES[o.kind].hull.half.z * 2 + 1.5;
      g.strokeRect(o.x - w / 2 - 3 * px, o.z - d / 2 - 3 * px, w + 6 * px, d + 6 * px);
    }
    if (!cursor) return;
    if (cursor.brush !== null) {
      g.strokeStyle = PICKED;
      g.lineWidth = 1.5 * px;
      ring(g, cursor.x, cursor.z, cursor.brush);
      g.stroke();
    }
    if (cursor.ghost) {
      g.globalAlpha = 0.6;
      cursor.ghost(g);
      g.globalAlpha = 1;
    }
  }

  ghostOf(o: MapItem | { kind: VehicleKind; x: number; z: number; yaw: number; team: 0 | 1; crew?: number }) {
    return (g: CanvasRenderingContext2D) => {
      const px = this.window.px;
      if ("turn" in o) drawItem(g, o, px);
      else drawVehicle(g, o.kind, o.x, o.z, o.yaw, o.crew ? ENEMY : TEAM[o.team], px);
    };
  }

  standGhost(x: number, z: number, yaw: number) {
    return (g: CanvasRenderingContext2D) => drawStand(g, x, z, yaw, this.window.px);
  }

  entryGhost(e: WaveEntry) {
    return (g: CanvasRenderingContext2D) => drawEntry(g, e, this.window.px);
  }

  siteGhost(s: Site) {
    return (g: CanvasRenderingContext2D) => drawSite(g, s, this.window.px);
  }

  /** The next stretch of a route being drawn. */
  routeGhost(points: Route["points"]) {
    return (g: CanvasRenderingContext2D) => drawRoute(g, { end: "stay", points }, "", this.window.px);
  }

  enemyGhost(x: number, z: number, radius: number | null, count: number, yaw: number) {
    return (g: CanvasRenderingContext2D) => {
      const px = this.window.px;
      if (radius === null) drawFacing(g, x, z, yaw, ENEMY, 1.3, px);
      else drawZone(g, x, z, radius, count, px);
    };
  }
}

function drawItem(g: CanvasRenderingContext2D, o: MapItem, px: number): void {
  g.fillStyle = FILL[o.kind] ?? "#fff";
  g.strokeStyle = "rgb(0 0 0 / 0.7)";
  g.lineWidth = px;
  if (isTree(o.kind) || o.kind === "barrel") {
    ring(g, o.x, o.z, Math.max(3 * px, o.kind === "barrel" ? 0.4 : 1));
    g.fill();
    g.stroke();
    return;
  }
  const size = footprint(o);
  if (isFoliage(o.kind)) {
    g.beginPath();
    g.ellipse(o.x, o.z, size.w / 2, size.d / 2, 0, 0, Math.PI * 2);
    g.fill();
    return;
  }
  // Thin walls would vanish when zoomed out.
  const [w, d] = [Math.max(size.w, 2 * px), Math.max(size.d, 2 * px)];
  g.fillRect(o.x - w / 2, o.z - d / 2, w, d);
  if (o.kind !== "road") g.strokeRect(o.x - w / 2, o.z - d / 2, w, d);
  if (!isBuilding(o.kind)) return;
  // A dark notch marks the door.
  const [dx, dz] = [[0, 1], [1, 0], [0, -1], [-1, 0]][o.turn];
  g.fillStyle = "#1a1410";
  const [x, z] = [o.x + (dx * size.w) / 2, o.z + (dz * size.d) / 2];
  g.fillRect(x - (dx ? 0.5 : 1), z - (dx ? 1 : 0.5), dx ? 1 : 2, dx ? 2 : 1);
}

function drawZone(g: CanvasRenderingContext2D, x: number, z: number, r: number, count: number, px: number): void {
  ring(g, x, z, r);
  g.fillStyle = "rgb(226 84 58 / 0.16)";
  g.fill();
  g.setLineDash([6 * px, 4 * px]);
  g.strokeStyle = ENEMY;
  g.lineWidth = 1.5 * px;
  g.stroke();
  g.setLineDash([]);
  text(g, `${count} ${count === 1 ? "enemy" : "enemies"}`, x, z, "#ffb4a2", px);
}

/** Where the squad starts in wave mode. */
function drawStand(g: CanvasRenderingContext2D, x: number, z: number, yaw: number, px: number): void {
  for (let i = 0; i < 4; i++) drawFacing(g, x + (i - 1.5) * SQUAD_SPACING, z, yaw, WAVE, 0.8, px);
  text(g, "Wave mode start", x, z + 3.4, WAVE, px);
}

/** A diamond where enemies arrive. */
function drawEntry(g: CanvasRenderingContext2D, { x, z, by }: WaveEntry, px: number): void {
  const r = 2;
  g.beginPath();
  g.moveTo(x, z - r);
  g.lineTo(x + r, z);
  g.lineTo(x, z + r);
  g.lineTo(x - r, z);
  g.closePath();
  g.fillStyle = WAVE;
  g.strokeStyle = "rgb(0 0 0 / 0.7)";
  g.lineWidth = px;
  g.fill();
  g.stroke();
  text(g, by === "foot" ? "Waves on foot" : "Wave vehicles", x, z + r + 9 * px, WAVE, px);
}

/** A square where enemies go between fights. */
function drawSite(g: CanvasRenderingContext2D, { x, z, use }: Site, px: number): void {
  const r = 1.4;
  g.fillStyle = SITE;
  g.strokeStyle = "rgb(0 0 0 / 0.7)";
  g.lineWidth = px;
  g.fillRect(x - r, z - r, r * 2, r * 2);
  g.strokeRect(x - r, z - r, r * 2, r * 2);
  text(g, SITE_LABELS[use], x, z + r + 9 * px, SITE, px);
}

/** A line through the points, with an arrow at each end where travellers go on or turn round. */
function drawRoute(g: CanvasRenderingContext2D, { end, points }: Route, label: string, px: number): void {
  const line = () => {
    g.beginPath();
    for (const p of points) g.lineTo(p.x, p.z);
    g.stroke();
  };
  g.lineJoin = "round";
  g.strokeStyle = "rgb(0 0 0 / 0.6)";
  g.lineWidth = 5 * px;
  line();
  g.strokeStyle = ROUTE;
  g.lineWidth = 2.5 * px;
  line();
  const r = 5 * px;
  const arrow = (from: Route["points"][number], to: Route["points"][number]) =>
    drawFacing(g, to.x, to.z, headingTo(from, to), ROUTE, r, px);
  g.fillStyle = ROUTE;
  points.forEach((p, i) => {
    if (i === points.length - 1 || (i === 0 && end === "return")) return;
    g.strokeStyle = "rgb(0 0 0 / 0.7)";
    g.lineWidth = px;
    ring(g, p.x, p.z, r);
    g.fill();
    g.stroke();
  });
  if (points.length > 1) {
    arrow(points.at(-2)!, points.at(-1)!);
    if (end === "return") arrow(points[1], points[0]);
  }
  if (label) text(g, label, points[0].x, points[0].z - 14 * px, ROUTE, px);
}
