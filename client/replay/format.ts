import type { MapFile } from "../../shared/map-file";
import type { LevelRef, Mode, OwnState, ServerMessage, SnapMessage, Team } from "../../shared/protocol";

/** Bump this when messages or maps change in a way that makes older recordings play wrongly. */
export const REPLAY_VERSION = 1;

/** What the recording leaves out only matters to someone playing. */
export type ReplaySnap = Pick<SnapMessage, "t" | "tick" | "s" | "v"> & Partial<Pick<SnapMessage, "g" | "k" | "a" | "j" | "w" | "c" | "e">>;
export type ReplayMessage =
  | Extract<ServerMessage, { t: "roster" | "recruits" | "scenery" | "players" }>
  | ReplaySnap
  /** The player took over this soldier, or has none. */
  | { t: "mine"; id: OwnState["id"] | null };

/** Some seconds of a mission. */
export interface Part {
  /** The state at its start, for playback that begins here. */
  key: ReplayMessage[];
  messages: ReplayMessage[];
}

/** `left` is for players who left after dying, while the mission went on. */
export const OUTCOMES = ["won", "lost", "draw", "left"] as const;
export type Outcome = (typeof OUTCOMES)[number];

export interface ReplayInfo {
  version: number;
  mode: Mode;
  title: string;
  /** Id of the player who recorded it, and their side. */
  you: number;
  team: Team;
  /** When it was recorded, in milliseconds. */
  at: number;
  outcome: Outcome;
  /** First and last server tick. */
  from: number;
  to: number;
  /** Ticks at which the player went down. */
  deaths: number[];
}

export interface ReplayHeader extends ReplayInfo {
  /** Names a level by its id, and never holds any of it. */
  map: MapFile | LevelRef;
  parts: { from: number; to: number; bytes: number }[];
}
