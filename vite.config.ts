import { defineConfig } from "vite";

export default defineConfig({
  // In development Vite serves the client and passes sockets and saved maps to `wrangler dev`.
  server: {
    proxy: { "/ws": { target: "http://localhost:8787", ws: true }, "/api": { target: "http://localhost:8787" }, "/auth": { target: "http://localhost:8787" } },
  },
  build: { chunkSizeWarningLimit: 900, rolldownOptions: { input: ["index.html", "editor.html"] } },
});
