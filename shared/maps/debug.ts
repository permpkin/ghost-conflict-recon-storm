import type { MapFile } from "../map-file";
import { sketch } from "./sketch";

/** Flat and empty. Matches here are a sandbox: one commander, who puts everything on the map while it runs. */
export const debug = (): MapFile =>
  sketch({
    name: "Debug map", biome: "desert", hour: 12, size: 240, relief: 12, water: null, height: () => 6,
    paint: () => [["dirt", 1]],
    zones: [],
    spawns: [{ x: 0, z: 60, yaw: 0 }, { x: 0, z: -60, yaw: Math.PI }],
    vehicles: [],
  });
