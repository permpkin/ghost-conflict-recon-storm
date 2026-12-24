// Runs a script that shares code with the game: node tools/run.mjs <script> [arguments]
import path from "node:path";
import { runnerImport } from "vite";

const [script] = process.argv.splice(2, 1);
await runnerImport(path.resolve(script), { configFile: false, logLevel: "error" });
