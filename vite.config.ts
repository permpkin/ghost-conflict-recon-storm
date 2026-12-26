import { createReadStream, existsSync } from "node:fs";
import { cp } from "node:fs/promises";
import path from "node:path";
import { defineConfig, type Plugin } from "vite";

const ASSETS = path.join(import.meta.dirname, ".local/assets");

/**
 * Serves files converted from the player's own copy of Ghost Recon under /local, for playing at home.
 * They are not ours to publish, so they only ever reach `.local/site`, never `dist`, which is what gets deployed.
 */
const localAssets = (home: boolean): Plugin => ({
  name: "local-assets",
  configureServer(server) {
    server.middlewares.use("/local", (request, response, next) => {
      const file = path.join(ASSETS, path.normalize(decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname)));
      if (!file.startsWith(ASSETS + path.sep) || !/\.(glb|png)$/.test(file) || !existsSync(file)) return next();
      createReadStream(file).on("error", next).pipe(response);
    });
  },
  async writeBundle({ dir }) {
    if (home && dir && existsSync(ASSETS)) await cp(ASSETS, path.join(dir, "local"), { recursive: true });
  },
});

export default defineConfig(({ mode }) => {
  const home = mode === "home";
  return {
    plugins: [localAssets(home)],
    // In development Vite serves the client and passes sockets and saved maps to `wrangler dev`.
    server: {
      proxy: { "/ws": { target: "http://localhost:8787", ws: true }, "/api": { target: "http://localhost:8787" }, "/auth": { target: "http://localhost:8787" } },
    },
    build: {
      ...(home ? { outDir: ".local/site", emptyOutDir: true } : {}),
      chunkSizeWarningLimit: 900,
      rolldownOptions: { input: ["index.html", "editor.html", ...(home ? ["level-editor.html"] : [])] },
    },
  };
});
