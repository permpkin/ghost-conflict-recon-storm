import { describe, expect, it } from "vitest";
import { decode, packSounds, readSounds } from "../client/sound-pack";
import { Library } from "../tools/ghost-recon/library";
import { convertSounds, parseWav } from "../tools/ghost-recon/sound";

const RATE = 22050;
/** A bang: loud at once, then dying away. */
const bang = Int16Array.from({ length: 4001 }, (_, i) => 30000 * Math.exp(-i / 900) * Math.cos(i / 6));

function wav(samples: Int16Array, channels = 1, bits = 16): Uint8Array {
  const file = Buffer.alloc(56 + samples.byteLength);
  file.write("RIFF\0\0\0\0WAVEfmt ", "latin1");
  file.writeUInt32LE(16, 16);
  file.writeUInt16LE(1, 20);
  file.writeUInt16LE(channels, 22);
  file.writeUInt32LE(RATE, 24);
  file.writeUInt16LE(bits, 34);
  // A part nobody needs, of an odd size.
  file.write("junk", 36, "latin1");
  file.writeUInt32LE(3, 40);
  file.write("data", 48, "latin1");
  file.writeUInt32LE(samples.byteLength, 52);
  Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength).copy(file, 56);
  return file;
}
const open = (file: Uint8Array) => readSounds(file.slice().buffer as ArrayBuffer);

describe("original sounds", () => {
  it("come out of the pack as they went in", () => {
    const quiet = Int16Array.from({ length: 300 }, (_, i) => 200 * Math.sin(i / 9));
    const sounds = open(packSounds(new Map([["bang", [{ rate: RATE, samples: bang }]], ["both", [{ rate: 11025, samples: quiet }, { rate: RATE, samples: bang.slice(0, 1) }]]])));
    const [clip] = sounds.get("bang")!;
    expect(clip.rate).toBe(RATE);
    const out = decode(clip);
    expect(out.length).toBe(bang.length);
    const error = Math.hypot(...out.map((v, i) => v - bang[i] / 32768)) / Math.hypot(...[...bang].map((v) => v / 32768));
    expect(error).toBeLessThan(0.05);
    // The very start of a shot is what makes it sound like one.
    expect(Math.max(...out.slice(0, 40).map((v, i) => Math.abs(v - bang[i] / 32768)))).toBeLessThan(0.12);
    expect(sounds.get("both")!.map((c) => [c.rate, decode(c).length])).toEqual([[11025, 300], [RATE, 1]]);
  });

  it("are read from WAV files, mixed down from stereo", () => {
    expect(parseWav(wav(bang))).toEqual({ rate: RATE, samples: bang });
    expect([...parseWav(wav(Int16Array.of(100, 300, -50, 50), 2)).samples]).toEqual([200, 0]);
  });

  it("are refused when broken or in another form", () => {
    expect(() => parseWav(wav(bang).subarray(0, 500))).toThrow("ends too early");
    expect(() => parseWav(wav(bang, 1, 8))).toThrow("16-bit");
    expect(() => parseWav(Buffer.from("not a sound at all"))).toThrow("isn't a WAV");
    expect(() => readSounds(new ArrayBuffer(20))).toThrow("isn't a file of sounds");
  });

  it("are found by name and number, nearest to the game that asks", async () => {
    const files = ["Origmiss/Sound/Ouch1.wav", "Origmiss/Sound/ouch12.wav", "Origmiss/Sound/ouch_loud.wav", "mods/Mp1/Sound/ouch1.wav"].map((f) => `/x/${f}`);
    const read: string[] = [];
    const load = async (file: string) => (read.push(file), wav(bang));
    const sounds = open(await convertSounds({ "pain:1": ["ouch#"], fall: ["missing"] }, new Library(files), load, "/x/mods/Mp1/Map/a.map"));
    expect([...sounds.keys()]).toEqual(["pain:1"]);
    expect(read).toEqual([files[3], files[1]]);
  });
});
