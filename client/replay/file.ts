import { isHeader, isPart } from "./check";
import { type Part, REPLAY_VERSION, type ReplayHeader } from "./format";

/**
 * A replay file is `MAGIC`, the length of the packed header as 32 bits, the header, then the parts. Header and parts are
 * JSON in gzip. Every part begins with the whole state at its start, so playback can begin at any of them.
 */
export const REPLAY_EXTENSION = ".gcreplay";
const MAGIC = "GCREPLAY";

/** For problems with a replay, in words for the player. */
export class ReplayError extends Error {}
export const DAMAGED = "This replay is damaged and can't be played";
const NOT_ONE = "That file isn't a replay";

/** Files are untrusted, and a few packed bytes can unpack to gigabytes. */
const MAX_FILE = 256 * 2 ** 20;
const MAX_HEADER = 4 * 2 ** 20;
const MAX_PART = 64 * 2 ** 20;

export const pack = async (text: string): Promise<Blob> =>
  new Response(new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"))).blob();

async function unpack(packed: Blob, limit: number): Promise<unknown> {
  const decoder = new TextDecoder();
  let [text, size] = ["", 0];
  const reader = packed.stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(text + decoder.decode());
      size += value.byteLength;
      if (size > limit) throw new ReplayError(DAMAGED);
      text += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    // Stops unpacking. It already failed, so how it stops doesn't matter.
    reader.cancel().catch(() => undefined);
    throw error instanceof ReplayError ? error : new ReplayError(DAMAGED, { cause: error });
  }
}

export async function writeReplay(header: ReplayHeader, parts: Blob[]): Promise<Blob> {
  const packed = await pack(JSON.stringify(header));
  return new Blob([MAGIC, new Uint32Array([packed.size]), packed, ...parts], { type: "application/octet-stream" });
}

/** A replay whose header is checked. Each part is checked when it is read. */
export class ReplayFile {
  private constructor(
    readonly header: ReplayHeader,
    readonly blob: Blob,
    private readonly starts: number[],
  ) {}

  static async open(file: Blob): Promise<ReplayFile> {
    const lead = MAGIC.length + 4;
    if (file.size < lead || (await file.slice(0, MAGIC.length).text()) !== MAGIC) throw new ReplayError(NOT_ONE);
    if (file.size > MAX_FILE) throw new ReplayError("That replay is too large to open");
    const size = new DataView(await file.slice(MAGIC.length, lead).arrayBuffer()).getUint32(0, true);
    const header = await unpack(file.slice(lead, lead + size), MAX_HEADER);
    const { version } = (header ?? {}) as Partial<ReplayHeader>;
    if (typeof version === "number" && version !== REPLAY_VERSION) throw new ReplayError("This replay is from another version of the game");
    if (!isHeader(header)) throw new ReplayError(DAMAGED);
    const starts: number[] = [];
    let at = lead + size;
    for (const part of header.parts) {
      starts.push(at);
      at += part.bytes;
    }
    if (at !== file.size) throw new ReplayError(DAMAGED);
    return new ReplayFile(header, file, starts);
  }

  async read(index: number): Promise<Part> {
    const span = this.header.parts[index];
    const start = this.starts[index];
    const part = await unpack(this.blob.slice(start, start + span.bytes), MAX_PART);
    if (!isPart(part, span)) throw new ReplayError(DAMAGED);
    return part;
  }
}
