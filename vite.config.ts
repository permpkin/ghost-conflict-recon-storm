import { defineConfig } from "vite";

export default defineConfig({
  // In development Vite serves the client and passes sockets to `wrangler dev`.
  server: { proxy: { "/ws": { target: "http://localhost:8787", ws: true } } },
  build: { chunkSizeWarningLimit: 900 },
});
