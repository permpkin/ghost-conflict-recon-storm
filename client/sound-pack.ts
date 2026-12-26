/** Sounds in one file, at 4 bits per sample (IMA ADPCM), which every browser can be taught to read the same way. */

const MAGIC = "GRSN";

/** One channel of 16-bit samples. */
export interface Clip {
  rate: number;
  samples: Int16Array;
}

export interface PackedClip {
  rate: number;
  length: number;
  /** The first sample, and where in STEPS its changes start. */
  first: number;
  step: number;
  data: Uint8Array;
}

/** What the header says about a clip: rate, length, first, step, and where its data starts. */
type Row = [rate: number, length: number, first: number, step: number, at: number];

const STEPS = [7];
while (STEPS.length < 89) STEPS.push(Math.min(32767, Math.floor(STEPS[STEPS.length - 1] * 1.1) + (STEPS.length < 9 ? 1 : 0)));
const SHIFTS = [-1, -1, -1, -1, 2, 4, 6, 8];

const limit = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const dataSize = (length: number) => Math.ceil(Math.max(0, length - 1) / 2);

/** How far a code moves from one sample to the next. */
const moveOf = (code: number, step: number) => ((code & 8 ? -1 : 1) * STEPS[step] * ((code & 7) * 2 + 1)) / 8;

function follow(value: number, step: number, code: number): [value: number, step: number] {
  return [limit(Math.round(value + moveOf(code, step)), -32768, 32767), limit(step + SHIFTS[code & 7], 0, STEPS.length - 1)];
}

function encode(samples: Int16Array, step: number, length = samples.length): { data: Uint8Array; error: number } {
  const data = new Uint8Array(dataSize(length));
  let value = samples[0] ?? 0;
  let error = 0;
  for (let i = 1; i < length; i++) {
    const wanted = samples[i] - value;
    const code = Math.min(7, Math.floor((Math.abs(wanted) * 4) / STEPS[step])) | (wanted < 0 ? 8 : 0);
    [value, step] = follow(value, step, code);
    error += (samples[i] - value) ** 2;
    data[(i - 1) >> 1] |= code << (i % 2 ? 0 : 4);
  }
  return { data, error };
}

/** Gunshots are loudest at once, so each clip starts with the step that fits it best. */
function pack({ rate, samples }: Clip): PackedClip {
  const errors = STEPS.map((_, step) => encode(samples, step, Math.min(samples.length, 64)).error);
  const step = errors.indexOf(Math.min(...errors));
  return { rate, length: samples.length, first: samples[0] ?? 0, step, data: encode(samples, step).data };
}

/** From -1 to 1. */
export function decode({ length, first, step, data }: PackedClip): Float32Array<ArrayBuffer> {
  const out = new Float32Array(length);
  let value = first;
  if (length > 0) out[0] = value / 32768;
  for (let i = 1; i < length; i++) {
    [value, step] = follow(value, step, (data[(i - 1) >> 1] >> (i % 2 ? 0 : 4)) & 15);
    out[i] = value / 32768;
  }
  return out;
}

export function packSounds(sounds: ReadonlyMap<string, readonly Clip[]>): Uint8Array {
  const rows: Record<string, Row[]> = {};
  const parts: Uint8Array[] = [];
  let at = 0;
  for (const [name, clips] of sounds) {
    rows[name] = clips.map((clip) => {
      const { rate, length, first, step, data } = pack(clip);
      parts.push(data);
      at += data.length;
      return [rate, length, first, step, at - data.length];
    });
  }
  const header = new TextEncoder().encode(JSON.stringify(rows));
  const file = new Uint8Array(8 + header.length + at);
  file.set(new TextEncoder().encode(MAGIC));
  new DataView(file.buffer).setUint32(4, header.length, true);
  file.set(header, 8);
  let end = 8 + header.length;
  for (const part of parts) {
    file.set(part, end);
    end += part.length;
  }
  return file;
}

export function readSounds(file: ArrayBuffer): Map<string, PackedClip[]> {
  const magic = new TextDecoder("latin1").decode(file.slice(0, 4));
  if (magic !== MAGIC) throw new Error("This isn't a file of sounds");
  const size = new DataView(file).getUint32(4, true);
  const rows = JSON.parse(new TextDecoder().decode(new Uint8Array(file, 8, size))) as Record<string, Row[]>;
  const read = ([rate, length, first, step, at]: Row): PackedClip => ({
    rate, length, first, step, data: new Uint8Array(file, 8 + size + at, dataSize(length)),
  });
  return new Map(Object.entries(rows).map(([name, list]) => [name, list.map(read)]));
}
