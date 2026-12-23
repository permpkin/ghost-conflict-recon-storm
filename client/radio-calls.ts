import * as THREE from "three";
import { ALERT } from "../shared/awareness";
import { type GameMap, hasLineOfSight } from "../shared/map";
import type { AlertRow } from "../shared/protocol";
import { eyeHeight } from "../shared/soldier";
import type { SoldierState } from "./soldier-view";

/** Beyond this, in clear air, a carrier is too small to notice. Fog and darkness shorten it. */
const NOTICE_RANGE = 130;
/** Seconds the sign stays after losing sight, so it doesn't flicker behind branches. */
const LINGER = 0.4;
const CHATTER_EVERY = 1.3;

interface Sign {
  root: HTMLElement;
  time: HTMLElement;
  seenFor: number;
  chatterIn: number;
}

/** Countdown over each enemy who is calling for help, shown only while the player can see that enemy. */
export class RadioCalls {
  private readonly signs = new Map<number, Sign>();
  private readonly layer = document.getElementById("calls")!;

  constructor(
    private readonly map: GameMap,
    /** Radio noise, which also gives away carriers who are out of sight. */
    private readonly chatter: (at: THREE.Vector3) => void,
  ) {}

  reset(): void {
    this.layer.replaceChildren();
    this.signs.clear();
  }

  update(dt: number, camera: THREE.PerspectiveCamera, alerts: readonly AlertRow[], states: readonly SoldierState[]): void {
    const live = new Set<number>();
    for (const [id, , , , , left] of alerts) {
      const s = states[id];
      if (left === null || !s) continue;
      live.add(id);
      const sign = this.signs.get(id) ?? this.add(id);
      const head = new THREE.Vector3(s.x, s.y + eyeHeight(s.stance), s.z);
      sign.chatterIn -= dt;
      if (sign.chatterIn <= 0) {
        sign.chatterIn = CHATTER_EVERY;
        this.chatter(head);
      }
      const inRange = camera.position.distanceTo(head) < NOTICE_RANGE * this.map.sight;
      sign.seenFor = inRange && hasLineOfSight(this.map, camera.position, head) ? LINGER : sign.seenFor - dt;
      const p = head.setY(head.y + 0.45).project(camera);
      sign.root.hidden = sign.seenFor <= 0 || p.z > 1 || Math.abs(p.x) > 1 || Math.abs(p.y) > 1;
      if (sign.root.hidden) continue;
      const x = ((p.x + 1) / 2) * innerWidth;
      const y = Math.max(64, ((1 - p.y) / 2) * innerHeight);
      sign.root.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
      sign.root.style.setProperty("--done", `${((1 - left / ALERT.callTime) * 100).toFixed(1)}%`);
      const text = String(Math.ceil(left));
      if (sign.time.textContent !== text) sign.time.textContent = text;
    }
    for (const [id, sign] of this.signs) {
      if (live.has(id)) continue;
      sign.root.remove();
      this.signs.delete(id);
    }
  }

  private add(id: number): Sign {
    const root = document.createElement("div");
    const time = document.createElement("b");
    root.className = "call";
    root.hidden = true;
    root.append(time, "Radio");
    this.layer.append(root);
    const sign = { root, time, seenFor: 0, chatterIn: 0 };
    this.signs.set(id, sign);
    return sign;
  }
}
