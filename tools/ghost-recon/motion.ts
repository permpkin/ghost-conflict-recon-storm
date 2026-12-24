import { Reader } from "./reader.ts";

/** One bone's keys in a motion file. Turns are relative to the parent bone. */
export interface BoneTrack {
  name: string;
  /** Frame, then x, y and z in centimetres. Most files only have these for the root. */
  moves: number[][];
  /** Frame, then a quaternion as x, y, z, w. */
  turns: number[][];
}

export interface Motion {
  frames: number;
  bones: BoneTrack[];
}

const VERSION = 2;

/** Read a .bmf file. */
export function parseMotion(bytes: Uint8Array): Motion {
  const file = new Reader(bytes);
  if (file.float() !== VERSION) throw new Error("Not a version 2 motion file");
  const frames = file.int();
  const bones = Array.from({ length: file.count(12) }, (): BoneTrack => {
    const name = file.text();
    const keys = (size: number) => Array.from({ length: file.count((size + 1) * 4) }, () => [file.int(), ...file.floats(size)]);
    return { name, moves: keys(3), turns: keys(4) };
  });
  return { frames, bones };
}
