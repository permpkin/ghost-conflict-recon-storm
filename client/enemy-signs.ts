import * as THREE from "three";
import { ALERT } from "../shared/awareness";
import { type GameMap, hasLineOfSight } from "../shared/map";
import { type AlertRow, MOODS } from "../shared/protocol";
import { eyeHeight, Life } from "../shared/soldier";
import type { SoldierState } from "./soldier-view";

/** Beyond this, in clear air, an enemy is too small to read. Fog and darkness shorten it. */
const NOTICE_RANGE = 130;
/** Seconds the sign stays after losing sight, so it doesn't flicker behind branches. */
const LINGER = 0.4;
const CHATTER_EVERY = 1.3;
/** Seconds that "!" and "Back to patrol" stay up. */
const ALARM_TIME = 1.4;
const CALM_TIME = 2.5;
/** Losing sight of a player for less than this isn't a new alarm. */
const ALARM_PAUSE = 3;

type Show = "alarm" | "hunting" | "curious" | "calm" | "none";
const TEXT: Record<Show, [mark: string, label: string]> = {
  alarm: ["!", ""],
  hunting: ["?", "Hunting"],
  curious: ["?", "Heard something"],
  calm: ["", "Back to patrol"],
  none: ["", ""],
};

interface Sign {
  root: HTMLElement;
  mood: HTMLElement;
  mark: HTMLElement;
  label: HTMLElement;
  call: HTMLElement;
  time: HTMLElement;
  show: Show;
  seenFor: number;
  chatterIn: number;
  /** Seconds left of "!", and since this enemy last saw a player. */
  alarm: number;
  sinceWatching: number;
  /** Seconds left of "Back to patrol", once they have given up. */
  calm: number;
}

interface Sounds {
  /** Radio noise, which also gives away carriers who are out of sight. */
  chatter: (at: THREE.Vector3) => void;
  /** An enemy the player can see has just spotted someone. */
  alarm: (at: THREE.Vector3) => void;
}

/** What each enemy is up to, shown over their head only while the player can see them. */
export class EnemySigns {
  private readonly signs = new Map<number, Sign>();
  private readonly layer = document.getElementById("signs")!;

  constructor(
    private readonly map: GameMap,
    private readonly sounds: Sounds,
  ) {}

  reset(): void {
    this.layer.replaceChildren();
    this.signs.clear();
  }

  /** `alerts` is null while no round is running. */
  update(dt: number, camera: THREE.PerspectiveCamera, alerts: readonly AlertRow[] | null, states: readonly SoldierState[]): void {
    if (!alerts) {
      if (this.signs.size > 0) this.reset();
      return;
    }
    const rows = new Map(alerts.map((r) => [r[0], r]));
    for (const id of rows.keys()) if (!this.signs.has(id)) this.signs.set(id, this.add());
    for (const [id, sign] of this.signs) {
      const s = states[id];
      const row = rows.get(id);
      sign.calm = row ? CALM_TIME : sign.calm - dt;
      if (!s || s.life !== Life.Active || sign.calm <= 0 || s.grip < 0) {
        sign.root.remove();
        this.signs.delete(id);
        continue;
      }
      this.step(dt, camera, sign, row, new THREE.Vector3(s.x, s.y + eyeHeight(s.stance), s.z));
    }
  }

  private step(dt: number, camera: THREE.PerspectiveCamera, sign: Sign, row: AlertRow | undefined, head: THREE.Vector3): void {
    const inRange = camera.position.distanceTo(head) < NOTICE_RANGE * this.map.sight;
    sign.seenFor = inRange && hasLineOfSight(this.map, camera.position, head) ? LINGER : sign.seenFor - dt;
    const mood = row && MOODS[row[4]];
    const left = row?.[5] ?? null;

    sign.alarm -= dt;
    sign.sinceWatching += dt;
    if (mood === "watching") {
      if (sign.sinceWatching > ALARM_PAUSE) {
        sign.alarm = ALARM_TIME;
        if (sign.seenFor > 0) this.sounds.alarm(head);
      }
      sign.sinceWatching = 0;
    }
    if (left !== null) {
      sign.chatterIn -= dt;
      if (sign.chatterIn <= 0) {
        sign.chatterIn = CHATTER_EVERY;
        this.sounds.chatter(head);
      }
    }

    let show: Show = "calm";
    if (row && sign.alarm > 0) show = "alarm";
    else if (mood === "watching") show = "none";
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
    const y = Math.max(96, ((1 - p.y) / 2) * innerHeight);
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
    const time = make("b", "");
    const call = make("div", "call", time, "Radio");
    const root = make("div", "sign", mood, call);
    root.hidden = mood.hidden = call.hidden = true;
    this.layer.append(root);
    return {
      root, mood, mark, label, call, time, show: "none", seenFor: 0, chatterIn: 0, alarm: 0, sinceWatching: Infinity, calm: CALM_TIME,
    };
  }
}
