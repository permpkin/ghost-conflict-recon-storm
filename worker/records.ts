import type { Difficulty } from "../shared/difficulty";
import type { MatchSummary, Mode, RoomInfo, Tally, Team } from "../shared/protocol";
import type { Env } from "./index";

/** A match that stopped without saying so drops off the list after this long. */
const STALE_MS = 90_000;
export const REFRESH_MS = 30_000;
const ROOM_LIMIT = 50;
const HISTORY_LIMIT = 30;

// -- Public matches running now ----------------------------------------------

export async function listRooms(env: Env): Promise<RoomInfo[]> {
  const { results } = await env.DB.prepare(
    `SELECT room, mode, map, difficulty, players, max, round, score0, score1 FROM rooms
     WHERE updated_at > ? ORDER BY players < max DESC, players DESC LIMIT ?`,
  )
    .bind(Date.now() - STALE_MS, ROOM_LIMIT)
    .all<Omit<RoomInfo, "score"> & { score0: number; score1: number }>();
  return results.map(({ score0, score1, ...room }) => ({ ...room, score: [score0, score1] }));
}

export async function publishRoom(env: Env, r: RoomInfo): Promise<void> {
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM rooms WHERE updated_at <= ?").bind(now - STALE_MS),
    env.DB.prepare(
      `INSERT OR REPLACE INTO rooms (room, mode, map, difficulty, players, max, round, score0, score1, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(r.room, r.mode, r.map, r.difficulty, r.players, r.max, r.round, ...r.score, now),
  ]);
}

export async function unpublishRoom(env: Env, room: string): Promise<void> {
  await env.DB.prepare("DELETE FROM rooms WHERE room = ?").bind(room).run();
}

// -- History -----------------------------------------------------------------

/** `accounts` lines up with `match.players`, with null for guests. */
export async function saveMatch(
  env: Env,
  room: string,
  match: Omit<MatchSummary, "you">,
  accounts: (string | null)[],
): Promise<void> {
  if (accounts.every((a) => a === null)) return;
  const { id, mode, map, difficulty = "normal", open, ended, seconds, winner, score, players } = match;
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO matches (id, room, mode, map, difficulty, open, ended_at, seconds, winner, score0, score1)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, room, mode, map, difficulty, open ? 1 : 0, ended, seconds, winner, ...score),
    ...players.map((p, slot) =>
      env.DB.prepare(
        `INSERT INTO match_players (match_id, slot, account, name, team, kills, downs, revives)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(id, slot, accounts[slot], p.name, p.team, p.kills, p.downs, p.revives),
    ),
  ]);
}

interface MatchRow {
  id: string;
  mode: Mode;
  map: string;
  difficulty: Difficulty;
  open: number;
  ended: number;
  seconds: number;
  winner: Team | null;
  score0: number;
  score1: number;
}

/** The last matches an account played in. */
export async function listMatches(env: Env, account: string): Promise<MatchSummary[]> {
  const { results } = await env.DB.prepare(
    `SELECT id, mode, map, difficulty, open, ended_at AS ended, seconds, winner, score0, score1 FROM matches
     WHERE id IN (SELECT match_id FROM match_players WHERE account = ?) ORDER BY ended_at DESC LIMIT ?`,
  )
    .bind(account, HISTORY_LIMIT)
    .all<MatchRow>();
  if (results.length === 0) return [];
  const { results: people } = await env.DB.prepare(
    `SELECT match_id AS match, account = ?1 AS mine, name, team, kills, downs, revives FROM match_players
     WHERE match_id IN (SELECT value FROM json_each(?2)) ORDER BY match_id, slot`,
  )
    .bind(account, JSON.stringify(results.map((m) => m.id)))
    .all<Tally & { match: string; mine: number | null }>();
  return results.map(({ score0, score1, open, ...m }) => {
    const here = people.filter((p) => p.match === m.id);
    return {
      ...m,
      open: open === 1,
      score: [score0, score1],
      players: here.map(({ name, team, kills, downs, revives }) => ({ name, team, kills, downs, revives })),
      you: here.findLastIndex((p) => p.mine === 1),
    };
  });
}

// -- Reports -----------------------------------------------------------------

export async function saveReport(
  env: Env,
  report: { kind: "player" | "map"; target: string; reporter: string; name: string; room: string | null },
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO reports (kind, target, reporter, name, room, created_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT DO NOTHING`,
  )
    .bind(report.kind, report.target, report.reporter, report.name, report.room, Date.now())
    .run();
}
