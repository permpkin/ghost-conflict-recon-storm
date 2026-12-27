import * as THREE from "three";
import { type GameMap, raycastWorld, standingHeight } from "../shared/map";
import { distance2d, pointAlong, type Vec3 } from "../shared/math";
import { type Mark, MOODS, type Order, ORDERS, type Station } from "../shared/protocol";
import { eyeHeight, Life } from "../shared/soldier";
import type { GroundPaths } from "./ground-paths";
import { type LabelBox, stackLabel } from "./label-stack";
import type { Connection } from "./net";
import type { SoldierState } from "./soldier-view";
import { markPaint, SpotRing } from "./spot-ring";
import { instruction, isManned, lobs, type Offer, offerInSight, placeOf, type Surroundings } from "./stations";
import type { CarState } from "./vehicle-view";

/** A longer press toggles follow and hold. Shorter ones send the squad to what is under the reticle. */
const HOLD_MS = 300;
const MARK_RANGE = 160;
/** How long a new marker explains what else can be set. */
const HINT_MS = 5000;
/** How long the highlight stays over teammates after scrolling. */
const SHOW_MS = 2500;
/** A line to somewhere this close says nothing new. */
const ARRIVED = 2.5;
const PARKED_WITHIN = 5;
/** Largest a circle on the ground gets for a commander. */
export const RING_FROM_ABOVE = 2.1;
/** How long a changed path is shown before the server has confirmed it. */
const DRAFT_MS = 1500;

/** One color per place in the squad, shared by names, markers and squad cards. */
const MATE_COLORS = ["#6ec6ff", "#ff9ac1", "#c9a2ff", "#f2f5f7"];
export const mateColor = (id: number) => MATE_COLORS[id % MATE_COLORS.length];

/** Where an AI teammate is on their way to. */
export interface Plan {
  order: Order;
  stops: readonly Vec3[];
  /** Set when the only stop is a gun, a vehicle or an enemy, which can't be moved around. */
  station: Station | null;
  /** Which way to watch at the end. */
  yaw: number | null;
  /** In a hurry. */
  fast: boolean;
  /** The vehicle this teammate drives. */
  drive?: number;
}

interface Sight {
  from: Vec3;
  dir: Vec3;
}

interface Links {
  map: GameMap;
  net(): Connection | null;
  mine(): number | null;
  team(): 0 | 1;
  /** Everyone in the player's squad. */
  squad(): number[];
  name(id: number): string;
  color(id: number): string;
  alert(): void;
  /** Whether those who get an order now should hurry. */
  hurrying(): boolean;
  /** These AI teammates just got an order. */
  ordered(ids: number[]): void;
  paths: GroundPaths;
}

/** Choosing who gets orders, and placing and drawing "Go here!" markers. */
export class SquadOrders {
  /** One soldier, or null for the whole squad. */
  private pick: number | null = null;
  private pressedAt: number | null = null;
  /** Whether Shift was down when the key was pressed. */
  private hurry = false;
  private pickedAt = -Infinity;
  /** The gun or vehicle under the reticle, and the spot on the ground when there is neither. */
  private offer: Offer | null = null;
  private spot: Vec3 | null = null;
  private sight: Sight | null = null;
  private sentAt = -Infinity;
  private around: Surroundings;
  /** Paths changed on the planning map that the server hasn't confirmed yet. */
  private readonly drafts = new Map<number, { stops: readonly Vec3[]; fast: boolean; until: number }>();
  /** Show everybody's paths, for the planning map, rather than only those this player gave. */
  showAll = false;
  /** Those a commander has picked, or null while the player fights on the ground. */
  selection: ReadonlySet<number> | null = null;
  private readonly pins = new Map<string, Pin>();
  private readonly known = new Set<number>();
  private readonly tags = new TagLayer(document.getElementById("tags")!);
  private readonly status = document.getElementById("orders")!;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly links: Links,
  ) {
    this.around = { map: links.map, cars: [], guns: [], people: [], alarmed: new Set() };
  }

  reset(): void {
    this.pick = null;
    this.pressedAt = null;
    this.drafts.clear();
    this.known.clear();
    for (const pin of this.pins.values()) this.scene.remove(pin.ring.group);
    this.pins.clear();
    this.tags.show([]);
  }

  /** Everyone else in the squad who isn't dead. */
  mates(): number[] {
    const net = this.links.net();
    const mine = this.links.mine();
    if (!net?.latest) return [];
    const { s } = net.latest;
    return this.links.squad().filter((id) => id !== mine && s[id] && s[id][7] !== Life.Dead);
  }

  /** Those who get the next order, or null for the whole squad. */
  get audience(): number[] | null {
    if (this.selection) return [...this.selection];
    return this.pick === null ? null : [this.pick];
  }

  isPicked(id: number): boolean {
    if (this.selection) return this.selection.has(id);
    return id !== this.links.mine() && (this.pick === null || this.pick === id);
  }

  scroll(direction: 1 | -1): void {
    const choices = [null, ...this.mates()];
    const at = Math.max(0, choices.indexOf(this.pick));
    this.pick = choices[(at + direction + choices.length) % choices.length];
    this.pickedAt = performance.now();
  }

  key(state: "down" | "up" | "cancel"): void {
    if (state === "down") {
      this.pressedAt = performance.now();
      this.hurry = this.links.hurrying();
      return;
    }
    if (state === "up" && this.pressedAt !== null && !this.toggleIfHeld()) this.send();
    this.pressedAt = null;
  }

  /** Acts while the key is still down, and uses the press up so that letting go does nothing more. */
  private toggleIfHeld(): boolean {
    if (this.pressedAt === null || performance.now() - this.pressedAt < HOLD_MS) return false;
    this.pressedAt = null;
    const net = this.links.net();
    if (!net) return true;
    const ai = this.targets(net);
    net.setOrder(ai.some((id) => net.orderOf(id) === "follow") ? "hold" : "follow", this.pick);
    this.links.ordered(ai);
    this.pickedAt = performance.now();
    return true;
  }

  /** The AI teammates an order goes to now. */
  private targets(net: Connection): number[] {
    return (this.pick === null ? this.mates() : [this.pick]).filter((id) => net.latest?.s[id]?.[10] === 0);
  }

  /** Someone on their own has nobody to send. */
  private get alone(): boolean {
    return this.links.squad().length <= 1;
  }

  private send(): void {
    if (this.alone) return;
    const { station } = this;
    const at = station ? placeOf(station, this.around) : this.spot;
    if (!at) return;
    const net = this.links.net();
    if (!net) return;
    net.placeMark(at, this.pickFor(station), null, station, this.hurry);
    this.links.ordered(this.targets(net));
    this.pickedAt = this.sentAt = performance.now();
  }

  /** Add to the orders already given: the next seat for someone sent to a vehicle, or else which way to watch. */
  refine(): void {
    const net = this.links.net();
    if (!net) return;
    if (this.pick !== null) {
      const ride = this.seatOf(net, this.pick);
      if (ride) {
        const { on, seat } = ride;
        const next = this.openSeats(on).find((s) => s > seat) ?? this.openSeats(on)[0];
        const station: Station = { kind: "ride", on, seat: next };
        const at = placeOf(station, this.around);
        if (next === undefined || next === seat || !at) return;
        net.placeMark(at, this.pick, null, station, net.orderRow(this.pick)?.[10] === 1);
        this.links.ordered(this.targets(net));
        this.sentAt = performance.now();
        return;
      }
    }
    const { sight } = this;
    if (sight) net.setFacing(this.spotOn(sight) ?? pointAlong(sight.from, sight.dir, MARK_RANGE), this.pick);
  }

  /** The vehicle and seat this soldier was sent to, or sits in. */
  private seatOf(net: Connection, id: number): { on: number; seat: number } | null {
    const row = net.orderRow(id);
    if (!row || ORDERS[row[1]] !== "ride" || row[6] === null) return null;
    const on = row[6];
    const aboard = this.around.cars[on]?.seats.indexOf(id) ?? -1;
    return { on, seat: aboard >= 0 ? aboard : (row[7] ?? -1) };
  }

  /** Seats that are empty or that AI teammates can be moved from. */
  private openSeats(on: number): number[] {
    return (this.around.cars[on]?.seats ?? []).flatMap((id, seat) => (id === null || this.isMate(id) ? [seat] : []));
  }

  private isFriend(id: number): boolean {
    return this.links.net()?.roster[id]?.team === this.links.team();
  }

  private isMate(id: number): boolean {
    return this.isFriend(id) && this.links.net()?.latest?.s[id]?.[10] === 0;
  }

  /** What a tap would send them to. Seats are only chosen for one soldier at a time. */
  private get station(): Station | null {
    const { offer } = this;
    if (offer?.kind !== "ride") return offer;
    if (this.pick === null) return { kind: "ride", on: offer.on, seat: null };
    const net = this.links.net();
    const now = net && this.seatOf(net, this.pick);
    return { kind: "ride", on: offer.on, seat: now && now.on === offer.on && now.seat >= 0 ? now.seat : offer.seats[0] };
  }

  /** Killing a prisoner is always up to whoever holds them, whoever was picked. */
  private pickFor(station: Station | null): number | null {
    return station?.kind === "grab" && this.around.people[station.on]?.grip ? null : this.pick;
  }

  /** The vehicle this soldier is driving. */
  private drivenBy(id: number): number | undefined {
    const on = this.around.cars.findIndex((c) => c.seats[0] === id);
    return on < 0 ? undefined : on;
  }

  private pickName(): string {
    if (this.pick !== null) return this.links.name(this.pick);
    const others = this.links.net()?.roster.some((r) => r.team === this.links.team() && !this.links.squad().includes(r.id));
    return others ? "All squad" : "All team";
  }

  /** `sight` is the player's aim line, or null while they can't act. */
  update(camera: THREE.PerspectiveCamera, sight: Sight | null, states: SoldierState[], cars: CarState[]): void {
    const net = this.links.net();
    if (!net?.latest) return;
    this.around = { map: this.links.map, cars, guns: net.latest.k.guns, people: states, alarmed: new Set(net.alerts.filter((a) => MOODS[a[4]] === "watching").map((a) => a[0])) };
    if (this.pick !== null && !this.mates().includes(this.pick)) this.pick = null;
    if (!sight) this.pressedAt = null;
    this.toggleIfHeld();
    this.sight = sight;
    this.offer = sight && this.offerOn(sight);
    this.spot = sight && !this.offer ? this.spotOn(sight) : null;
    const text = this.alone ? "" : `Orders to: ${this.pickName()}${this.tapHint()}`;
    if (this.status.textContent !== text) this.status.textContent = text;

    const tags: Tag[] = [];
    if (this.selection || performance.now() - this.pickedAt < SHOW_MS) {
      for (const id of this.mates()) {
        const s = states[id];
        if (!s || (!this.selection && !this.isPicked(id))) continue;
        tags.push({ key: `s${id}`, at: { x: s.x, y: s.y + eyeHeight(s.stance) + 0.5, z: s.z }, names: [this.nameTag(id)] });
      }
    }

    const live = new Set<string>();
    const place: Place = (key, at, kind, names, { yaw, station, text = "Go here!", hint }) => {
      live.add(key);
      let pin = this.pins.get(key);
      if (!pin) {
        pin = new Pin(this.links.map);
        this.pins.set(key, pin);
        this.scene.add(pin.ring.group);
      }
      // A marker for one teammate takes their color. Shared ones keep the squad color.
      pin.show(at, camera.position, kind, yaw, station?.kind !== "ride", names.length === 1 ? names[0].color : undefined, this.selection ? RING_FROM_ABOVE : undefined);
      // From above, the circle and the line to it say enough.
      if (this.selection && !station && kind === "sent") return;
      const metres = Math.round(camera.position.distanceTo(pin.ring.group.position));
      tags.push({ key, at: { x: at.x, y: at.y + (station ? 1.75 : 0.35), z: at.z }, names, text: station ? instruction(station, this.around) : text, note: hint ?? `${metres} m`, kind });
    };
    for (const mark of net.marks) this.showMark(mark, net.you, place);
    this.drawPaths(net, states);
    for (const [key, pin] of this.pins) {
      if (live.has(key)) continue;
      this.scene.remove(pin.ring.group);
      this.pins.delete(key);
    }
    this.tags.show(tags, camera);
  }

  private tapHint(): string {
    const { station } = this;
    if (station) return `. F: ${instruction(station, this.around)}`;
    if (!this.spot) return "";
    return this.pick !== null && this.drivenBy(this.pick) !== undefined ? ". F: Drive here" : ". F: Go here";
  }

  /** What else can be set, right after sending someone. */
  private refineHint(station: Station | null, to: number[]): string | undefined {
    if (performance.now() - this.sentAt > HINT_MS || to.length === 0 || !to.every((id) => this.isPicked(id))) return undefined;
    if (station?.kind === "ride") return this.pick !== null && this.openSeats(station.on).length > 1 ? "B: another seat" : undefined;
    if (station?.kind === "grab" || station?.kind === "hide") return undefined;
    if (station) return lobs(station.on, this.around) ? "Fires at enemies the squad can see" : "B: watch where you point";
    return to.every((id) => this.drivenBy(id) !== undefined) ? undefined : "B: watch where you point";
  }

  private offerOn(sight: Sight): Offer | null {
    const reach = raycastWorld(this.links.map, sight.from, sight.dir, MARK_RANGE)?.t ?? MARK_RANGE;
    return offerInSight(sight, reach, this.around, this.links.mine(), (id) => this.isMate(id), (id) => !this.isFriend(id));
  }

  /** Where a teammate is on their way to first, going by their orders. */
  private destination(net: Connection, id: number): Vec3 | null {
    const row = net.orderRow(id);
    if (!row) return null;
    const [, kind, , x, z, , on, seat, y] = row;
    if (ORDERS[kind] === "go") return { x, y: y ?? standingHeight(this.links.map, x, z, Infinity), z };
    if (on === null) return null;
    const station = stationOf(ORDERS[kind], on, seat);
    if (!station) return null;
    return isManned(station, id, this.around) ? null : placeOf(station, this.around);
  }

  /** Lines from each teammate through the places they are going to. */
  private drawPaths(net: Connection, states: SoldierState[]): void {
    for (const id of this.mates()) {
      const s = states[id];
      if (!s || !this.isMate(id) || (!this.showAll && !this.selection && net.orderRow(id)?.[2] !== net.you)) continue;
      const { stops, drive } = this.planOf(id);
      if (stops.length === 0) continue;
      if (hasArrived(s, stops, drive)) continue;
      this.links.paths.draw(pathKey(id), s, stops, { color: this.links.color(id), drive });
    }
  }

  /** What an AI teammate is doing, by their orders and the changes just made to them. */
  planOf(id: number): Plan {
    const net = this.links.net();
    const row = net?.orderRow(id);
    const order = net?.orderOf(id) ?? "follow";
    const drive = this.drivenBy(id);
    const goal = net && this.destination(net, id);
    const stops = goal ? [goal, ...(row?.[9] ?? []).map(([x, y, z]) => ({ x, y, z }))] : [];
    // From the body on to where they will leave it.
    if (goal && row && order === "hide") stops.push({ x: row[3], y: row[8] ?? goal.y, z: row[4] });
    const fast = row?.[10] === 1;
    const draft = this.drafts.get(id);
    if (draft && !isRestOf(stops, draft.stops) && performance.now() < draft.until) {
      return { order: draft.stops.length > 0 ? "go" : "hold", stops: draft.stops, station: null, yaw: row?.[5] ?? null, fast: draft.fast, drive };
    }
    this.drafts.delete(id);
    const station = goal && row ? stationOf(order, row[6], row[7]) : null;
    return { order, stops, station, yaw: row?.[5] ?? null, fast, drive };
  }

  /** Send an AI teammate through these places. Without any, they stay where they are. A changed path keeps its pace. */
  setPath(id: number, stops: readonly Vec3[], fast = this.planOf(id).fast): void {
    const net = this.links.net();
    if (!net) return;
    if (stops.length > 0) net.setPath(id, stops, fast);
    else net.setOrder("hold", id);
    this.drafts.set(id, { stops, fast, until: performance.now() + DRAFT_MS });
    this.links.ordered([id]);
  }

  /** What teammates can be sent to along this line. */
  stationAt(sight: Sight): Station | null {
    const offer = this.offerOn(sight);
    return offer && (offer.kind === "ride" ? { kind: "ride", on: offer.on, seat: null } : offer);
  }

  /** What `sendTo` does there, in words. */
  describe(station: Station): string {
    return instruction(station, this.around);
  }

  /** Send these teammates to a gun, a vehicle or an enemy. Everyone together means that each finds something to do there. */
  sendTo(ids: readonly number[], station: Station, fast: boolean): void {
    const net = this.links.net();
    const at = placeOf(station, this.around);
    if (!net || !at || ids.length === 0) return;
    const { people } = this.around;
    const all = this.mates().filter((id) => this.isMate(id)).every((id) => ids.includes(id));
    const near = [...ids].sort((a, b) => distance2d(people[a], at) - distance2d(people[b], at));
    // Killing a prisoner is up to whoever holds them.
    const finish = station.kind === "grab" && people[station.on]?.grip !== 0;
    // No more than there are seats for, counting those who sit there already.
    const seats = station.kind === "ride" ? (this.around.cars[station.on]?.seats ?? []) : [];
    const aboard = near.filter((id) => seats.includes(id));
    const riders = [...aboard, ...near.filter((id) => !aboard.includes(id)).slice(0, seats.filter((id) => id === null).length)];
    const to = all || finish ? [null] : station.kind === "ride" ? riders : near.slice(0, 1);
    for (const id of to) net.placeMark(at, id, null, station, fast);
    this.links.ordered([...ids]);
  }

  /** The AI teammate at the wheel of the vehicle this one is a passenger in. */
  driverOf(id: number): number | null {
    const at = this.around.cars.find((c) => c.seats.indexOf(id) > 0)?.seats[0] ?? null;
    return at !== null && this.isMate(at) ? at : null;
  }

  /** Follow, hold or a direction to watch, for one teammate. */
  tell(id: number, what: "follow" | "hold" | { x: number; z: number }): void {
    const net = this.links.net();
    if (typeof what === "string") {
      this.drafts.delete(id);
      net?.setOrder(what, id);
      this.links.ordered([id]);
    } else net?.setFacing(what, id);
  }

  private nameTag(id: number): Name {
    return { text: this.links.name(id), color: this.links.color(id) };
  }

  private showMark(mark: Mark, you: number, place: Place): void {
    const own = mark.by === you;
    if (!own && !this.known.has(mark.id)) this.links.alert();
    this.known.add(mark.id);
    const { station } = mark;
    const at = station ? placeOf(station, this.around) : mark;
    if (!at || (station && mark.to.every((id) => isManned(station, id, this.around)))) return;
    const text = mark.to.length > 0 && mark.to.every((id) => this.drivenBy(id) !== undefined) ? "Drive here!" : undefined;
    const say = { yaw: mark.yaw, station, text, hint: own ? this.refineHint(station, mark.to) : undefined };
    if (own) {
      // Everyone it was sent to may have new orders by now, while other people can still see it.
      const names = mark.to.length > 0 ? mark.to.map((id) => this.nameTag(id)) : [{ text: "Players" }];
      place(`m${mark.id}`, at, "sent", names, say);
    } else {
      const from = this.links.net()?.players.find((p) => p.id === mark.by)?.name ?? "Teammate";
      place(`m${mark.id}`, at, "alert", [{ text: from }], say);
    }
  }

  private spotOn({ from, dir }: Sight): Vec3 | null {
    const hit = raycastWorld(this.links.map, from, dir, MARK_RANGE);
    if (!hit) return null;
    // On a wall, mark the ground in front of it.
    const p = pointAlong(from, dir, hit.kind === "ground" ? hit.t : Math.max(0, hit.t - 0.6));
    return { x: p.x, y: standingHeight(this.links.map, p.x, p.z, p.y), z: p.z };
  }
}

/** The gun, vehicle, enemy or body an order is about. */
function stationOf(order: Order, on: number | null, seat: number | null): Station | null {
  if (on === null || order === "go" || order === "follow" || order === "hold") return null;
  return order === "ride" ? { kind: order, on, seat } : { kind: order, on };
}

/** Whether someone is at the only place they still had to go to. */
export const hasArrived = (at: { x: number; z: number }, stops: readonly Vec3[], drive?: number): boolean =>
  stops.length === 1 && distance2d(at, stops[0]) < (drive === undefined ? ARRIVED : PARKED_WITHIN);

/** Which line on the ground is this teammate's. */
export const pathKey = (id: number) => `mate${id}`;

/** Whether `rest` is what remains of a path once some of its places are passed. */
export function isRestOf(rest: readonly Vec3[], path: readonly Vec3[]): boolean {
  const passed = path.length - rest.length;
  if (passed < 0 || (rest.length === 0 && path.length > 0)) return false;
  return rest.every((p, i) => distance2d(p, path[passed + i]) < 0.05);
}

type Kind = "sent" | "alert";
interface Say {
  yaw: number | null;
  station: Station | null;
  text?: string;
  hint?: string;
}
type Place = (key: string, at: Vec3, kind: Kind, names: Name[], say: Say) => void;

interface Name {
  text: string;
  color?: string;
}

class Pin {
  private static readonly colors = { sent: "#74e0a4", alert: "#e8c530" };
  private readonly material = markPaint();
  readonly ring: SpotRing;

  constructor(map: GameMap) {
    this.ring = new SpotRing(map, this.material);
  }

  show(p: Vec3, eye: THREE.Vector3, kind: Kind, yaw: number | null, onGround: boolean, color: string = Pin.colors[kind], most?: number): void {
    this.material.color.set(color);
    this.ring.group.visible = onGround;
    this.ring.show(p, eye, yaw, true, most);
  }
}

interface Tag {
  key: string;
  at: Vec3;
  names: Name[];
  text?: string;
  note?: string;
  kind?: Kind;
}

interface TagNode {
  root: HTMLElement;
  /** What it says now, so the page is only touched when that changes. */
  content: string;
  width: number;
  height: number;
}

/** Text labels pinned to places in the world. Markers never cover each other's labels. */
class TagLayer {
  private readonly nodes = new Map<string, TagNode>();
  private readonly panel = document.getElementById("command-side")!;

  constructor(private readonly root: HTMLElement) {}

  show(tags: Tag[], camera?: THREE.PerspectiveCamera): void {
    const live = new Set<string>();
    const taken: LabelBox[] = [];
    const panel = this.panel.getBoundingClientRect(); // All zero while closed.
    for (const tag of tags) {
      const p = new THREE.Vector3(tag.at.x, tag.at.y, tag.at.z).project(camera!);
      if (p.z > 1) continue;
      live.add(tag.key);
      let node = this.nodes.get(tag.key);
      if (!node) {
        const root = document.createElement("div");
        root.className = `tag${tag.kind ? " mark" : ""}${tag.kind === "alert" ? " alert" : ""}`;
        this.root.append(root);
        this.nodes.set(tag.key, (node = { root, content: "", width: 0, height: 0 }));
      }
      this.write(node, tag);
      const x = Math.min(innerWidth - 50, Math.max(50, ((p.x + 1) / 2) * innerWidth));
      let y = Math.min(innerHeight - 20, Math.max(56, ((1 - p.y) / 2) * innerHeight));
      if (tag.kind) {
        const box = { x, y, w: node.width, h: node.height };
        box.y = stackLabel(box, taken);
        taken.push(box);
        y = box.y;
      }
      const covered = panel.width > 0 && x + node.width / 2 > panel.left && y > panel.top;
      node.root.style.visibility = covered ? "hidden" : ""; // Still measurable, unlike `hidden`.
      node.root.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
    }
    for (const [key, node] of this.nodes) {
      if (live.has(key)) continue;
      node.root.remove();
      this.nodes.delete(key);
    }
  }

  private write(node: TagNode, { names, text, note }: Tag): void {
    const content = JSON.stringify([names, text, note]);
    if (node.content === content) return;
    node.content = content;
    const who = document.createElement("b");
    names.forEach((name, i) => {
      const span = document.createElement("span");
      span.textContent = name.text;
      if (name.color) span.style.color = name.color;
      who.append(i > 0 ? ", " : "", span);
    });
    node.root.replaceChildren(who);
    // The arrow points at the pin in the same color.
    node.root.style.color = names.length === 1 ? (names[0].color ?? "") : "";
    if (text) node.root.append(line("span", text));
    if (note) node.root.append(line("small", note));
    node.width = node.root.offsetWidth;
    node.height = node.root.offsetHeight;
  }
}

function line(tag: "span" | "small", text: string): HTMLElement {
  const e = document.createElement(tag);
  e.textContent = text;
  return e;
}
