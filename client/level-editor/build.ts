import { type LevelInfo, packLevel, parseLevel } from "../../shared/level";
import { buildLevel } from "../../shared/level-build";
import type { LevelSource } from "../../shared/level-source";

export interface BuildJob {
  id: number;
  source: LevelSource;
  info: LevelInfo;
  /** The level it was opened from, packed. */
  before: ArrayBuffer | null;
}
export interface BuildAnswer {
  id: number;
  /** The packed level, or null when there are problems. */
  level: Uint8Array | null;
  problems: string[];
  notes: string[];
}

// Runs as a worker, because finding every place to walk takes seconds on a big level.
self.addEventListener("message", ({ data: { id, source, info, before } }: MessageEvent<BuildJob>) => {
  const { level, problems, notes } = buildLevel(source, info, before && parseLevel("", before));
  self.postMessage({ id, level: level && packLevel(level), problems, notes } satisfies BuildAnswer);
});
