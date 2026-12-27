import type { GameMap } from "../map";
import { buildMap } from "../map-build";
import type { MapFile } from "../map-file";
import { city } from "./city";
import { debug } from "./debug";
import { desert } from "./desert";
import { forest } from "./forest";
import { swamp } from "./swamp";

/** Maps that ship with the game. They use the same format as player maps, so the editor can open them. */
export const BUILT_IN = { desert, forest, swamp, city } satisfies Record<string, () => MapFile>;
export type BuiltInId = keyof typeof BUILT_IN;
export const BUILT_IN_IDS = Object.keys(BUILT_IN) as BuiltInId[];
export const isBuiltIn = (id: string): id is BuiltInId => Object.hasOwn(BUILT_IN, id);

/** The debug map: always one commander in a sandbox. It has nothing on it, so it isn't among the maps to play. */
export const SANDBOX_ID = "debug";
export const sandboxMap = debug;

/** Saved maps are named by a random UUID. */
export const isSavedId = (id: string) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id);

export { desert };
export const createDesertMap = (): GameMap => buildMap(desert());
