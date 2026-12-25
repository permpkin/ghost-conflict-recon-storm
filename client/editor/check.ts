import type { Level } from "../../shared/level";
import { levelProblems } from "../../shared/level-edit";
import { mapProblems } from "../../shared/map-build";
import { isLevelEdit, type SavedFile } from "../../shared/map-file";
import { fetchLevel } from "../local-files";

/** The level looked at last. It takes a while to read. */
let known: { id: string; level: Promise<Level> } | null = null;

async function problemsOf(file: SavedFile): Promise<string[]> {
  if (!isLevelEdit(file)) return mapProblems(file);
  if (known?.id !== file.level) known = { id: file.level, level: fetchLevel(file.level) };
  return levelProblems(await known.level, file);
}

// Runs as a worker, so that finding paths across a big map never holds up drawing.
self.addEventListener("message", ({ data }: MessageEvent<{ id: number; file: SavedFile }>) => {
  problemsOf(data.file).then(
    (problems) => self.postMessage({ id: data.id, problems }),
    // Thrown again outside the promise, so that it reaches the page as an error of this worker.
    (error: unknown) => setTimeout(() => { throw error; }),
  );
});
