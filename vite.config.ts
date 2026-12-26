import { constants, createReadStream, existsSync } from "node:fs";
import { cp } from "node:fs/promises";
import path from "node:path";
import { defineConfig, type Plugin } from "vite";

const ASSETS = path.join(import.meta.dirname, ".local/assets");

/** Serves files converted from Ghost Recon under /local, and puts them in every build made on a computer that has them. */
const localAssets = (): Plugin => ({
  name: "local-assets",
  configureServer(server) {
    server.middlewares.use("/local", (request, response, next) => {
      const file = path.join(ASSETS, path.normalize(decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname)));
      if (!file.startsWith(ASSETS + path.sep) || !/\.(glb|png|bin)$/.test(file) || !existsSync(file)) return next();
      createReadStream(file).on("error", next).pipe(response);
    });
  },
  async writeBundle({ dir }) {
    if (dir && existsSync(ASSETS)) await cp(ASSETS, path.join(dir, "local"), { recursive: true, mode: constants.COPYFILE_FICLONE });
  },
});

export default defineConfig(({ mode, command }) => {
  const home = mode === "home";
  return {
    plugins: [localAssets()],
    define: { "import.meta.env.VITE_CONVERTED": command === "build" && existsSync(ASSETS) },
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
