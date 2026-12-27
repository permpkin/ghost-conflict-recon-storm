import * as THREE from "three";
import { ALERT } from "../shared/awareness";
import { type GameMap, hasLineOfSight } from "../shared/map";
import { type AlertRow, type JobRow, MOODS, type PostureRow } from "../shared/protocol";
import { eyeHeight, Life } from "../shared/soldier";
import { wordsOf } from "./errands";
import type { SoldierState } from "./soldier-view";

/** Beyond this, in clear air, an enemy is too small to read. Fog and darkness shorten it. */
const NOTICE_RANGE = 130;
/** Seconds the sign stays after losing sight, so it doesn't flicker behind branches. */
const LINGER = 0.4;
/** Seconds that "!" and "Back to patrol" stay up. */
const ALARM_TIME = 1.4;
const CALM_TIME = 2.5;
/** Someone on alert who hears something says so for this long. */
const POINT_TIME = 1.8;
/** Losing sight of a player for less than this isn't a new alarm. */
const ALARM_PAUSE = 3;
/** Room for the mark of an enemy the squad has marked, in pixels. */
const ABOVE_MARK = 40;

type Show = "alarm" | "there" | "hunting" | "curious" | "confused" | "calm" | "none";
const TEXT: Record<Show, [mark: string, label: string]> = {
  alarm: ["!", ""],
  there: ["!", "Over there!"],
  hunting: ["?", "Hunting"],
  curious: ["?", "What was that?"],
  confused: ["?!", "Where from?"],
  calm: ["", "Back to patrol"],
  none: ["", ""],
};

interface Sign {
  root: HTMLElement;
  mood: HTMLElement;
  mark: HTMLElement;
  label: HTMLElement;
  words: HTMLElement;
  call: HTMLElement;
  time: HTMLElement;
  show: Show;
  seenFor: number;
  /** Seconds left of "!", and since this enemy last saw a player. */
  alarm: number;
  sinceWatching: number;
  /** Seconds left of "Over there!". */
  there: number;
  /** Has known of a player since the sign went up. */
  alerted: boolean;
  /** Seconds left of "Back to patrol", once they have given up. */
  calm: number;
}

/** What each enemy is up to, shown over their head only while the player can see them. */
export class EnemySigns {
  private readonly signs = new Map<number, Sign>();
  private readonly layer = document.getElementById("signs")!;

  constructor(private readonly map: GameMap) {}

  reset(): void {
    this.layer.replaceChildren();
    this.signs.clear();
  }

  /** `alerts` is null while no round is running. */
  update(dt: number, camera: THREE.PerspectiveCamera, alerts: readonly AlertRow[] | null, states: readonly SoldierState[], jobs: readonly JobRow[] = [], marked: ReadonlySet<number> = new Set(), postures: readonly PostureRow[] = []): void {
    if (!alerts) {
      if (this.signs.size > 0) this.reset();
      return;
    }
    const rows = new Map(alerts.map((r) => [r[0], r]));
    const words = new Map(jobs.flatMap((j) => (wordsOf(j) ? [[j[0], wordsOf(j)!] as const] : [])));
    for (const id of [...rows.keys(), ...words.keys()]) if (!this.signs.has(id)) this.signs.set(id, this.add());
    // On alert there is no wondering what that was.
    for (const [id, posture] of postures) {
      const sign = this.signs.get(id);
      if (posture === 2 && sign && !sign.alerted && MOODS[rows.get(id)?.[4] ?? 0] === "hunting") sign.there = POINT_TIME;
    }
    for (const [id, sign] of this.signs) {
      const s = states[id];
      const row = rows.get(id);
      sign.alerted ||= row !== undefined;
      const said = words.get(id) ?? "";
      sign.calm = row || said ? CALM_TIME : sign.calm - dt;
      if (sign.words.textContent !== said) sign.words.textContent = said;
      if (!s || s.life !== Life.Active || sign.calm <= 0 || s.grip < 0) {
        sign.root.remove();
        this.signs.delete(id);
        continue;
      }
      this.step(dt, camera, sign, row, s.hidden, new THREE.Vector3(s.x, s.y + eyeHeight(s.stance), s.z), marked.has(id) ? ABOVE_MARK : 0);
    }
  }

  private step(dt: number, camera: THREE.PerspectiveCamera, sign: Sign, row: AlertRow | undefined, hidden: boolean, head: THREE.Vector3, raise: number): void {
    const inRange = camera.position.distanceTo(head) < NOTICE_RANGE * this.map.sight;
    sign.seenFor = hidden ? 0 : inRange && hasLineOfSight(this.map, camera.position, head) ? LINGER : sign.seenFor - dt;
    const mood = row && MOODS[row[4]];
    const left = row?.[5] ?? null;

    sign.alarm -= dt;
    sign.there -= dt;
    sign.sinceWatching += dt;
    if (mood === "watching") {
      if (sign.sinceWatching > ALARM_PAUSE) sign.alarm = ALARM_TIME;
      sign.sinceWatching = 0;
    }

    let show: Show = sign.alerted ? "calm" : "none";
    if (row && sign.alarm > 0) show = "alarm";
    else if (mood === "watching") show = "none";
    else if (mood === "hunting" && sign.there > 0) show = "there";
    else if (mood) show = mood;
    if (show !== sign.show) {
      sign.show = show;
      [sign.mark.textContent, sign.label.textContent] = TEXT[show];
      // A fresh class name restarts the pop of the mark.
      sign.mood.className = `mood ${show}`;
      sign.mood.hidden = show === "none";
    }
    sign.call.hidden = left === null;

    const p = head.clone().setY(head.y + 0.45).project(camera);
    sign.root.hidden = sign.seenFor <= 0 || p.z > 1 || Math.abs(p.x) > 1 || Math.abs(p.y) > 1;
    if (sign.root.hidden) return;
    const x = ((p.x + 1) / 2) * innerWidth;
    const y = Math.max(96, ((1 - p.y) / 2) * innerHeight - raise);
    sign.root.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
    if (left === null) return;
    sign.call.style.setProperty("--done", `${((1 - left / ALERT.callTime) * 100).toFixed(1)}%`);
    const text = String(Math.ceil(left));
    if (sign.time.textContent !== text) sign.time.textContent = text;
  }

  private add(): Sign {
    const make = (tag: string, className: string, ...children: (Node | string)[]) => {
      const el = document.createElement(tag);
      el.className = className;
      el.append(...children);
      return el;
    };
    const mark = make("b", "");
    const label = make("span", "");
    const mood = make("div", "mood", mark, label);
    const words = make("div", "words");
    const time = make("b", "");
    const call = make("div", "call", time, "Radio");
    const root = make("div", "sign", words, mood, call);
    root.hidden = mood.hidden = call.hidden = true;
    this.layer.append(root);
    return {
      root, mood, mark, label, words, call, time, alerted: false, show: "none", seenFor: 0, alarm: 0, there: 0, sinceWatching: Infinity, calm: CALM_TIME,
    };
  }
}
