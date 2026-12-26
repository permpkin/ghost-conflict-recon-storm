import * as THREE from "three";
import { clamp } from "../shared/math";
import { loadLocalModel } from "./local-files";
import { type Gait, type GaitName, GAITS, RELOADS } from "./motion-list";
import { ANKLE, boneOffset, FOOT } from "./rig";

/**
 * Recorded motions, for people who converted them from their own copy of Ghost Recon (`npm run convert`).
 * Without them everything here stays empty and soldiers move by `SHAPES` in soldier-view.ts alone.
 */

/** Turns come first in a frame, four numbers each. */
const TURNS = ["hips", "belly", "chest", "footR", "footL", "gun"] as const;
/** Then places and directions, three numbers each. The middle is where the head is on average over the whole motion. */
const PLACES = ["ankleR", "ankleL", "kneeR", "kneeL", "head", "gunAt", "support", "elbowR", "elbowL", "middle"] as const;
type TurnName = (typeof TURNS)[number];
type PlaceName = (typeof PLACES)[number];
const SIZE = TURNS.length * 4 + PLACES.length * 3;
const MIRROR: Partial<Record<string, TurnName | PlaceName>> = {
  footR: "footL", footL: "footR", ankleR: "ankleL", ankleL: "ankleR", kneeR: "kneeL", kneeL: "kneeR", elbowR: "elbowL", elbowL: "elbowR",
};

/**
 * One moment of a motion, in the space of a soldier who stands at the origin and faces -Z.
 * Ankles are measured from flat on the ground. The gun, support hand and elbows are relative to the chest.
 */
export class Frame {
  readonly data = new Float32Array(SIZE);

  turn(name: TurnName, out = new THREE.Quaternion()): THREE.Quaternion {
    return out.fromArray(this.data, TURNS.indexOf(name) * 4);
  }

  place(name: PlaceName, out = new THREE.Vector3()): THREE.Vector3 {
    return out.fromArray(this.data, TURNS.length * 4 + PLACES.indexOf(name) * 3);
  }

  clear(): this {
    this.data.fill(0);
    return this;
  }

  /** Mix in part of another frame. */
  add(from: ArrayLike<number>, share: number, offset = 0): void {
    for (let t = 0; t < TURNS.length * 4; t += 4) {
      let dot = 0;
      for (let i = t; i < t + 4; i++) dot += this.data[i] * from[offset + i];
      const signed = dot < 0 ? -share : share;
      for (let i = t; i < t + 4; i++) this.data[i] += from[offset + i] * signed;
    }
    for (let i = TURNS.length * 4; i < SIZE; i++) this.data[i] += from[offset + i] * share;
  }

  /** Make proper turns of what `add` summed up. Call it once, at the end. */
  finish(): this {
    const q = new THREE.Quaternion();
    for (const name of TURNS) this.set(name, this.turn(name, q).normalize());
    return this;
  }

  set(name: TurnName, value: THREE.Quaternion): void;
  set(name: PlaceName, value: THREE.Vector3): void;
  set(name: TurnName | PlaceName, value: THREE.Quaternion | THREE.Vector3): void {
    if (value instanceof THREE.Quaternion) value.toArray(this.data, TURNS.indexOf(name as TurnName) * 4);
    else value.toArray(this.data, TURNS.length * 4 + PLACES.indexOf(name as PlaceName) * 3);
  }

  /** The same moment for someone who shoots from the other shoulder. */
  mirrored(): Frame {
    const out = new Frame();
    for (const name of TURNS) {
      const q = this.turn(name);
      out.set((MIRROR[name] ?? name) as TurnName, q.set(q.x, -q.y, -q.z, q.w));
    }
    for (const name of PLACES) {
      const p = this.place(name);
      out.set((MIRROR[name] ?? name) as PlaceName, p.setX(-p.x));
    }
    return out;
  }
}

/** Baked frames, evenly spread. */
interface Clip {
  frames: Float32Array;
  count: number;
  seconds: number;
  /** Metres covered each time round. */
  stride: number;
  /** Direction of travel. */
  way: THREE.Vector3;
  /** How far along it each ankle is on average. */
  middle: Record<"ankleR" | "ankleL", number>;
}

// How the original bones, which point along Y, map onto ours, which hang down -Y and face -Z.
const basis = (x: number[], y: number[], z: number[]) =>
  new THREE.Quaternion().setFromRotationMatrix(
    new THREE.Matrix4().makeBasis(new THREE.Vector3(...x), new THREE.Vector3(...y), new THREE.Vector3(...z)),
  );
const TORSO = basis([-1, 0, 0], [0, 1, 0], [0, 0, -1]);
/** The hand points where the gun does. */
const GUN = basis([1, 0, 0], [0, 0, 1], [0, -1, 0]);
const FOOT_TURN = new THREE.Quaternion().setFromRotationMatrix(FOOT);
const RATE = 30;
/** Middle of our shoulders, from the chest. */
const SHOULDERS = boneOffset("armR").setX(0);

function bake(scene: THREE.Object3D, clip: THREE.AnimationClip): Clip {
  const bone = (name: string) => {
    const found = scene.getObjectByName(name);
    if (!found) throw new Error(`The motions lack the bone ${name}`);
    return found;
  };
  const tracks = clip.tracks.map((track) => {
    const dot = track.name.lastIndexOf(".");
    const node = bone(track.name.slice(0, dot));
    return { read: track.InterpolantFactoryMethodLinear(new Float32Array(track.getValueSize())), node, moves: track.name.endsWith("position") };
  });
  const [hips, belly, chest, neck, hand, support] = ["SpineRoot01", "SpineMid", "SpineTop", "Neck", "RHand", "LHand"].map(bone);
  const limbs = (["R", "L"] as const).map((k) => ({
    k,
    thigh: bone(`${k}Thigh`), calf: bone(`${k}Calf`), foot: bone(`${k}Foot`), upper: bone(`${k}Bicep`), fore: bone(`${k}Forearm`), hand: bone(`${k}Hand`),
  }));

  const pose = (time: number) => {
    for (const { read, node, moves } of tracks) (moves ? node.position : node.quaternion).fromArray(read.evaluate(time) as unknown as number[]);
    scene.updateMatrixWorld(true);
  };
  const place = (o: THREE.Object3D) => new THREE.Vector3().setFromMatrixPosition(o.matrixWorld);
  const turn = (o: THREE.Object3D, map: THREE.Quaternion) => o.getWorldQuaternion(new THREE.Quaternion()).multiply(map);
  /** Which way a knee or elbow sticks out between the two ends of a limb. */
  const bend = (a: THREE.Object3D, b: THREE.Object3D, c: THREE.Object3D) => {
    const [from, mid, to] = [place(a), place(b), place(c)];
    const along = to.sub(from).normalize();
    mid.sub(from);
    return mid.addScaledVector(along, -mid.dot(along)).normalize();
  };

  const seconds = clip.duration;
  const count = Math.max(1, Math.round(seconds * RATE));
  pose(0);
  const start = place(hips);
  pose(seconds);
  const travel = place(hips).sub(start).setY(0);
  const stride = travel.length();
  // Where the hips are on average, once steady travel is taken away.
  const middle = new THREE.Vector3();
  for (let i = 0; i < count; i++) {
    pose((i / count) * seconds);
    middle.add(place(hips).addScaledVector(travel, -i / count).divideScalar(count));
  }

  const frames = new Float32Array(count * SIZE);
  for (let i = 0; i < count; i++) {
    pose((i / count) * seconds);
    const frame = new Frame();
    const at = middle.clone().addScaledVector(travel, i / count).setY(0);
    const chestTurn = turn(chest, TORSO);
    const inChest = chestTurn.clone().invert();
    frame.set("hips", turn(hips, TORSO));
    frame.set("belly", turn(belly, TORSO));
    frame.set("chest", chestTurn);
    frame.set("head", place(neck).sub(at));
    // Hands are measured from the shoulders, which are where the arms have to reach from.
    const shoulders = place(limbs[0].upper).add(place(limbs[1].upper)).multiplyScalar(0.5);
    const fromChest = (o: THREE.Object3D) => place(o).sub(shoulders).applyQuaternion(inChest).add(SHOULDERS);
    frame.set("gun", inChest.clone().multiply(turn(hand, GUN)));
    frame.set("gunAt", fromChest(hand));
    frame.set("support", fromChest(support));
    for (const { k, thigh, calf, foot, upper, fore, hand: end } of limbs) {
      frame.set(`foot${k}`, turn(foot, FOOT_TURN));
      const ankle = place(foot).sub(at);
      frame.set(`ankle${k}`, ankle.setY(ankle.y - ANKLE));
      frame.set(`knee${k}`, bend(thigh, calf, foot));
      frame.set(`elbow${k}`, bend(upper, fore, end).applyQuaternion(inChest));
    }
    frames.set(frame.data, i * SIZE);
  }
  const [headAt, middleAt] = (["head", "middle"] as const).map((n) => TURNS.length * 4 + PLACES.indexOf(n) * 3);
  for (let axis = 0; axis < 3; axis++) {
    let sum = 0;
    for (let i = 0; i < count; i++) sum += frames[i * SIZE + headAt + axis];
    for (let i = 0; i < count; i++) frames[i * SIZE + middleAt + axis] = sum / count;
  }
  const way = stride > 0.05 ? travel.divideScalar(stride) : new THREE.Vector3();
  const average = (name: PlaceName) => {
    const at = TURNS.length * 4 + PLACES.indexOf(name) * 3;
    let sum = 0;
    for (let i = 0; i < count; i++) sum += new THREE.Vector3().fromArray(frames, i * SIZE + at).dot(way);
    return sum / count;
  };
  return { frames: stride > 0.05 ? alignSteps(frames, count, way) : frames, count, seconds, stride, way, middle: { ankleR: average("ankleR"), ankleL: average("ankleL") } };
}

/** Start every walk with the right foot furthest along, so walks can be mixed without crossing the legs. */
function alignSteps(frames: Float32Array, count: number, way: THREE.Vector3): Float32Array {
  const frame = new Frame();
  let [c, s] = [0, 0];
  for (let i = 0; i < count; i++) {
    frame.data.set(frames.subarray(i * SIZE, (i + 1) * SIZE));
    const ahead = frame.place("ankleR").sub(frame.place("ankleL")).dot(way);
    c += ahead * Math.cos((i / count) * Math.PI * 2);
    s += ahead * Math.sin((i / count) * Math.PI * 2);
  }
  const first = (Math.round((Math.atan2(s, c) / (Math.PI * 2)) * count) + count) % count;
  const out = new Float32Array(frames.length);
  out.set(frames.subarray(first * SIZE));
  out.set(frames.subarray(0, first * SIZE), (count - first) * SIZE);
  return out;
}

/** Add the moment `phase` of the way through a clip, from 0 to 1. */
function sample(clip: Clip, phase: number, share: number, out: Frame, loop = true): void {
  if (share <= 0) return;
  const at = loop ? (phase - Math.floor(phase)) * clip.count : clamp(phase, 0, 1) * (clip.count - 1);
  const i = Math.floor(at) % clip.count;
  const next = loop ? (i + 1) % clip.count : Math.min(i + 1, clip.count - 1);
  const part = at - Math.floor(at);
  out.add(clip.frames, share * (1 - part), i * SIZE);
  out.add(clip.frames, share * part, next * SIZE);
}

type Way = Exclude<keyof Gait, "idle">;
const WAYS: readonly (readonly [Way, number, number])[] = [["ahead", 0, -1], ["back", 0, 1], ["left", -1, 0], ["right", 1, 0]];
/** Beyond this, running faster means quicker steps rather than longer ones. */
const LONGEST_STEPS = 1.35;

/** Every motion in use, ready to mix. */
export class Motions {
  private readonly clips = new Map<string, Clip>();

  constructor(scene: THREE.Object3D, animations: readonly THREE.AnimationClip[]) {
    for (const a of animations) this.clips.set(a.name, bake(scene, a));
    const names = [...Object.values(GAITS).flatMap((g: Gait) => [g.idle, ...WAYS.flatMap(([way]) => g[way])]), ...RELOADS.flat()];
    const missing = names.filter((n) => !this.clips.has(n));
    if (missing.length > 0) throw new Error(`Motions missing: ${missing.join(", ")}. Run npm run convert again.`);
  }

  private clip(name: string): Clip {
    return this.clips.get(name)!;
  }

  /** Which clips carry someone moving this way, how much each counts and how much to stretch its steps. */
  private mix(gait: Gait, vx: number, vz: number): { clip: Clip; share: number; stretch: number }[] {
    const speed = Math.hypot(vx, vz);
    if (speed < 0.01) return [];
    const total = Math.abs(vx) + Math.abs(vz);
    return WAYS.flatMap(([way, x, z]) => {
      const share = Math.max(0, vx * x + vz * z) / total;
      if (share === 0) return [];
      const clips = gait[way].map((n) => this.clip(n));
      const pace = (c: Clip) => c.stride / c.seconds;
      const above = clips.findIndex((c) => pace(c) >= speed);
      const fast = clips.at(above)!;
      const slow = above > 0 ? clips[above - 1] : fast;
      const part = slow === fast ? 1 : (speed - pace(slow)) / (pace(fast) - pace(slow));
      const stretch = clamp(Math.sqrt(speed / pace(fast)), 1, LONGEST_STEPS);
      return [{ clip: slow, share: share * (1 - part), stretch }, { clip: fast, share: share * part, stretch }].filter((m) => m.share > 0);
    });
  }

  /** Metres covered by one left and one right step. */
  stride(name: GaitName, vx: number, vz: number): number {
    return this.mix(GAITS[name], vx, vz).reduce((sum, m) => sum + m.clip.stride * m.stretch * m.share, 0);
  }

  /** Standing still at `time` seconds, or moving at `phase` through a pair of steps. */
  gait(name: GaitName, vx: number, vz: number, phase: number, time: number, moving: number, share: number, out: Frame): void {
    const gait = GAITS[name];
    const idle = this.clip(gait.idle);
    sample(idle, time / idle.seconds, share * (1 - moving), out);
    if (moving <= 0) return;
    for (const { clip, share: part, stretch } of this.mix(gait, vx, vz)) {
      const one = new Frame();
      sample(clip, phase, 1, one);
      if (stretch > 1) {
        for (const k of ["ankleR", "ankleL"] as const) {
          const p = one.place(k);
          one.set(k, p.addScaledVector(clip.way, (p.dot(clip.way) - clip.middle[k]) * (stretch - 1)));
        }
      }
      out.add(one.data, share * moving * part);
    }
  }

  reload(slot: 0 | 1, stance: 0 | 1 | 2, progress: number): Frame {
    const out = new Frame();
    sample(this.clip(RELOADS[slot][stance]), progress, 1, out, false);
    return out.finish();
  }
}

export let motions: Motions | null = null;

/** Load the converted motions, if there are any. */
export async function loadMotions(): Promise<void> {
  try {
    const file = await loadLocalModel("motions");
    if (file) motions = new Motions(file.scene, file.animations);
  } catch (error) {
    console.error("Converted motions didn't load", error);
  }
}
