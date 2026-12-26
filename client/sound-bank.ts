import type { Theme } from "../shared/level";
import { fetchLocal } from "./local-files";
import { SOUND_LOOKS, type SoundName } from "./sound-list";
import { decode, type PackedClip, readSounds } from "./sound-pack";

/** Sounds of the original Ghost Recon, for people who converted their own copy with `npm run convert`. */

type Pack = Map<string, PackedClip[]>;

export interface Recording {
  buffer: AudioBuffer;
  /** How much louder it could be before it clips, and its average loudness from 0 to 1. The originals differ a lot. */
  room: number;
  power: number;
}

const usual: Pack = new Map();
const themed: Record<Theme, Pack> = { desert: new Map(), island: new Map() };
const recordings = new Map<PackedClip, Recording>();

function open(clip: PackedClip): Recording {
  const known = recordings.get(clip);
  if (known) return known;
  const samples = decode(clip);
  let [peak, sum] = [1e-4, 0];
  for (const v of samples) {
    peak = Math.max(peak, Math.abs(v));
    sum += v * v;
  }
  const buffer = new AudioBuffer({ length: Math.max(1, samples.length), sampleRate: clip.rate });
  buffer.copyToChannel(samples, 0);
  const made = { buffer, room: 1 / peak, power: Math.max(1e-4, Math.sqrt(sum / samples.length)) };
  recordings.set(clip, made);
  return made;
}

/** One of the recordings of this sound, or the one asked for. Undefined when it wasn't converted. */
export function recordingOf(name: SoundName, theme: Theme | null, part?: number): Recording | undefined {
  const clips = (theme && themed[theme].get(name)) ?? usual.get(name);
  const clip = clips?.[part ?? Math.floor(Math.random() * clips.length)];
  return clip && open(clip);
}

/** Load whatever was converted. Without it, the game makes its own sounds. */
export async function loadSounds(): Promise<void> {
  const load = async (into: Pack, folder: string) => {
    const file = await fetchLocal(`${folder}sounds.bin`, "GRSN");
    for (const [name, clips] of file ? readSounds(file) : []) into.set(name, clips);
  };
  const results = await Promise.allSettled([load(usual, ""), ...(Object.keys(SOUND_LOOKS) as Theme[]).map((t) => load(themed[t], `${t}/`))]);
  for (const r of results) if (r.status === "rejected") console.error("Converted sounds didn't load", r.reason);
}
