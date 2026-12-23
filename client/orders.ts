import * as THREE from "three";
import { type GameMap, raycastWorld, standingHeight } from "../shared/map";
import { pointAlong, type Vec3 } from "../shared/math";
import type { Mark } from "../shared/protocol";
import { eyeHeight, Life } from "../shared/soldier";
import type { Connection } from "./net";
import type { SoldierState } from "./soldier-view";

/** Shorter presses toggle follow and hold. Longer ones place a marker. */
const HOLD_MS = 220;
const MARK_RANGE = 160;
/** How long the highlight stays over teammates after scrolling. */
const SHOW_MS = 2500;

interface Links {
  map: GameMap;
  net(): Connection | null;
  mine(): number | null;
  team(): 0 | 1;
  name(id: number): string;
  alert(): void;
}

/** Choosing who gets orders, and placing and drawing "Go here!" markers. */
export class SquadOrders {
  /** One soldier, or null for the whole team. */
  private pick: number | null = null;
  private pressedAt: number | null = null;
  private pickedAt = -Infinity;
  private aim: Vec3 | null = null;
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
      return;
    }
    const net = this.links.net();
    const held = this.marking;
    const pressed = this.pressedAt !== null;
    this.pressedAt = null;
    if (state === "cancel" || !pressed || !net) return;
    if (held) {
      if (this.aim) net.placeMark(this.aim, this.pick);
      return;
    }
    const targets = this.pick === null ? this.mates() : [this.pick];
    const ai = targets.filter((id) => net.latest?.s[id]?.[10] === 0);
    net.setOrder(ai.some((id) => net.orderOf(id) === "follow") ? "hold" : "follow", this.pick);
    this.pickedAt = performance.now();
  }

  private get marking(): boolean {
    return this.pressedAt !== null && performance.now() - this.pressedAt >= HOLD_MS;
  }

  private pickName(): string {
    return this.pick === null ? "All team" : this.links.name(this.pick);
  }

  /** `sight` is the player's aim line, or null while they can't act. */
  update(camera: THREE.PerspectiveCamera, sight: { from: Vec3; dir: Vec3 } | null, states: SoldierState[]): void {
    const net = this.links.net();
    if (!net?.latest) return;
    if (this.pick !== null && !this.mates().includes(this.pick)) this.pick = null;
    if (!sight) this.pressedAt = null;
    this.aim = sight && this.marking ? this.spotOn(sight) : null;
    const text = `Orders to: ${this.pickName()}`;
    if (this.status.textContent !== text) this.status.textContent = text;

    const tags: Tag[] = [];
    if (this.marking || performance.now() - this.pickedAt < SHOW_MS) {
      for (const id of this.mates()) {
        const s = states[id];
        if (!s || !this.isPicked(id)) continue;
        tags.push({ key: `s${id}`, at: { x: s.x, y: s.y + eyeHeight(s.stance) + 0.5, z: s.z }, text: this.links.name(id) });
      }
    }

    const live = new Set<string>();
    const place = (key: string, at: Vec3, kind: "draft" | "sent" | "alert", note: string) => {
      live.add(key);
      let pin = this.pins.get(key);
      if (!pin) {
        pin = new Pin(kind);
        this.pins.set(key, pin);
        this.scene.add(pin.group);
      }
      pin.moveTo(at);
      const metres = Math.round(camera.position.distanceTo(pin.group.position));
      tags.push({ key, at: { x: at.x, y: at.y + 1.75, z: at.z }, text: "Go here!", note: `${note}, ${metres} m`, kind });
    };
    if (this.aim) place("draft", this.aim, "draft", this.pickName());
    for (const mark of net.marks) this.showMark(mark, net.you, place);
    for (const [key, pin] of this.pins) {
      if (live.has(key)) continue;
      this.scene.remove(pin.group);
      this.pins.delete(key);
    }
    this.tags.show(tags, camera);
  }

  private showMark(
    mark: Mark,
    you: number,
    place: (key: string, at: Vec3, kind: "sent" | "alert", note: string) => void,
  ): void {
    const own = mark.by === you;
    if (!own && !this.known.has(mark.id)) this.links.alert();
    this.known.add(mark.id);
    const from = this.links.net()?.players.find((p) => p.id === mark.by)?.name ?? "Teammate";
    place(`m${mark.id}`, mark, own ? "sent" : "alert", own ? (mark.to === null ? "All team" : this.links.name(mark.to)) : from);
  }

  private spotOn({ from, dir }: { from: Vec3; dir: Vec3 }): Vec3 | null {
    const hit = raycastWorld(this.links.map, from, dir, MARK_RANGE);
    if (!hit) return null;
    // On a wall, mark the ground in front of it.
    const p = pointAlong(from, dir, hit.kind === "ground" ? hit.t : Math.max(0, hit.t - 0.6));
    return { x: p.x, y: standingHeight(this.links.map, p.x, p.z, p.y), z: p.z };
  }
}

class Pin {
  private static readonly ring = new THREE.RingGeometry(0.5, 0.64, 28).rotateX(-Math.PI / 2);
  private static readonly pole = new THREE.CylinderGeometry(0.025, 0.025, 1.6, 5).translate(0, 0.8, 0);
  private static readonly colors = { draft: 0x74e0a4, sent: 0x74e0a4, alert: 0xe8c530 };
  readonly group = new THREE.Group();

  constructor(kind: "draft" | "sent" | "alert") {
    const material = new THREE.MeshBasicMaterial({
      color: Pin.colors[kind],
      transparent: true,
      opacity: kind === "draft" ? 0.55 : 0.95,
      side: THREE.DoubleSide,
      fog: false,
      // Slopes would otherwise swallow part of the ring.
      polygonOffset: true,
      polygonOffsetFactor: -8,
      polygonOffsetUnits: -8,
    });
    this.group.add(new THREE.Mesh(Pin.ring, material), new THREE.Mesh(Pin.pole, material));
  }

  moveTo(p: Vec3): void {
    this.group.position.set(p.x, p.y + 0.06, p.z);
  }
}

interface Tag {
  key: string;
  at: Vec3;
  text: string;
  note?: string;
  kind?: string;
}

/** Text labels pinned to places in the world. */
class TagLayer {
  private readonly nodes = new Map<string, { root: HTMLElement; text: Text; note: HTMLElement }>();

  constructor(private readonly root: HTMLElement) {}

  show(tags: Tag[], camera?: THREE.PerspectiveCamera): void {
    const live = new Set<string>();
    for (const tag of tags) {
      const p = new THREE.Vector3(tag.at.x, tag.at.y, tag.at.z).project(camera!);
      if (p.z > 1) continue;
      live.add(tag.key);
      let node = this.nodes.get(tag.key);
      if (!node) {
        const root = document.createElement("div");
        const text = document.createTextNode("");
        const note = document.createElement("small");
        root.append(text, note);
        root.className = `tag${tag.kind ? " mark" : ""}${tag.kind === "alert" ? " alert" : ""}`;
        this.root.append(root);
        this.nodes.set(tag.key, (node = { root, text, note }));
      }
      if (node.text.data !== tag.text) node.text.data = tag.text;
      if (node.note.textContent !== (tag.note ?? "")) node.note.textContent = tag.note ?? "";
      const x = Math.min(innerWidth - 50, Math.max(50, ((p.x + 1) / 2) * innerWidth));
      const y = Math.min(innerHeight - 20, Math.max(56, ((1 - p.y) / 2) * innerHeight));
      node.root.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
    }
    for (const [key, node] of this.nodes) {
      if (live.has(key)) continue;
      node.root.remove();
      this.nodes.delete(key);
    }
  }
}
