import * as THREE from "three";
import { type GameMap, raycastWorld } from "../shared/map";
import { angleDelta, headingTo, type Vec3 } from "../shared/math";
import { isTargetOf, TARGET_KINDS, type TargetKind, type TargetRow, type Team } from "../shared/protocol";
import { Button, eyeHeight, has, Life } from "../shared/soldier";
import { make } from "./dom";
import type { Connection } from "./net";
import type { SoldierState } from "./soldier-view";
import { missBy } from "./stations";

/** A longer press marks an enemy to be killed on command. */
const HOLD_MS = 300;
/** Enemies further away than this can't be marked. */
const RANGE = 250;
/** Pointing this far beside an enemy still means them, in metres. */
const AROUND = 0.9;
/** Teammates who aim this close to a target in view are ready, in radians. */
const ON_TARGET = 0.05;
/** Seconds between two "enemy spotted" in the list of events. */
const CALL_PAUSE = 2.5;

interface Sight {
  from: Vec3;
  dir: Vec3;
}

interface Links {
  net(): Connection | null;
  team(): Team;
  squad(): number;
  /** Where the player points, or null while they can't. */
  sight(): Sight | null;
  /** The teammates who get orders now, or null for all of them. */
  audience(): number[] | null;
  /** An enemy the player can see now. */
  isFoe(id: number): boolean;
  name(id: number): string;
  color(id: number): string;
  mine(): number | null;
  tell(text: string): void;
  click(): void;
  /** These AI teammates just got an order. */
  ordered(ids: number[]): void;
}

interface Sign {
  root: HTMLElement;
  label: HTMLElement;
  /** What it says now, so the page is only touched when that changes. */
  content: string;
}

/** One marked enemy, for the views that draw it. */
export interface MarkedEnemy {
  id: number;
  kind: TargetKind;
  at: Vec3;
}

/** Marking enemies for the squad, the go code, and the marks on screen. */
export class TargetMarks {
  private pressed: { on: number; at: number } | null = null;
  private states: readonly SoldierState[] = [];
  private readonly signs = new Map<number, Sign>();
  private known = new Set<number>();
  private quietUntil = 0;
  private readonly layer = document.getElementById("targets")!;
  private readonly code = document.getElementById("go-code")!;

  constructor(
    private readonly map: GameMap,
    private readonly links: Links,
  ) {}

  reset(): void {
    this.pressed = null;
    this.known.clear();
    this.signs.clear();
    this.layer.replaceChildren();
    this.code.textContent = "";
  }

  /** The key to mark went down or up. Let go soon, it steps from spotted to monitored to nothing. */
  key(state: "down" | "up" | "cancel"): void {
    if (state === "down") {
      const on = this.pointedAt();
      this.pressed = on === null ? null : { on, at: performance.now() };
      if (on === null) this.links.tell("Point at an enemy to mark them");
      return;
    }
    const { pressed } = this;
    this.pressed = null;
    if (state === "cancel" || !pressed) return;
    const now = this.kindOf(pressed.on);
    this.send(pressed.on, now === null ? "spotted" : now === "spotted" ? "monitor" : null);
  }

  go(): void {
    const ready = this.waiting();
    if (ready.length === 0) return;
    this.links.net()?.giveGoCode();
    this.links.ordered(ready.flatMap((r) => r[11]));
  }

  /** Marked enemies, where they are or were last seen. */
  get list(): MarkedEnemy[] {
    return this.rows().map((r) => ({ id: r[0], kind: TARGET_KINDS[r[1]], at: this.placeOf(r) }));
  }

  private rows(): TargetRow[] {
    const net = this.links.net();
    if (!net?.latest || net.phase !== "playing") return [];
    const own = { team: this.links.team(), squad: this.links.squad() };
    return net.latest.targets.filter((r) => isTargetOf(r, own));
  }

  /** Targets of ours that teammates wait for the go code with. */
  private waiting(): TargetRow[] {
    const you = this.links.net()?.you;
    return this.rows().filter((r) => TARGET_KINDS[r[1]] === "kill" && r[4] === you && !r[10] && r[11].length > 0);
  }

  private kindOf(on: number): TargetKind | null {
    const row = this.rows().find((r) => r[0] === on);
    return row ? TARGET_KINDS[row[1]] : null;
  }

  private send(on: number, kind: TargetKind | null): void {
    const net = this.links.net();
    if (!net) return;
    const among = this.links.audience();
    net.markTarget(on, kind, among?.length ? among : null);
    this.links.click();
  }

  /** The enemy under the reticle or pointer. A mark where someone was last seen counts too, to take it away. */
  private pointedAt(): number | null {
    const sight = this.links.sight();
    if (!sight) return null;
    const reach = (raycastWorld(this.map, sight.from, sight.dir, RANGE)?.t ?? RANGE) + 1.5;
    let best: number | null = null;
    let bestMiss = AROUND;
    const consider = (id: number, at: Vec3, far: number) => {
      const miss = missBy(sight.from, sight.dir, far, { x: at.x, y: at.y + 1, z: at.z });
      if (miss < bestMiss) [best, bestMiss] = [id, miss];
    };
    this.states.forEach((s, id) => {
      if (this.links.isFoe(id) && !s.hidden && s.life === Life.Active && s.grip === 0) consider(id, s, reach);
    });
    for (const r of this.rows()) consider(r[0], this.placeOf(r), RANGE);
    return best;
  }

  /** Smoothly along with whoever is in view, and otherwise where the server last knew them. */
  private placeOf(row: TargetRow): Vec3 {
    const s = this.states[row[0]];
    return row[9] === 0 && s && !s.hidden ? { x: s.x, y: s.y, z: s.z } : { x: row[6], y: row[7], z: row[8] };
  }

  update(camera: THREE.PerspectiveCamera, states: readonly SoldierState[]): void {
    this.states = states;
    if (this.pressed && performance.now() - this.pressed.at >= HOLD_MS) {
      const { on } = this.pressed;
      this.pressed = null;
      this.sendKill(on);
    }
    const rows = this.rows();
    this.announce(rows);
    for (const row of rows) this.draw(camera, row);
    for (const [id, sign] of this.signs) {
      if (rows.some((r) => r[0] === id)) continue;
      sign.root.remove();
      this.signs.delete(id);
    }
    const waiting = this.waiting();
    const ready = waiting.filter((r) => r[11].some((id) => this.isReady(id, r))).length;
    const text = waiting.length === 0 ? "" : `J: go code (${ready} of ${waiting.length} ready)`;
    if (this.code.textContent !== text) this.code.textContent = text;
  }

  /** Again on the same enemy it takes the mark away, unless one more teammate was picked for them. */
  private sendKill(on: number): void {
    const row = this.rows().find((r) => r[0] === on);
    const audience = this.links.audience();
    const more = audience?.length === 1 && !row?.[11].includes(audience[0]);
    const kill = !row || TARGET_KINDS[row[1]] !== "kill" || more;
    this.send(on, kill ? "kill" : null);
    if (kill) this.links.ordered(audience ?? []);
  }

  private announce(rows: readonly TargetRow[]): void {
    const now = performance.now() / 1000;
    for (const [on, , , , owner, caller] of rows) {
      if (this.known.has(on) || caller === null || caller === this.links.mine() || now < this.quietUntil) continue;
      this.quietUntil = now + CALL_PAUSE;
      this.links.tell(`${this.links.name(caller)}: ${owner === 0 ? "enemy spotted" : "enemy marked"}`);
    }
    this.known = new Set(rows.map((r) => r[0]));
  }

  private isReady(id: number, row: TargetRow): boolean {
    const s = this.states[id];
    return s !== undefined && row[9] === 0 && has(s.buttons, Button.Aim) && Math.abs(angleDelta(s.yaw, headingTo(s, this.placeOf(row)))) < ON_TARGET;
  }

  private draw(camera: THREE.PerspectiveCamera, row: TargetRow): void {
    const [on, kindAt, , , , , , , , unseen, go, to] = row;
    const kind = TARGET_KINDS[kindAt];
    let sign = this.signs.get(on);
    if (!sign) {
      const label = make("span", "");
      const root = make("div", "", label, make("i", ""));
      this.layer.append(root);
      this.signs.set(on, (sign = { root, label, content: "" }));
    }
    const at = this.placeOf(row);
    const height = unseen === 0 && this.states[on] ? eyeHeight(this.states[on].stance) : 1.6;
    const p = new THREE.Vector3(at.x, at.y + height + 0.4, at.z).project(camera);
    sign.root.hidden = p.z > 1 || Math.abs(p.x) > 1 || Math.abs(p.y) > 1;
    if (sign.root.hidden) return;
    const x = ((p.x + 1) / 2) * innerWidth;
    const y = Math.max(56, ((1 - p.y) / 2) * innerHeight);
    sign.root.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;

    const lost = unseen > 0 ? `Last seen ${unseen} s ago` : "";
    const names = to.map((id) => ({ text: `${this.links.name(id)}${go ? "" : this.isReady(id, row) ? ": ready" : ": no shot"}`, color: this.links.color(id) }));
    if (kind !== "kill") names.push({ text: lost || (kind === "monitor" ? "Watching" : "Spotted"), color: "" });
    else if (names.length === 0) names.push({ text: "Yours", color: "" });
    const content = JSON.stringify([kind, go, lost !== "", names]);
    if (sign.content === content) return;
    sign.content = content;
    sign.root.className = `target ${kind}${go ? " go" : ""}${lost ? " lost" : ""}`;
    sign.label.replaceChildren(
      ...names.map(({ text, color }) => {
        const line = make("b", "", text);
        line.style.color = color;
        return line;
      }),
      ...(kind === "kill" && lost ? [make("b", "", lost)] : []),
    );
  }
}
