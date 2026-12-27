import type { Weather } from "./conditions";
import type { Difficulty } from "./difficulty";
import type { DiveKind } from "./dive";
import { type Outfit, type Outfits, parseOutfits, type Role, SQUAD_ROLES } from "./loadout";
import type { Torn } from "./ballistics";
import type { Biome } from "./map";
import type { LevelEdit, MapFile } from "./map-file";
import type { Vec3 } from "./math";
import type { GroundRow } from "./ground";
import { parseSpawnable, type PropChange, REMOVABLE, type Removable, type Spawnable } from "./sandbox";
import type { Break, SceneryRow } from "./scenery";
import {
  ALL_BUTTONS,
  type Body,
  type HitZone,
  type Input,
  type LifeId,
  type StanceId,
} from "./soldier";
import type { VehicleStatusId } from "./fleet";
import type { VehicleState } from "./vehicle";
import type { Wind } from "./wind";

export const MODES = ["coop", "waves", "versus"] as const;
export type Mode = (typeof MODES)[number];
export type Team = 0 | 1;
/** `man` is a gun somebody set up, and `ride` a vehicle. Whoever is at the wheel drives to where `go` says. `grab` is an enemy to sneak up on, and `hide` a dead one to drag out of sight. */
export const ORDERS = ["follow", "hold", "go", "man", "ride", "grab", "hide"] as const;
export type Order = (typeof ORDERS)[number];

/** A gun to man, a vehicle to get into, an enemy to grab, or a body to hide. Without a seat, any will do. */
export type Station = { kind: "man"; on: number } | { kind: "grab"; on: number } | { kind: "hide"; on: number } | { kind: "ride"; on: number; seat: number | null };
export type Phase = "playing" | "won0" | "won1" | "draw";
export const TEAM_NAMES = ["Alpha", "Bravo"] as const;
/** Squads share orders, and their AI follows its own people. */
export const SQUAD_SIZE = SQUAD_ROLES.length;

/** Most squads on a side with places for this many people. In small matches everyone can lead their own. */
export const mostSquads = (places: number): number => Math.max(4, places / SQUAD_SIZE);

/** A versus match goes to the first side to win this many rounds, or the leader after `MAX_ROUNDS`. */
export const ROUNDS_TO_WIN = 3;
export const MAX_ROUNDS = 7;
export const ROUND_SECONDS = 300;

/** Id used where no player is meant, such as an AI soldier's controller. */
export const NOBODY = 0;

/** Snapshots go out every second tick (15 per second). */
export const SNAPSHOT_EVERY = 2;
export const MAX_MESSAGE_BYTES = 16_384;
/** Most AI soldiers one browser runs: a full match with one person in it, and the enemies. */
export const MAX_AI = 128;

/** Places for players in a match. AI takes those nobody has. Versus splits them over both sides. */
export const MATCH_SIZES = [1, 4, 8, 16, 32, 64] as const;
export type MatchSize = (typeof MATCH_SIZES)[number];
/** Smallest size of each mode with other people, and what a match gets when nobody chose one. */
export const DEFAULT_SIZE: Record<Mode, MatchSize> = { coop: 4, waves: 4, versus: 8 };

/** Most squads one player commands in single player. */
export const MOST_COMMANDED = 4;

/** The size of a single-player match, which nobody can join. There is no versus alone. */
export const ALONE = 1;

/** The size asked for, or the mode's usual one when that isn't possible. */
export const matchSize = (mode: Mode, asked: unknown): MatchSize =>
  MATCH_SIZES.find((n) => n === Number(asked) && (n >= DEFAULT_SIZE[mode] || (n === ALONE && mode !== "versus"))) ?? DEFAULT_SIZE[mode];

/** Who is in each squad: those asked for, as in "assault,medic", in single player. Everyone else gets all four. */
export function squadRoles(size: MatchSize, asked: string | null): readonly Role[] {
  const wanted = asked?.split(",") ?? [];
  const roles = SQUAD_ROLES.filter((r) => wanted.includes(r));
  return roles.length > 0 && size === ALONE ? roles : SQUAD_ROLES;
}

/** How many squads a single-player match has, all of them the player's. Other matches decide for themselves. */
export function squadCount(size: MatchSize, asked: string | null): number {
  const n = Number(asked);
  return size === ALONE && Number.isInteger(n) && n >= 1 && n <= MOST_COMMANDED ? n : 1;
}

/** Inputs a player sends at once. Large matches send fewer, larger messages, because servers limit how many they take. */
export const inputsPerMessage = (size: MatchSize): number => (size > 32 ? 3 : size > 16 ? 2 : 1);
export const MAX_INPUTS = 3;

/** How good an enemy from a wave is. */
export interface WaveTraits {
  /** 0 for the first wave, 1 at their best. */
  skill: number;
  /** Most grenades any of them carries, whatever the difficulty. */
  grenades: number;
}

/** Progress in wave mode. */
export interface WaveRow {
  /** The wave under way, or the last one beaten during a break. */
  n: number;
  /** Enemies still to beat, including those on their way. */
  left: number;
  /** Seconds until the next wave, or null during one. */
  next: number | null;
}

export interface RosterEntry {
  id: number;
  team: Team;
  role: Role;
  outfit: Outfit;
  name: string;
  /** Number of their squad on their side. Placed enemies and waves have none. */
  squad?: number;
  /** Centre and radius the AI patrols. Only enemies in co-op have one. */
  zone?: { x: number; y?: number; z: number; radius: number };
  /** Carries a radio, and can call in enemies from further away. */
  radio?: boolean;
  /** Index of the map route this enemy follows. */
  route?: number;
  /** Id of the vehicle this enemy crews. */
  crew?: number;
  /** Grenades a placed enemy had when this was sent. */
  grenades?: number;
  /** Came with a wave, and always heads for the squad. */
  wave?: WaveTraits;
}

/** What a player has done in the current match. */
export interface Tally {
  name: string;
  team: Team;
  kills: number;
  /** Times this player went down. */
  downs: number;
  revives: number;
}

export interface PlayerInfo extends Tally {
  id: number;
  /** Side this player moves to when the next round starts. */
  next: Team | null;
  /** The squad they chose. They fight with another while there is no room in it, or until it joins next round. */
  squad: number;
  /** They command from above, and have no soldier. */
  commands: boolean;
  /**
   * Squads whose AI carries out their orders without them on the ground: the one they command, or in single player
   * every squad except the one they fight in.
   */
  leads: readonly number[];
  /** How many others want this player removed. */
  votes: number;
}

/**
 * A finished match. In co-op and waves, team 0 is the squad and every mission is a match. In waves, the first
 * number of the score is the wave they reached.
 */
export interface MatchSummary {
  id: string;
  mode: Mode;
  map: string;
  /** Missing from matches kept in the browser before there was a choice. */
  difficulty?: Difficulty;
  open: boolean;
  ended: number;
  seconds: number;
  winner: Team | null;
  score: [number, number];
  players: Tally[];
  /** Index of the reader in `players`. */
  you: number | null;
}

/** One public match that is running now. */
export interface RoomInfo {
  room: string;
  mode: Mode;
  map: string;
  difficulty: Difficulty;
  players: number;
  max: number;
  round: number;
  score: [number, number];
}

/**
 * Why someone is connecting. `private` and `public` open the match when nobody is there yet.
 * `listed` comes from the public list and only joins a match that is still running.
 */
export const VISITS = ["private", "public", "listed"] as const;
export type Visit = (typeof VISITS)[number];

export interface Me {
  account: { name: string } | null;
  /** Ways to sign in that this server is set up for. */
  providers: { id: string; label: string }[];
}

/**
 * [id, x, y, z, yaw, pitch, stance, life, buttons, hp, controller, reloading, useProgress,
 *  lean, twist, tilt, stagger, knock, fall, coverX, coverZ, seen, dive, seconds into the dive, rise,
 *  one more than the id of who they hold, or the same below zero for who holds them, injured limbs from `injuries()`,
 *  grenades they carry]
 * When `seen` is 0 our side can't see this enemy, or they aren't on the map, and everything except id, life and controller is blank.
 */
export type SoldierRow = [
  number, number, number, number, number, number,
  StanceId, LifeId, number, number, number, 0 | 1, number,
  number, number, number, number, number, number, number, number, 0 | 1,
  DiveKind, number, number, number, number, number,
];

/** A row as it is sent, followed by the ticks since the copy before it was right, and the ticks between updates from now on. */
export type Update<R extends unknown[]> = [...R, number, number];

/** Rough direction in eighths of a turn and distance in metres of an enemy nearby but out of sight. */
export type HeardRow = [number, number];

/** [id, kind, x, y, z, qx, qy, qz, qw, steer, hp 0-1, status, soldier in each seat, popped tyre bits, broken window bits] */
export type VehicleRow = [
  number, number, number, number, number, number, number, number, number, number, number,
  VehicleStatusId, (number | null)[], number, number,
];

/**
 * [soldier, index into ORDERS, player who gave it, x, z, yaw to watch or null, id of the gun, vehicle or enemy, seat, y or null,
 * places to go to after that, 1 to hurry]. Soldiers on plain follow are left out.
 */
export type OrderRow = [
  number, number, number, number, number, number | null, number | null, number | null, number | null,
  [x: number, y: number, z: number][],
  0 | 1,
];
/** Most places one soldier can be sent to in a row. */
export const MAX_STOPS = 12;

/**
 * What an alerted enemy knows: [soldier, x, z, seconds since a player was there, index into MOODS,
 * seconds until their radio call goes out or null, y on levels or null, how sure they are from 0 to 1].
 */
export type AlertRow = [number, number, number, number, 0 | 1 | 2 | 3, number | null, number | null, number];
/** Checking out a noise, looking for a player they lost or were told about, looking right at one, or shot at without knowing where from. */
export const MOODS = ["curious", "hunting", "watching", "confused"] as const;

/**
 * `spotted` is only for a while. `monitor` keeps an eye on them, and teammates leave them alone. `kill` has teammates aim at
 * them and wait for the go code.
 */
export const TARGET_KINDS = ["spotted", "monitor", "kill"] as const;
export type TargetKind = (typeof TARGET_KINDS)[number];
/**
 * An enemy a squad has marked: [enemy, index into TARGET_KINDS, side that marked them, its squad or -1 for all of them,
 * player who did or 0, soldier who did or null, x, y, z where last seen, seconds since then, 1 after the go code,
 * AI soldiers who are to kill them].
 */
export type TargetRow = [number, number, Team, number, number, number | null, number, number, number, number, 0 | 1, number[]];

/** Whether a mark is for the people of this squad. */
export const isTargetOf = ([, , team, squad]: TargetRow, of: { team: Team; squad?: number }): boolean =>
  team === of.team && of.squad !== undefined && (squad < 0 || squad === of.squad);

/** What an enemy is busy with: [soldier, index into JOBS, stage, x, z, y on levels or null, what or who it is about or null]. */
export type JobRow = [number, number, 0 | 1, number, number, number | null, number | null];
/** [soldier, 1 when something happened, 2 on alert with the gun up]. Everyone else is at ease. */
export type PostureRow = [number, 1 | 2];
/** [alert level, 1 when nothing has happened for a while, so that it will fall] */
export type AlarmRow = [level: 0 | 1 | 2 | 3, calm: 0 | 1];

/** A box enemies carry about: [id, x, y, z, soldier carrying it or null] */
export type CargoRow = [number, number, number, number, number | null];

/** [id, x, y, z] */
export type GrenadeRow = [number, number, number, number];

/** [id, index into KIT_KINDS, x, y, z, yaw it was set up in, aim yaw, aim pitch, hp 0-1, rounds left, soldier manning it] */
export type GunRow = [number, number, number, number, number, number, number, number, number, number, number | null];

/** Everything that comes out of supply crates. */
export interface ArmsState {
  /** Kits left in each of the map's crates. */
  stock: number[];
  /** [soldier, index into KIT_KINDS, rounds] for everyone carrying a kit. */
  loads: [number, number, number][];
  guns: GunRow[];
}

/** Where soldiers were sent. `to` lists the AI soldiers, or the one person it was shown to. */
export interface Mark {
  id: number;
  by: number;
  to: number[];
  x: number;
  y: number;
  z: number;
  /** Places they still pass on the way there. */
  via: Vec3[];
  /** Which way to watch from there, or null when nobody said. */
  yaw: number | null;
  /** The gun, vehicle or enemy it is on, or null for a place on the ground. */
  station: Station | null;
  /** Go there in a hurry. */
  fast: boolean;
}

export type GameEvent =
  /**
   * `mounted` marks a shot from a gun somebody set up, not from their own weapon. `quiet` is how far a silenced one can be heard,
   * in metres.
   */
  | { k: "shot"; id: number; from: [number, number, number]; to: [number, number, number]; hit: string; mounted?: true; quiet?: number }
  /** A mortar shell left the barrel. Clients fly it themselves. */
  | { k: "launch"; id: number; from: Vec3; v: Vec3 }
  /** `kit` is an index into KIT_KINDS. */
  | { k: "gun"; did: "placed" | "wrecked"; kit: number; at: Vec3 }
  | {
      k: "hit";
      id: number;
      by: number;
      zone: HitZone;
      dmg: number;
      at: [number, number, number];
      dir: [number, number, number];
      force: number;
      /** The hit killed them and took this off. */
      torn?: Torn;
    }
  | { k: "down"; id: number; by: number; dead: boolean; zone: HitZone }
  | { k: "revived"; id: number; by: number }
  | { k: "throw"; id: number }
  /** An enemy tells the others nearby about a player. */
  | { k: "shout"; id: number }
  /** A radio call went out, or was cut off. */
  | { k: "radio"; id: number; sent: boolean }
  /** An enemy gave up the search, and sent the others back to what they were doing. */
  | { k: "clear"; id: number }
  | ({ k: "break" } & Break)
  /** An explosion. Its breaks follow as separate events. */
  | { k: "blast"; at: Vec3; radius: number; by: number }
  /** The ground sank. Depths are totals, not changes. */
  | { k: "dig"; rows: GroundRow[] }
  /** Something solid was hit too softly to break. */
  | { k: "bump"; piece: number; at: Vec3; push: Vec3 };

export interface OwnState extends Body {
  id: number;
  /** Last input of ours that the server applied. */
  ack: number;
}

/** What the player knows about the match right now. */
export interface Snapshot {
  tick: number;
  /** The player whose browser runs the AI, for each side. */
  hosts: [number, number];
  phase: Phase;
  score: [number, number];
  /** This round decided the match. */
  over: boolean;
  /** Seconds left in the round, or null when it isn't timed. */
  left: number | null;
  wave: WaveRow | null;
  /** By soldier id. Those far away can be up to half a second old. */
  s: SoldierRow[];
  g: GrenadeRow[];
  a: AlertRow[];
  j: JobRow[];
  /** Enemies who aren't at ease. */
  w: PostureRow[];
  /** How bad the enemies think it is, in co-op. */
  alarm: AlarmRow | null;
  c: CargoRow[];
  e: GameEvent[];
  /** By vehicle id. */
  v: VehicleRow[];
  k: ArmsState;
  me: OwnState | null;
  /** The vehicle this player is driving. */
  car: VehicleState | null;
  /** Orders for our own squad, and for any team whose AI we run. */
  orders: OrderRow[];
  heard: HeardRow[];
  marks: Mark[];
  /** Enemies marked by our own squad, and by any side whose AI we run. */
  targets: TargetRow[];
}

/** Rows that are due for this player, and other fields only when they changed. `Timeline` puts them back together. */
export type SnapMessage = { t: "snap"; tick: number; s: Update<SoldierRow>[]; v: Update<VehicleRow>[] } & Partial<
  Omit<Snapshot, "tick" | "s" | "v">
>;

/** Stands for a converted level, whose files each player's browser fetches by itself. */
export interface LevelRef {
  name: string;
  level: string;
  /** What an edited version puts in place of the level's own contents. */
  edit?: LevelEdit;
  /** Which version of a level from the 3D editor. */
  stamp?: number;
  /** Time and weather of this match, when they aren't the level's own. */
  hour?: number;
  weather?: Weather;
  /** Missing from older replays. */
  wind?: Wind;
}

export type ServerMessage =
  | { t: "welcome"; you: number; room: string; mode: Mode; size: MatchSize; roles: readonly Role[]; difficulty: Difficulty; commanders: boolean; sandbox: boolean; open: boolean; invite: string; tick: number; map: MapFile | LevelRef }
  /** Starts a round. The snapshot after it is complete. */
  | { t: "roster"; round: number; soldiers: RosterEntry[] }
  /** New people, who may take the places of some who are gone, or soldiers whose outfit changed. */
  | { t: "recruits"; soldiers: RosterEntry[] }
  /** All damage so far. Follows every roster. */
  | { t: "scenery"; rows: SceneryRow[]; ground: GroundRow[] }
  /** What was put on the debug map or taken off it, in order. */
  | { t: "props"; changes: PropChange[] }
  | { t: "players"; players: PlayerInfo[] }
  | { t: "result"; match: MatchSummary }
  | { t: "notice"; text: string }
  | SnapMessage;

/** What the AI host wants one soldier to do, and which opponent that soldier sees, if any. */
export interface AiInput {
  id: number;
  input: Input;
  sees: number | null;
  /** They only had a glimpse of that opponent, and lost sight before they were sure. */
  unsure?: boolean;
}

/** What soldiers are told. */
export type OrderMessage =
  | { t: "order"; order: "follow" | "hold"; to: number | null }
  | { t: "mark"; x: number; y: number; z: number; to: number | null; yaw: number | null; station: Station | null; fast: boolean }
  /** Send one AI teammate from place to place. */
  | { t: "path"; to: number; stops: Vec3[]; fast: boolean }
  /** Which way soldiers sent somewhere should watch from there: toward this point. */
  | { t: "face"; x: number; z: number; to: number | null }
  /** Mark an enemy, or unmark them with null. Of the teammates in `among`, or of all with null, one is told to kill them. */
  | { t: "target"; on: number; as: TargetKind | null; among: number[] | null }
  /** The go code, for everyone this player gave a target. */
  | { t: "go" };

/** Orders sent at once: somewhere to go and which way to face, for everyone a commander can have. */
export const MAX_ORDERS = MOST_COMMANDED * SQUAD_SIZE * 2;

export type ClientMessage =
  | OrderMessage
  /** Several orders, oldest first, so that commanding many soldiers doesn't take many messages. */
  | { t: "orders"; list: OrderMessage[] }
  /** Oldest first. `view` is what was on screen during the last one. */
  | { t: "in"; inputs: Input[]; view: number }
  | { t: "ai"; inputs: AiInput[] }
  | { t: "switch"; id: number }
  | { t: "team"; team: Team }
  /** Join a squad, or lead one of your own with null. */
  | { t: "squad"; squad: number | null }
  /** Command the squad from above, or go back to being one of its soldiers. */
  | { t: "command"; on: boolean }
  /** What a commander looks at. Sent all the time, because commanders have no inputs that show they are still there. */
  | { t: "look"; x: number; z: number }
  /** What the player picked for their squad, packed. */
  | { t: "outfits"; outfits: Outfits }
  /** Put something on the debug map, facing this way. */
  | { t: "spawn"; what: Spawnable; x: number; z: number; yaw: number }
  | { t: "unspawn"; kind: Removable; id: number }
  /** Take everything off the debug map. */
  | { t: "clear" }
  /** Vote to remove a player. */
  | { t: "remove"; id: number }
  | { t: "report"; id: number };

/** One entry in the list of saved maps. */
export interface MapInfo {
  id: string;
  name: string;
  biome: Biome;
  hour: number;
  size: number;
  enemies: number;
  /** Id of the converted level it is an edited version of, if any. */
  level: string | null;
  updated: number;
  /** Belongs to the account asking. */
  mine: boolean;
  /** Belongs to an account, so only that account can change it. */
  owned: boolean;
}

/** What a browser keeps after saving a map. The key allows changing it later. */
export interface SavedMap {
  id: string;
  key: string;
  /** In the public list, because it belongs to an account. */
  listed: boolean;
}

// -- Validation. Everything from a socket is untrusted. ----------------------

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const inRange = (v: unknown, lo: number, hi: number): v is number =>
  typeof v === "number" && v >= lo && v <= hi;
const isPosition = (v: unknown): v is number => inRange(v, -1000, 1000);
const isRecipient = (v: unknown): v is number | null => v === null || isId(v);
const isId = (v: unknown): v is number => Number.isInteger(v) && inRange(v, 0, 1e9);

/** Returns undefined for anything malformed. */
function parseStation(v: unknown): Station | null | undefined {
  if (v === null) return null;
  if (!isObject(v) || !isId(v.on)) return undefined;
  if (v.kind === "man" || v.kind === "grab" || v.kind === "hide") return { kind: v.kind, on: v.on };
  return v.kind === "ride" && isRecipient(v.seat) ? { kind: "ride", on: v.on, seat: v.seat } : undefined;
}

/** Wire form: [seq, mx, mz, yaw, pitch, buttons, stance] */
export const packInput = (i: Input): number[] => [
  i.seq,
  round(i.mx, 2),
  round(i.mz, 2),
  round(i.yaw, 4),
  round(i.pitch, 4),
  i.buttons,
  i.stance,
];

/** Wire form: [soldier, input, soldier it sees], and a 1 after that for a glimpse. */
export const packAi = ({ id, input, sees, unsure }: AiInput) => [id, packInput(input), sees, ...(unsure ? [1] : [])];

function parseInput(v: unknown): Input | null {
  if (!Array.isArray(v) || v.length !== 7) return null;
  const [seq, mx, mz, yaw, pitch, buttons, stance] = v as unknown[];
  if (
    !isId(seq) ||
    !inRange(mx, -1, 1) ||
    !inRange(mz, -1, 1) ||
    !inRange(yaw, -1e4, 1e4) ||
    !inRange(pitch, -1.5, 1.5) ||
    !isId(buttons) ||
    buttons > ALL_BUTTONS ||
    (stance !== 0 && stance !== 1 && stance !== 2)
  ) {
    return null;
  }
  return { seq, mx, mz, yaw, pitch, buttons, stance };
}

/** Returns null for anything malformed. */
function parseOrder(m: unknown): OrderMessage | null {
  if (!isObject(m)) return null;
  switch (m.t) {
    case "order":
      return (m.order === "follow" || m.order === "hold") && isRecipient(m.to)
        ? { t: "order", order: m.order, to: m.to }
        : null;
    case "mark": {
      const station = parseStation(m.station);
      return station !== undefined && isPosition(m.x) && isPosition(m.y) && isPosition(m.z) && isRecipient(m.to) &&
        (m.yaw === null || inRange(m.yaw, -7, 7))
        ? { t: "mark", x: m.x, y: m.y, z: m.z, to: m.to, yaw: m.yaw, station, fast: m.fast === true }
        : null;
    }
    case "path": {
      if (!isId(m.to) || !Array.isArray(m.stops) || m.stops.length === 0 || m.stops.length > MAX_STOPS) return null;
      const stops: Vec3[] = [];
      for (const p of m.stops as unknown[]) {
        if (!isObject(p) || !isPosition(p.x) || !isPosition(p.y) || !isPosition(p.z)) return null;
        stops.push({ x: p.x, y: p.y, z: p.z });
      }
      return { t: "path", to: m.to, stops, fast: m.fast === true };
    }
    case "face":
      return isPosition(m.x) && isPosition(m.z) && isRecipient(m.to) ? { t: "face", x: m.x, z: m.z, to: m.to } : null;
    case "target": {
      const kind = TARGET_KINDS.find((k) => k === m.as) ?? null;
      if (!isId(m.on) || (m.as !== null && kind === null)) return null;
      const { among } = m;
      if (among !== null && !(Array.isArray(among) && among.length <= MOST_COMMANDED * SQUAD_SIZE && among.every(isId))) return null;
      return { t: "target", on: m.on, as: kind, among };
    }
    case "go":
      return { t: "go" };
    default:
      return null;
  }
}

export function parseClientMessage(raw: string): ClientMessage | null {
  let m: unknown;
  try {
    m = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObject(m)) return null;
  switch (m.t) {
    case "in": {
      if (!Array.isArray(m.i) || m.i.length === 0 || m.i.length > MAX_INPUTS) return null;
      const inputs = (m.i as unknown[]).map(parseInput).filter((i) => i !== null);
      return inputs.length === m.i.length && inRange(m.v, 0, 1e9) ? { t: "in", inputs, view: m.v } : null;
    }
    case "ai": {
      if (!Array.isArray(m.i) || m.i.length > MAX_AI) return null;
      const inputs: AiInput[] = [];
      for (const row of m.i as unknown[]) {
        if (!Array.isArray(row) || !isId(row[0]) || !isRecipient(row[2]) || (row[3] !== undefined && row[3] !== 1)) return null;
        const input = parseInput(row[1]);
        if (!input) return null;
        inputs.push({ id: row[0], input, sees: row[2], ...(row[3] === 1 && { unsure: true }) });
      }
      return { t: "ai", inputs };
    }
    case "switch":
      return isId(m.id) ? { t: "switch", id: m.id } : null;
    case "orders": {
      if (!Array.isArray(m.list) || m.list.length === 0 || m.list.length > MAX_ORDERS) return null;
      const list = (m.list as unknown[]).map(parseOrder).filter((o) => o !== null);
      return list.length === m.list.length ? { t: "orders", list } : null;
    }
    case "order":
    case "mark":
    case "path":
    case "face":
    case "target":
    case "go":
      return parseOrder(m);
    case "team":
      return m.team === 0 || m.team === 1 ? { t: "team", team: m.team } : null;
    case "squad":
      return isRecipient(m.squad) ? { t: "squad", squad: m.squad } : null;
    case "command":
      return typeof m.on === "boolean" ? { t: "command", on: m.on } : null;
    case "look":
      return isPosition(m.x) && isPosition(m.z) ? { t: "look", x: m.x, z: m.z } : null;
    case "outfits": {
      const outfits = parseOutfits(m.outfits);
      return outfits ? { t: "outfits", outfits } : null;
    }
    case "spawn": {
      const what = parseSpawnable(m.what);
      return what && isPosition(m.x) && isPosition(m.z) && inRange(m.yaw, -7, 7) ? { t: "spawn", what, x: m.x, z: m.z, yaw: m.yaw } : null;
    }
    case "unspawn": {
      const kind = REMOVABLE.find((k) => k === m.kind);
      return kind && isId(m.id) ? { t: "unspawn", kind, id: m.id } : null;
    }
    case "clear":
      return { t: "clear" };
    case "remove":
    case "report":
      return isId(m.id) ? { t: m.t, id: m.id } : null;
    default:
      return null;
  }
}

export function round(v: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

export const cleanName = (v: string | null) =>
  (v ?? "").replace(/[^\p{L}\p{N} _.-]/gu, "").trim().slice(0, 16) || "Soldier";

export const isRoomCode = (v: string) => /^[A-Z0-9]{4,12}$/.test(v);
