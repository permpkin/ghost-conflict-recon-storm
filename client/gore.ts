import * as THREE from "three";
import { type GameMap, hasLineOfSight } from "../shared/map";
import { seededRandom } from "../shared/math";
import type { GameEvent } from "../shared/protocol";
import { Blood } from "./blood";
import type { Debris } from "./debris";
import { EntryWounds } from "./entry-wounds";
import type { Physics } from "./physics";
import type { SoldierView } from "./soldier-view";
import { isBurst, type Tear, type Toll, tollOfBlast, tollOfShot } from "./wounds";

const SETTING = "gore";
export const goreIsOn = (): boolean => localStorage.getItem(SETTING) !== "off";
export const setGore = (on: boolean): void => localStorage.setItem(SETTING, on ? "on" : "off");

/** Nobody can make out drops of blood from further away. In metres. */
const FAR = 70;
/** Seconds that a torn joint keeps spurting. */
const SPURT = 1.6;
const EVERY = 0.07;
/** Seconds between drops from an injured arm or leg, on average, and how many of them leave a mark. */
const DRIP = 0.28;
const MARKS = 0.35;

type Hit = Extract<GameEvent, { k: "hit" }>;
type Blast = Extract<GameEvent, { k: "blast" }>;

interface Spurt {
  view: SoldierView;
  joint: Tear;
  left: number;
  next: number;
}

/** Blood and torn limbs. Follows from what the server reports, and changes nothing about the match. */
export class Gore {
  readonly blood: Blood;
  readonly wounds: EntryWounds;
  private readonly spurts: Spurt[] = [];
  private readonly hits = new Map<number, { hit: Hit; blast: boolean }>();
  private readonly drips = new WeakMap<SoldierView, number>();
  private readonly pooled = new WeakSet<SoldierView>();
  private blasts: Blast[] = [];

  constructor(
    scene: THREE.Scene,
    private readonly map: GameMap,
    private readonly physics: Physics,
    private readonly debris: Debris,
    private readonly splat: (at: THREE.Vector3) => void,
  ) {
    this.blood = new Blood(scene, map);
    this.wounds = new EntryWounds(scene);
  }

  /** Call before each batch of events from the server. */
  begin(): void {
    this.blasts = [];
    this.hits.clear();
  }

  hit(e: Hit, view: SoldierView | undefined): void {
    const blast = this.blasts.some((b) => b.by === e.by && e.zone === "body" && Math.hypot(b.at.x - e.at[0], b.at.y - e.at[1], b.at.z - e.at[2]) <= b.radius + 1);
    this.hits.set(e.id, { hit: e, blast });
    const at = new THREE.Vector3(...e.at);
    if (!goreIsOn() || !view?.group.visible || this.isFar(at)) return;
    const dir = new THREE.Vector3(...e.dir);
    if (!blast) this.wounds.add(view, at, dir, e.force);
    const hard = Math.min(3, e.force);
    // Most of it leaves on the far side, and a little comes back.
    this.blood.spray(at.clone().addScaledVector(dir, 0.15), dir.clone().multiplyScalar(3.5 + hard * 2), 1 + hard * 0.5, Math.round(8 + hard * 8), 2 + Math.round(hard), 0.3 + hard * 0.12);
    this.blood.spray(at, dir.multiplyScalar(-1.2), 0.9, 5, 1, 0.22);
  }

  /** Someone was killed by the last hit on them. */
  killed(id: number, view: SoldierView | undefined): void {
    const last = this.hits.get(id);
    if (!goreIsOn() || !view || !last) return;
    const { hit: e, blast } = last;
    // Everyone gets the same numbers from the server, so everyone sees the same limb come off.
    const random = seededRandom(Math.round((e.at[0] * 31 + e.at[1] * 17 + e.at[2] * 7) * 100) + id);
    if (blast) view.maim(tollOfBlast(e.force, random));
    else if (e.torn) view.maim(tollOfShot(view.partAt(e.torn, new THREE.Vector3(...e.at))));
  }

  /** Explosions also tear at those who were dead before. */
  blast(e: Blast, views: readonly SoldierView[]): void {
    this.blasts.push(e);
    if (!goreIsOn()) return;
    const at = new THREE.Vector3(e.at.x, e.at.y + 0.3, e.at.z);
    views.forEach((view, id) => {
      const body = view.corpse;
      if (!body) return;
      const share = 1 - body.distanceTo(at) / e.radius;
      if (share <= 0 || !hasLineOfSight(this.map, at, body.setY(body.y + 0.1))) return;
      view.maim(tollOfBlast(share * 6, seededRandom(Math.round((e.at.x + e.at.z) * 100) + id)));
    });
  }

  private isFar(at: THREE.Vector3): boolean {
    return at.distanceTo(this.physics.eye) > FAR;
  }

  update(dt: number, views: readonly SoldierView[]): void {
    for (const view of views) {
      this.drip(dt, view);
      const toll = view.takeTorn();
      if (toll) this.torn(view, toll);
      const rest = view.restingPlace;
      if (!rest) this.pooled.delete(view);
      else if (!this.pooled.has(view)) {
        this.pooled.add(view);
        if (goreIsOn() && !this.isFar(rest)) this.blood.pool(rest.setY(rest.y + 0.25));
      }
    }
    for (let i = this.spurts.length - 1; i >= 0; i--) {
      const s = this.spurts[i];
      s.left -= dt;
      s.next -= dt;
      if (s.left <= 0 || !s.view.corpse) this.spurts.splice(i, 1);
      else if (s.next <= 0) this.spurt(s);
    }
    this.blood.update(dt);
    this.wounds.update(dt);
  }

  /** Injured limbs drip for as long as they are out of use, and leave a trail. */
  private drip(dt: number, view: SoldierView): void {
    const from = goreIsOn() ? view.bleeding.filter((at) => !this.isFar(at)) : [];
    if (from.length === 0) {
      this.drips.delete(view);
      return;
    }
    const left = (this.drips.get(view) ?? 0) - dt;
    this.drips.set(view, left > 0 ? left : DRIP * (0.5 + Math.random()));
    if (left > 0) return;
    for (const at of from) this.blood.spray(at, view.drift, 0.25, 2, Math.random() < MARKS ? 1 : 0, 0.13);
  }

  private spurt(s: Spurt): void {
    s.next = EVERY;
    const { at, out } = s.view.stump(s.joint);
    // In beats that get weaker.
    const beat = 0.5 + 0.5 * Math.sin(s.left * 17);
    this.blood.spray(at, out.multiplyScalar(((0.8 + 2.4 * beat) * s.left) / SPURT), 0.4, 3, Math.random() < 0.3 ? 1 : 0, 0.28);
  }

  private torn(view: SoldierView, toll: Toll): void {
    const all = [...toll.off, ...toll.gone];
    const middle = view.stump(all[0]).at;
    if (this.isFar(middle)) return;
    this.splat(middle);
    const burst = isBurst(toll);
    for (const joint of all) {
      const { at, out } = view.stump(joint);
      this.spurts.push({ view, joint, left: SPURT * (0.7 + Math.random() * 0.3), next: 0 });
      this.blood.spray(at, out.clone().multiplyScalar(2.5), burst ? 3.5 : 2, burst ? 14 : 18, 2, 0.45);
      const pieces = toll.gone.includes(joint) ? 7 : burst ? 2 : 1;
      for (let i = 0; i < pieces; i++) this.chunk(at, out);
    }
    if (burst) this.blood.spray(middle, new THREE.Vector3(0, 2.5, 0), 6, 60, 12, 0.7);
  }

  private chunk(at: THREE.Vector3, out: THREE.Vector3): void {
    const side = () => 0.025 + Math.random() * 0.045;
    const any = () => (Math.random() - 0.5) * 4;
    const velocity = out.clone().multiplyScalar(1 + Math.random() * 2).add(new THREE.Vector3(any(), 1 + Math.random() * 2.5, any()));
    this.debris.chunk("flesh", { at: at.clone().addScaledVector(out, 0.05), size: new THREE.Vector3(side(), side(), side()), velocity, spin: 12 });
  }

  clear(): void {
    this.spurts.length = 0;
    this.blood.clear();
    this.wounds.clear();
  }
}
