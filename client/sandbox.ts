import * as THREE from "three";
import { type ItemKind, ITEMS, type MapItem, STOREY, type Turn, usualItem } from "../shared/items";
import { KITS, KIT_KINDS } from "../shared/kits";
import { SQUAD_ROLES } from "../shared/loadout";
import { type GameMap, raycastWorld, standingHeight, terrainHeight } from "../shared/map";
import { distance2d, headingTo, pointAlong, type Vec3 } from "../shared/math";
import { covers, CREW, type FoeRole, PROP_KINDS, type Prop, type Removable, type Spawnable } from "../shared/sandbox";
import { outline, VEHICLE_KINDS, VEHICLES } from "../shared/vehicle";
import { VehicleStatus } from "../shared/fleet";
import { find, makeButton } from "./dom";
import type { Sight } from "./commander";
import { ROLE_TEXT } from "./hud";
import type { Connection } from "./net";
import { RING_FROM_ABOVE } from "./orders";
import type { SoldierState } from "./soldier-view";
import { markPaint, SpotRing } from "./spot-ring";
import type { CarState } from "./vehicle-view";

const PLACE = "#e8c530";
const REMOVE = "#ff4a35";
/** How close to a soldier or gun a click counts, in metres. */
const REACH = { soldier: 1.1, gun: 1.2, vehicle: 0.3 };
/** Heights above the ground at which the pointer may be on someone, because the view looks down at an angle. */
const HEIGHTS = [1, 0.4, 1.8];

const FOES: Record<FoeRole, string> = { assault: "Rifleman", gunner: "Machine gunner", sniper: "Sniper" };

type Tool = "remove" | { label: string; make: () => Spawnable };

interface Links {
  net(): Connection | null;
  map(): GameMap;
  props(): ReadonlyMap<number, Prop>;
  states(): readonly SoldierState[];
  cars(): readonly CarState[];
}

/** The menu on the debug map that puts soldiers, vehicles and props under the pointer, and takes them away again. */
export class Sandbox {
  private tool: Tool | null = null;
  private turn: Turn = 0;
  private readonly root = find("sandbox");
  private readonly hint = find("sandbox-hint");
  private readonly crewed = find<HTMLInputElement>("sandbox-crew");
  private readonly radio = find<HTMLInputElement>("sandbox-radio");
  private readonly buttons = new Map<HTMLButtonElement, Tool>();
  private scene: THREE.Scene | null = null;
  private ring: SpotRing | null = null;
  private readonly paint = markPaint();
  private readonly frame = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)), new THREE.LineBasicMaterial({ fog: false, depthTest: false, transparent: true }));

  constructor(private readonly links: Links) {
    this.fill("sandbox-foes", (Object.keys(FOES) as FoeRole[]).map((role) => [FOES[role], () => ({ as: "foe", role, radio: this.radio.checked })]));
    this.fill("sandbox-mates", SQUAD_ROLES.map((role) => [ROLE_TEXT[role], () => ({ as: "mate", role })]));
    this.fill("sandbox-vehicles", VEHICLE_KINDS.map((kind) => [VEHICLES[kind].name, () => ({ as: "vehicle", kind, crew: this.crewed.checked ? CREW : 0 })]));
    this.fill("sandbox-guns", KIT_KINDS.map((kind) => [capital(KITS[kind].label), () => ({ as: "gun", kind })]));
    this.fill("sandbox-props", PROP_KINDS.map((kind) => [ITEMS[kind].label, () => ({ as: "prop", kind, turn: this.turn })]));
    this.wire(find<HTMLButtonElement>("sandbox-remove"), "remove");
    const clear = find("sandbox-clear");
    clear.addEventListener("click", () => {
      this.choose(null);
      this.links.net()?.clearMap();
    });
    clear.addEventListener("pointerdown", keepKeys);
  }

  private fill(id: string, list: [string, () => Spawnable][]): void {
    find(id).append(...list.map(([label, spawnable]) => {
      const button = makeButton(label, () => {});
      this.wire(button, { label, make: spawnable });
      return button;
    }));
  }

  private wire(button: HTMLButtonElement, tool: Tool): void {
    button.addEventListener("pointerdown", keepKeys);
    button.addEventListener("click", () => this.choose(this.tool === tool ? null : tool));
    this.buttons.set(button, tool);
  }

  private choose(tool: Tool | null): void {
    this.tool = tool;
    for (const [button, own] of this.buttons) button.setAttribute("aria-pressed", String(own === tool));
    const made = tool && tool !== "remove" ? tool.make() : null;
    this.hint.textContent = !tool
      ? "Pick something, then click the ground."
      : !made
        ? "Click what should go. Esc or right-click to stop."
        : made.as === "prop"
          ? "Click to place it, R to turn it. Esc or right-click to stop."
          : "Click to place it, drag to choose which way it faces. Esc or right-click to stop.";
  }

  /** The menu is up, because the match on screen is a sandbox. */
  get open(): boolean {
    return !this.root.hidden;
  }

  show(scene: THREE.Scene): void {
    if (this.open) return;
    this.root.hidden = false;
    this.scene = scene;
    this.ring = new SpotRing(this.links.map(), this.paint);
    scene.add(this.ring.group, this.frame);
    this.choose(null);
  }

  hide(): void {
    if (!this.open) return;
    this.root.hidden = true;
    this.scene?.remove(this.frame);
    if (this.ring) this.scene?.remove(this.ring.group);
    this.scene = this.ring = null;
    this.tool = null;
  }

  /** Clicks go to the menu's tool instead of picking soldiers. */
  get armed(): boolean {
    return this.open && this.tool !== null;
  }

  /** Put the tool away. Returns false when there was none. */
  cancel(): boolean {
    if (!this.armed) return false;
    this.choose(null);
    return true;
  }

  /** Returns false when the key means nothing here. */
  key(code: string): boolean {
    if (!this.open) return false;
    if (code === "KeyX") this.choose(this.tool === "remove" ? null : "remove");
    else if (code === "KeyR" && this.armed) this.turn = ((this.turn + 1) % 4) as Turn;
    else return false;
    return true;
  }

  /** `yaw` is the way the view looks. `toward` is where the mouse let go after a drag. */
  click(sight: Sight, at: Vec3 | null, toward: Vec3 | null, yaw: number): void {
    const { tool } = this;
    const net = this.links.net();
    if (!tool || !net) return;
    if (tool === "remove") {
      const found = this.under(sight);
      if (found) net.unspawn(found.kind, found.id);
    } else if (at) net.spawn(tool.make(), at, toward ? headingTo(at, toward) : yaw);
  }

  /** Show what a click would do. */
  update(sight: Sight | null, at: Vec3 | null, toward: Vec3 | null, yaw: number, eye: THREE.Vector3): void {
    const { tool, ring, frame } = this;
    if (!ring) return;
    ring.group.visible = frame.visible = false;
    if (!tool || !sight) return;
    const color = tool === "remove" ? REMOVE : PLACE;
    this.paint.color.set(color);
    frame.material.color.set(color);
    const circle = (spot: Vec3, facing: number | null) => {
      ring.group.visible = true;
      ring.show(spot, eye, facing, false, RING_FROM_ABOVE);
    };
    if (tool !== "remove") {
      if (!at) return;
      const facing = toward && distance2d(at, toward) > 0.3 ? headingTo(at, toward) : yaw;
      const what = tool.make();
      if (what.as === "prop") this.outlineItem(usualItem(what.kind, at.x, at.z, what.turn));
      else if (what.as === "vehicle") {
        const { half } = VEHICLES[what.kind].hull;
        this.box(at, half.x * 2, half.y * 2, half.z * 2, facing);
        circle(at, facing);
      } else circle(at, facing);
      return;
    }
    const found = this.under(sight);
    if (!found) return;
    if (found.kind === "prop") this.outlineItem(this.links.props().get(found.id)!.item);
    else if (found.kind === "vehicle") {
      const car = this.links.cars()[found.id];
      circle({ x: car.x, y: terrainHeight(this.links.map(), car.x, car.z), z: car.z }, null);
    } else circle(found.at, null);
  }

  private outlineItem({ kind, x, z, w, d, h, turn }: MapItem): void {
    const y = terrainHeight(this.links.map(), x, z);
    this.box({ x, y, z }, isTall(kind) ? Math.max(w, 1) : w, ITEMS[kind].storeys ? h * STOREY : h, isTall(kind) ? Math.max(d, 1) : d, (turn * Math.PI) / 2);
  }

  private box({ x, y, z }: Vec3, w: number, h: number, d: number, yaw: number): void {
    this.frame.visible = true;
    this.frame.position.set(x, y + h / 2, z);
    this.frame.scale.set(w, h, d);
    this.frame.rotation.y = yaw;
  }

  /** What the pointer is on. */
  private under({ from, dir }: Sight): { kind: Removable; id: number; at: Vec3 } | null {
    const map = this.links.map();
    const floor = raycastWorld({ ...map, boxes: [] }, from, dir, 400);
    if (!floor || dir.y >= 0) return null;
    const spots = HEIGHTS.map((h) => pointAlong(from, dir, Math.max(0, floor.t + h / dir.y)));
    const closest = <T>(list: readonly T[], gap: (o: T, spot: Vec3) => number, reach: number): number => {
      let [best, bestGap] = [-1, reach];
      list.forEach((o, i) => {
        for (const spot of spots) {
          const d = gap(o, spot);
          if (d < bestGap) [best, bestGap] = [i, d];
        }
      });
      return best;
    };
    const states = this.links.states();
    const soldier = closest(states, (s, p) => (s && !s.hidden && !s.ride ? distance2d(s, p) : Infinity), REACH.soldier);
    if (soldier >= 0) return { kind: "soldier", id: soldier, at: states[soldier] };
    const guns = this.links.net()?.latest?.k.guns ?? [];
    const gun = closest(guns, (g, p) => Math.hypot(g[2] - p.x, g[4] - p.z), REACH.gun);
    if (gun >= 0) return { kind: "gun", id: guns[gun][0], at: { x: guns[gun][2], y: guns[gun][3], z: guns[gun][4] } };
    const cars = this.links.cars();
    const car = closest(cars, (c, p) => (c && c.status !== VehicleStatus.Gone ? outline(c, c.kind, p.x, p.z).gap : Infinity), REACH.vehicle);
    if (car >= 0) return { kind: "vehicle", id: car, at: cars[car] };
    const hit = raycastWorld(map, from, dir, 400);
    const ground = pointAlong(from, dir, floor.t);
    const props = [...this.links.props().values()];
    const prop = props.find((p) => hit?.box && p.pieces.some((piece) => piece.id === hit.box!.piece))
      ?? props.find((p) => p.plants.length > 0 && covers(p.item, ground));
    return prop ? { kind: "prop", id: prop.id, at: { ...ground, y: standingHeight(map, ground.x, ground.z, ground.y) } } : null;
  }
}

/** Too thin for its outline to be seen from above. */
const isTall = (kind: ItemKind) => ITEMS[kind].w[2] < 0.5;
const capital = (text: string) => text[0].toUpperCase() + text.slice(1);
/** Keys go to the view, not to the last button. */
const keepKeys = (e: Event) => e.preventDefault();
