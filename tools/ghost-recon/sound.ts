import type { SoundList } from "../../client/sound-list.ts";
import { type Clip, packSounds } from "../../client/sound-pack.ts";
import type { Library } from "./library.ts";
import { Reader } from "./reader.ts";

const PCM = 1;

/** Reads a WAV file of 16-bit samples. Stereo is mixed down, because the game places sounds itself. */
export function parseWav(bytes: Uint8Array): Clip {
  const r = new Reader(bytes);
  const tag = () => {
    const at = r.skip(4);
    return new TextDecoder("latin1").decode(bytes.subarray(at, at + 4));
  };
  if (tag() !== "RIFF" || (r.skip(4), tag()) !== "WAVE") throw new Error("This isn't a WAV file");
  let format: { channels: number; rate: number } | null = null;
  while (r.at + 8 <= bytes.length) {
    const kind = tag();
    const size = r.int();
    const start = r.at;
    if (kind === "fmt ") {
      const [coding, channels] = r.shorts(2);
      const rate = r.int();
      r.skip(6);
      const [bits] = r.shorts(1);
      if (coding !== PCM || bits !== 16 || channels < 1 || channels > 2) throw new Error("Only WAV files with 16-bit samples can be read");
      format = { channels, rate };
    } else if (kind === "data") {
      if (!format) throw new Error("The samples come before their format");
      const { channels, rate } = format;
      const view = new DataView(bytes.buffer, bytes.byteOffset + r.skip(size), size);
      const samples = new Int16Array(Math.floor(size / 2 / channels));
      for (let i = 0; i < samples.length; i++) {
        let sum = 0;
        for (let c = 0; c < channels; c++) sum += view.getInt16((i * channels + c) * 2, true);
        samples[i] = Math.round(sum / channels);
      }
      return { rate, samples };
    }
    r.at = start;
    // Odd sizes are padded.
    r.skip(Math.min(size + (size % 2), bytes.length - start));
  }
  throw new Error("The file has no samples");
}

/** Every file a pattern stands for: `#` is any number. */
function filesOf(pattern: string, names: readonly string[]): string[] {
  const name = new RegExp(`^${pattern.replace("#", "\\d+")}\\.wav$`);
  return names.filter((n) => name.test(n)).sort();
}

/** Packs the sounds in a list. Those without any file are left out, and the game does without them. */
export async function convertSounds(
  list: SoundList, library: Library, read: (file: string) => Promise<Uint8Array>, near?: string,
): Promise<Uint8Array> {
  const { names } = library;
  const sounds = new Map<string, Clip[]>();
  for (const [sound, patterns] of Object.entries(list)) {
    const clips: Clip[] = [];
    for (const pattern of patterns ?? []) {
      const files = filesOf(pattern, names);
      if (files.length === 0) console.log(`${pattern}.wav was not found, so "${sound}" does without it`);
      for (const file of files) {
        try {
          clips.push(parseWav(await read(library.find(file, near)!)));
        } catch (error) {
          console.log(`${file} is left out: ${error instanceof Error ? error.message : error}`);
        }
      }
    }
    if (clips.length > 0) sounds.set(sound, clips);
  }
  return packSounds(sounds);
}
