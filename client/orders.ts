import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { type GameMap, raycastWorld, standingHeight } from "../shared/map";
import { distance2d, pointAlong, type Vec3 } from "../shared/math";
import { type Mark, ORDERS, type Station } from "../shared/protocol";
import { eyeHeight, Life } from "../shared/soldier";
import type { GroundPaths } from "./ground-paths";
import type { Connection } from "./net";
import type { SoldierState } from "./soldier-view";
import { instruction, isManned, lobs, type Offer, offerInSight, placeOf, type Surroundings } from "./stations";
import type { CarState } from "./vehicle-view";

/** Shorter presses toggle follow and hold. Longer ones place a marker. */
const HOLD_MS = 220;
const MARK_RANGE = 160;
/** How long the highlight stays over teammates after scrolling. */
const SHOW_MS = 2500;
/** A line to somewhere this close says nothing new. */
const ARRIVED = 2.5;
const PARKED_WITHIN = 5;

/** One color per place in the squad, shared by names, markers and squad cards. */
const MATE_COLORS = ["#6ec6ff", "#ff9ac1", "#c9a2ff", "#f2f5f7"];
export const mateColor = (id: number) => MATE_COLORS[id % MATE_COLORS.length];

interface Links {
  map: GameMap;
  net(): Connection | null;
  mine(): number | null;
  team(): 0 | 1;
  name(id: number): string;
  alert(): void;
  paths: GroundPaths;
}

/** Choosing who gets orders, and placing and drawing "Go here!" markers. */
export class SquadOrders {
  /** One soldier, or null for the whole team. */
  private pick: number | null = null;
  private pressedAt: number | null = null;
  private pickedAt = -Infinity;
  private aim: Vec3 | null = null;
  /** The spot once it is clicked down. From then on the mouse picks which way to watch. */
  private spot: Vec3 | null = null;
  private facing: number | null = null;
  /** The gun or vehicle under the reticle, or the gun that was clicked. */
  private offer: Offer | null = null;
  /** How often the player clicked through the seats of the vehicle they point at. */
  private seatPick = { car: -1, clicks: 0 };
  private around: Surroundings = { cars: [], guns: [] };
  private readonly pins = new Map<string, Pin>();
  private readonly known = new Set<number>();
  private readonly tags = new TagLayer(document.getElementById("tags")!);
  private readonly status = document.getElementById("orders")!;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly links: Links,
  ) {}

  reset(): void {
    this.pick = null;
    this.pressedAt = null;
    this.known.clear();
    for (const pin of this.pins.values()) this.scene.remove(pin.group);
    this.pins.clear();
    this.tags.show([]);
  }

  private mates(): number[] {
    const net = this.links.net();
    const mine = this.links.mine();
    if (!net?.latest) return [];
    return net.latest.s
      .filter((r) => net.roster[r[0]]?.team === this.links.team() && r[0] !== mine && r[7] !== Life.Dead)
      .map((r) => r[0]);
  }

  isPicked(id: number): boolean {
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
      this.spot = null;
      this.offer = null;
      this.seatPick = { car: -1, clicks: 0 };
      return;
    }
    const net = this.links.net();
    const held = this.marking;
    const pressed = this.pressedAt !== null;
    this.pressedAt = null;
    if (state === "cancel" || !pressed || !net) return;
    if (held) {
      if (this.aim) net.placeMark(this.aim, this.pick, this.facing, this.station);
      return;
    }
    const targets = this.pick === null ? this.mates() : [this.pick];
    const ai = targets.filter((id) => net.latest?.s[id]?.[10] === 0);
    net.setOrder(ai.some((id) => net.orderOf(id) === "follow") ? "hold" : "follow", this.pick);
    this.pickedAt = performance.now();
  }

  /** Fix the spot and go on to choose the direction, or pick the spot up again. On a vehicle, go to the next seat. */
  click(): boolean {
    if (this.pressedAt === null) return false;
    if (this.offer?.kind === "ride") {
      this.seatPick.clicks++;
      return true;
    }
    // Nobody watches from behind a mortar.
    if (this.offer && lobs(this.offer.on, this.around)) return true;
    this.spot = this.spot ? null : this.aim;
    return true;
  }

  private get marking(): boolean {
    return this.pressedAt !== null && performance.now() - this.pressedAt >= HOLD_MS;
  }

  /** What the marker being placed is on. Seats are only chosen for one soldier at a time. */
  private get station(): Station | null {
    const { offer } = this;
    if (offer?.kind !== "ride") return offer;
    return { kind: "ride", on: offer.on, seat: this.pick === null ? null : offer.seats[this.seatPick.clicks % offer.seats.length] };
  }

  /** The vehicle this soldier is driving. */
  private drivenBy(id: number): number | undefined {
    const on = this.around.cars.findIndex((c) => c.seats[0] === id);
    return on < 0 ? undefined : on;
  }

  private pickName(): string {
    return this.pick === null ? "All team" : this.links.name(this.pick);
  }

  /** `sight` is the player's aim line, or null while they can't act. */
  update(camera: THREE.PerspectiveCamera, sight: { from: Vec3; dir: Vec3 } | null, states: SoldierState[], cars: CarState[]): void {
    const net = this.links.net();
    if (!net?.latest) return;
    this.around = { cars, guns: net.latest.k.guns };
    if (this.pick !== null && !this.mates().includes(this.pick)) this.pick = null;
    if (!sight) this.pressedAt = null;
    if (!this.spot) this.offer = sight && this.marking ? this.offerOn(sight) : null;
    if (this.offer?.kind === "ride" && this.offer.on !== this.seatPick.car) this.seatPick = { car: this.offer.on, clicks: 0 };
    this.aim = sight && this.marking ? (this.spot ?? (this.station ? placeOf(this.station, this.around) : this.spotOn(sight))) : null;
    this.facing = this.spot && sight ? this.facingFrom(this.spot, sight) : null;
    const text = `Orders to: ${this.pickName()}`;
    if (this.status.textContent !== text) this.status.textContent = text;

    const tags: Tag[] = [];
    if (this.marking || performance.now() - this.pickedAt < SHOW_MS) {
      for (const id of this.mates()) {
        const s = states[id];
        if (!s || !this.isPicked(id)) continue;
        tags.push({ key: `s${id}`, at: { x: s.x, y: s.y + eyeHeight(s.stance) + 0.5, z: s.z }, names: [this.nameTag(id)] });
      }
    }

    const live = new Set<string>();
    const place: Place = (key, at, kind, names, { yaw, station, text = "Go here!", hint }) => {
      live.add(key);
      let pin = this.pins.get(key);
      if (!pin) {
        pin = new Pin();
        this.pins.set(key, pin);
        this.scene.add(pin.group);
      }
      // A marker for one teammate takes their color. Shared ones keep the squad color.
      pin.show(at, kind, yaw, station?.kind !== "ride", names.length === 1 ? names[0].color : undefined);
      const metres = Math.round(camera.position.distanceTo(pin.group.position));
      tags.push({ key, at: { x: at.x, y: at.y + 1.75, z: at.z }, names, text: station ? instruction(station, this.around) : text, note: hint ?? `${metres} m`, kind });
    };
    if (this.aim) {
      const names = [this.pick === null ? { text: "All team" } : this.nameTag(this.pick)];
      const drives = this.pick !== null && this.drivenBy(this.pick) !== undefined;
      const { station } = this;
      const text = drives ? "Drive here!" : undefined;
      place("draft", this.aim, "draft", names, { yaw: drives ? null : this.facing, station, text, hint: this.hint(drives) });
    }
    for (const mark of net.marks) this.showMark(mark, net.you, place);
    this.drawPaths(net, states);
    for (const [key, pin] of this.pins) {
      if (live.has(key)) continue;
      this.scene.remove(pin.group);
      this.pins.delete(key);
    }
    this.tags.show(tags, camera);
  }

  private hint(drives: boolean): string | undefined {
    if (this.offer?.kind === "ride") {
      if (this.pick !== null) return this.offer.seats.length > 1 ? "Click for another seat" : undefined;
      const free = this.around.cars[this.offer.on].seats.filter((id) => id === null).length;
      return `${free} free ${free === 1 ? "seat" : "seats"}`;
    }
    if (drives) return undefined;
    if (this.offer && lobs(this.offer.on, this.around)) return "Fires at enemies the squad can see";
    if (!this.spot) return "Click to set which way to watch";
    return this.facing === null ? "Point where to watch" : "Watch this way";
  }

  private offerOn(sight: { from: Vec3; dir: Vec3 }): Offer | null {
    const net = this.links.net()!;
    const reach = raycastWorld(this.links.map, sight.from, sight.dir, MARK_RANGE)?.t ?? MARK_RANGE;
    const friend = (id: number) => net.roster[id]?.team === this.links.team();
    return offerInSight(sight, reach, this.around, this.links.mine(), (id) => friend(id) && net.latest!.s[id][10] === 0, (id) => !friend(id));
  }

  /** Where a teammate is on their way to, going by the marker being placed or else by their orders. */
  private destination(net: Connection, id: number): { at: { x: number; z: number }; draft: boolean } | null {
    // For a whole team the server decides who takes which seat or gun.
    if (this.aim && this.isPicked(id) && (this.pick !== null || !this.offer)) return { at: this.aim, draft: true };
    const row = net.orderRow(id);
    if (!row || row[2] !== net.you) return null;
    const [, kind, , x, z, , on, seat] = row;
    if (ORDERS[kind] === "go") return { at: { x, z }, draft: false };
    if (on === null) return null;
    const station: Station = ORDERS[kind] === "man" ? { kind: "man", on } : { kind: "ride", on, seat };
    const at = isManned(station, id, this.around) ? null : placeOf(station, this.around);
    return at && { at, draft: false };
  }

  /** Lines from each teammate to where they are going, and to where the new marker would send them. */
  private drawPaths(net: Connection, states: SoldierState[]): void {
    for (const id of this.mates()) {
      const s = states[id];
      if (!s || net.latest?.s[id]?.[10] !== 0) continue;
      const to = this.destination(net, id);
      const drive = this.drivenBy(id);
      if (!to || distance2d(s, to.at) < (drive === undefined ? ARRIVED : PARKED_WITHIN)) continue;
      // Passengers go where their driver goes.
      const car = this.around.cars.find((c) => c.seats.includes(id));
      if (car && drive === undefined && to.draft && this.pick === null && car.seats[0] !== null) continue;
      this.links.paths.draw(`mate${id}`, s, to.at, { color: mateColor(id), drive, faint: to.draft });
    }
  }

  /** From the spot toward whatever is under the reticle. */
  private facingFrom(spot: Vec3, sight: { from: Vec3; dir: Vec3 }): number | null {
    const to = this.spotOn(sight) ?? pointAlong(sight.from, sight.dir, MARK_RANGE);
    return distance2d(spot, to) < 0.7 ? null : Math.atan2(spot.x - to.x, spot.z - to.z);
  }

  private nameTag(id: number): Name {
    return { text: this.links.name(id), color: mateColor(id) };
  }

  private showMark(mark: Mark, you: number, place: Place): void {
    const own = mark.by === you;
    if (!own && !this.known.has(mark.id)) this.links.alert();
    this.known.add(mark.id);
    const { station } = mark;
    const at = station ? placeOf(station, this.around) : mark;
    if (!at || (station && mark.to.every((id) => isManned(station, id, this.around)))) return;
    const text = mark.to.length > 0 && mark.to.every((id) => this.drivenBy(id) !== undefined) ? "Drive here!" : undefined;
    const say = { yaw: mark.yaw, station, text };
    if (own) {
      // Everyone it was sent to may have new orders by now, while other people can still see it.
      const names = mark.to.length > 0 ? mark.to.map((id) => this.nameTag(id)) : [{ text: "Players" }];
      place(`m${mark.id}`, at, "sent", names, say);
    } else {
      const from = this.links.net()?.players.find((p) => p.id === mark.by)?.name ?? "Teammate";
      place(`m${mark.id}`, at, "alert", [{ text: from }], say);
    }
  }

  private spotOn({ from, dir }: { from: Vec3; dir: Vec3 }): Vec3 | null {
    const hit = raycastWorld(this.links.map, from, dir, MARK_RANGE);
    if (!hit) return null;
    // On a wall, mark the ground in front of it.
    const p = pointAlong(from, dir, hit.kind === "ground" ? hit.t : Math.max(0, hit.t - 0.6));
    return { x: p.x, y: standingHeight(this.links.map, p.x, p.z, p.y), z: p.z };
  }
}

type Kind = "draft" | "sent" | "alert";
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

/** An arrow at chest height, solid so that it reads from any side. */
function arrow(): THREE.BufferGeometry {
  const shaft = new THREE.CylinderGeometry(0.05, 0.05, 0.9, 6).translate(0, 0.45, 0);
  const point = new THREE.ConeGeometry(0.19, 0.5, 8).translate(0, 1.15, 0);
  return mergeGeometries([shaft, point]).rotateX(-Math.PI / 2).translate(0, 1.05, 0);
}

class Pin {
  private static readonly ring = new THREE.RingGeometry(0.5, 0.64, 28).rotateX(-Math.PI / 2);
  private static readonly pole = new THREE.CylinderGeometry(0.025, 0.025, 1.6, 5).translate(0, 0.8, 0);
  private static readonly pointer = arrow();
  private static readonly colors = { draft: "#74e0a4", sent: "#74e0a4", alert: "#e8c530" };
  readonly group = new THREE.Group();

  private readonly material = new THREE.MeshBasicMaterial({
    transparent: true,
    side: THREE.DoubleSide,
    fog: false,
    // Slopes would otherwise swallow part of the ring.
    polygonOffset: true,
    polygonOffsetFactor: -8,
    polygonOffsetUnits: -8,
  });

  /** Points along -Z at rest, like a soldier. */
  private readonly arrow = new THREE.Mesh(Pin.pointer, this.material);

  private readonly ring = new THREE.Mesh(Pin.ring, this.material);

  constructor() {
    this.group.add(this.ring, new THREE.Mesh(Pin.pole, this.material), this.arrow);
  }

  show(p: Vec3, kind: Kind, yaw: number | null, onGround: boolean, color: string = Pin.colors[kind]): void {
    this.material.color.set(color);
    this.ring.visible = onGround;
    this.arrow.visible = yaw !== null;
    this.arrow.rotation.y = yaw ?? 0;
    this.material.opacity = kind === "draft" ? 0.55 : 0.95;
    this.group.position.set(p.x, p.y + 0.06, p.z);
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

  constructor(private readonly root: HTMLElement) {}

  show(tags: Tag[], camera?: THREE.PerspectiveCamera): void {
    const live = new Set<string>();
    const taken: { x: number; y: number; w: number; h: number }[] = [];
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
        const clash = () => taken.find((o) => Math.abs(o.x - x) < (o.w + box.w) / 2 && box.y > o.y - o.h && o.y > box.y - box.h);
        // Stack upwards, or downwards from the pin when that would leave the screen.
        for (let hit = clash(); hit; hit = clash()) box.y = hit.y - hit.h;
        if (box.y - box.h < 0) {
          box.y = y;
          for (let hit = clash(); hit; hit = clash()) box.y = hit.y + box.h;
        }
        taken.push(box);
        y = box.y;
      }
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
