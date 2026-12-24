import { mapProblems } from "../../shared/map-build";
import type { MapFile } from "../../shared/map-file";

// Runs as a worker, so that finding paths across a big map never holds up drawing.
self.addEventListener("message", ({ data }: MessageEvent<{ id: number; file: MapFile }>) => {
  self.postMessage({ id: data.id, problems: mapProblems(data.file) });
});
