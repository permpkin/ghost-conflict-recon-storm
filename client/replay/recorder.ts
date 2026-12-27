import type { MapFile } from "../../shared/map-file";
import type { LevelRef, ServerMessage, SnapMessage, Team } from "../../shared/protocol";
import { Life, TICK_RATE } from "../../shared/soldier";
import type { MatchFeed } from "../feed";
import { pack, writeReplay } from "./file";
import { type Outcome, REPLAY_VERSION, type ReplayHeader, type ReplayInfo, type ReplayMessage } from "./format";

/** Playback can begin at any part, and going to a moment replays the part up to there. */
const PART_TICKS = 20 * TICK_RATE;
/** Only this much of a long match is kept, up to its end. */
export const MOST_TICKS = 30 * 60 * TICK_RATE;
/** Goes on for a moment after the end, to show the last ones fall. Shorter than the pause between rounds. */
const TAIL_TICKS = 4 * TICK_RATE;

export interface Recording {
  info: ReplayInfo;
  file: Blob;
}

interface Mission {
  key: string[];
  messages: string[];
  from: number | null;
  to: number;
  parts: { from: number; to: number; packed: Promise<Blob> }[];
  mine: number | null;
  deaths: number[];
  outcome: Outcome;
  ended: number | null;
  file: Promise<Recording> | null;
}

/** Keeps what a player is told during a mission, and hands it over when it ends. */
export class Recorder {
  private map: MapFile | LevelRef | null = null;
  private mission: Mission | null = null;

  constructor(
    private readonly feed: MatchFeed,
    private readonly done: (recording: Recording) => void,
  ) {}

  begin(map: MapFile | LevelRef): void {
    this.map = map;
  }

  /** Whether there is anything to look at yet. */
  get ready(): boolean {
    return this.mission !== null && this.mission.from !== null && this.mission.to > this.mission.from;
  }

  /** Expects each message before the feed gets it. */
  take(m: ServerMessage): void {
    if (m.t === "roster") {
      this.leave();
      this.mission = {
        key: [write({ t: "players", players: this.feed.players }), write(m)],
        messages: [], from: null, to: 0, parts: [], mine: null, deaths: [], outcome: "left", ended: null, file: null,
      };
      return;
    }
    const { mission } = this;
    if (!mission || mission.file) return;
    if (m.t === "snap") this.takeSnapshot(mission, m);
    else if (m.t === "recruits" || m.t === "scenery" || m.t === "players") (mission.from === null ? mission.key : mission.messages).push(write(m));
  }

  private takeSnapshot(mission: Mission, m: SnapMessage): void {
    mission.from ??= m.tick;
    if (m.tick - mission.from >= PART_TICKS) this.closePart(mission);
    if (m.me !== undefined && (m.me?.id ?? null) !== mission.mine) {
      mission.mine = m.me?.id ?? null;
      mission.messages.push(write({ t: "mine", id: mission.mine }));
    }
    for (const e of m.e ?? []) {
      // Someone who is down can still be killed, which isn't another death.
      if (e.k === "down" && e.id === mission.mine && this.feed.latest?.s[e.id]?.[7] === Life.Active) mission.deaths.push(m.tick);
    }
    mission.messages.push(write(trim(m)));
    mission.to = m.tick;
    if (m.phase !== undefined && m.phase !== "playing" && mission.ended === null) {
      mission.ended = m.tick;
      mission.outcome = m.phase === "draw" ? "draw" : m.phase === `won${this.team}` ? "won" : "lost";
    }
    if (mission.ended !== null && m.tick >= mission.ended + TAIL_TICKS) void this.finish();
  }

  private get team(): Team {
    return this.feed.players.find((p) => p.id === this.feed.you)?.team ?? 0;
  }

  private closePart(mission: Mission): void {
    const from = mission.from!;
    mission.parts.push({ from, to: mission.to, packed: pack(`{"key":[${mission.key.join()}],"messages":[${mission.messages.join()}]}`) });
    while (mission.to - mission.parts[0].to > MOST_TICKS) mission.parts.shift();
    mission.from = mission.to;
    mission.messages = [];
    mission.key = [write({ t: "mine", id: mission.mine }), ...this.feed.catchUp().map((m) => write(m.t === "snap" ? trim(m) : m))];
  }

  /** End the recording here. Null when there is nothing in it. */
  finish(): Promise<Recording> | null {
    const { mission, map } = this;
    if (!mission || !map || !this.ready) return mission?.file ?? null;
    if (!mission.file) {
      this.closePart(mission);
      mission.file = this.write(mission, map);
      mission.file.then(this.done, (error: unknown) => console.error("The replay couldn't be put together", error));
    }
    return mission.file;
  }

  /** Nothing more comes from this mission. Keep it when it ended, or when the player died in it. */
  leave(): void {
    if (this.mission && (this.mission.ended !== null || this.mission.deaths.length > 0)) void this.finish();
    this.mission = null;
  }

  private async write(mission: Mission, map: MapFile | LevelRef): Promise<Recording> {
    const { outcome, parts, to } = mission;
    const from = parts[0].from;
    const info: ReplayInfo = {
      version: REPLAY_VERSION, mode: this.feed.mode, title: map.name, you: this.feed.you, team: this.team, at: Date.now(),
      outcome, from, to, deaths: mission.deaths.filter((t) => t >= from),
    };
    const packed = await Promise.all(parts.map((p) => p.packed));
    const header: ReplayHeader = { ...info, map, parts: parts.map((p, i) => ({ from: p.from, to: p.to, bytes: packed[i].size })) };
    return { info, file: await writeReplay(header, packed) };
  }
}

const write = (m: ReplayMessage): string => JSON.stringify(m);
const trim = ({ tick, s, v, g, k, a, j, w, c, e }: SnapMessage): ReplayMessage => ({ t: "snap", tick, s, v, g, k, a, j, w, c, ...(e?.length ? { e } : {}) });
