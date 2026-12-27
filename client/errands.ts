import * as THREE from "three";
import { JOBS } from "../shared/jobs";
import type { AlertRow, CargoRow, JobRow, PostureRow, RosterEntry } from "../shared/protocol";
import type { SoldierState, SoldierView } from "./soldier-view";

/** What the free hand does: point somewhere, wave at someone, hold the radio, hang down with a box, pull at a body, hold a cigarette, or go with what they say. */
export type Gesture = "point" | "wave" | "radio" | "carry" | "drag" | "relieve" | "smoke" | "talk";

/** What someone says, short enough to read over their head. */
const WORDS: readonly (readonly [kind: (typeof JOBS)[number], stage: 0 | 1, text: string])[] = [
  ["order", 0, "Move up!"],
  ["order", 1, "Search there"],
  ["report", 0, "Reporting in"],
  ["rage", 0, "Watch it!"],
  ["doze", 1, "Zzz"],
  ["wake", 0, "Wake up!"],
  ["inspect", 0, "Man down!"],
  ["inspect", 1, "Man down!"],
  ["call", 0, "All posts, report"],
  ["check", 0, "Going to check"],
  ["check", 1, "Where is he?"],
  ["send", 0, "Get help!"],
  ["run", 0, "Getting help!"],
  ["flank", 0, "Get in!"],
];

export const wordsOf = ([, kind, stage]: JobRow): string | null => WORDS.find(([k, s]) => k === JOBS[kind] && s === stage)?.[2] ?? null;

function gestureOf(kind: (typeof JOBS)[number], stage: 0 | 1): Gesture | null {
  switch (kind) {
    case "order":
    case "tell":
    case "wake":
    case "send":
      return "point";
    case "rage":
      return "wave";
    case "report":
    case "call":
      return "radio";
    case "smoke":
      return "smoke";
    case "chat":
      return stage === 1 ? "talk" : null;
    case "relieve":
      return stage === 1 ? "relieve" : null;
    case "fetch":
      return stage === 1 ? "carry" : null;
    case "drag":
    case "inspect":
      return stage === 1 ? "drag" : null;
    default:
      return null;
  }
}

/** Have everyone who is busy with something look the part. */
export function addGestures(states: readonly SoldierState[], jobs: readonly JobRow[]): void {
  for (const [id, kind, stage, x, z, , other] of jobs) {
    const s = states[id];
    const gesture = gestureOf(JOBS[kind], stage);
    // The place in the row is where a body goes, but the hand is on the body.
    const at = (gesture === "drag" && other !== null && states[other]) || { x, z };
    if (s && gesture) s.gesture = { kind: gesture, x: at.x, z: at.z };
    // Asleep on their feet, chin on the chest.
    if (s && JOBS[kind] === "doze") s.pitch = -0.75;
  }
}

/** Guards who suspect nothing let their guns hang. */
export function lowerGuns(states: readonly SoldierState[], roster: readonly RosterEntry[], alerts: readonly AlertRow[], postures: readonly PostureRow[]): void {
  const awake = new Set([...alerts, ...postures].map((r) => r[0]));
  for (const { id, zone, wave } of roster) if (zone && !wave && states[id] && !awake.has(id)) states[id].relaxed = true;
}

const SIZE = { w: 0.2, h: 0.24, d: 0.42 };
const LID = 0.035;

/** The ammunition boxes that enemies carry about. Nobody can use or bump into them. */
export class CargoView {
  private readonly boxes = new Map<number, THREE.Object3D>();
  private readonly shape = new THREE.BoxGeometry(SIZE.w, SIZE.h, SIZE.d);
  private readonly lid = new THREE.BoxGeometry(SIZE.w + 0.015, LID, SIZE.d + 0.015);
  private readonly handle = new THREE.TorusGeometry(0.06, 0.012, 5, 10, Math.PI).rotateY(Math.PI / 2);
  private readonly paint = new THREE.MeshLambertMaterial({ color: 0x4a5130 });
  private readonly metal = new THREE.MeshLambertMaterial({ color: 0x23261c });

  constructor(private readonly scene: THREE.Scene) {}

  update(rows: readonly CargoRow[], views: readonly SoldierView[]): void {
    for (const [id, x, y, z, carrier] of rows) {
      const box = this.boxes.get(id) ?? this.add(id);
      const hand = carrier === null ? null : views[carrier]?.freeHand;
      box.visible = hand !== undefined;
      if (hand) {
        box.position.copy(hand.at).setY(hand.at.y - SIZE.h - 0.07);
        box.rotation.y = hand.yaw;
      } else {
        box.position.set(x, y, z);
        // Each lies its own way, always the same.
        if (carrier === null) box.rotation.y = id * 1.9;
      }
    }
    for (const [id, box] of this.boxes) {
      if (rows.some((r) => r[0] === id)) continue;
      this.scene.remove(box);
      this.boxes.delete(id);
    }
  }

  private add(id: number): THREE.Object3D {
    const box = new THREE.Group();
    const body = new THREE.Mesh(this.shape, this.paint);
    body.position.y = SIZE.h / 2;
    body.castShadow = true;
    const handle = new THREE.Mesh(this.handle, this.metal);
    handle.position.y = SIZE.h;
    const lid = new THREE.Mesh(this.lid, this.metal);
    lid.position.y = SIZE.h - LID / 2;
    box.add(body, lid, handle);
    this.boxes.set(id, box);
    this.scene.add(box);
    return box;
  }
}
