import type { RosterEntry } from "../shared/protocol";

/** Soldiers by squad, for a commander who has several. */
export function bySquad(soldiers: readonly RosterEntry[]): { squad: number; members: RosterEntry[] }[] {
  const squads = [...new Set(soldiers.map((r) => r.squad ?? 0))].sort((a, b) => a - b);
  return squads.map((squad) => ({ squad, members: soldiers.filter((r) => (r.squad ?? 0) === squad) }));
}

/** Who a number key from 1 picks: one soldier, or a whole squad when there are several. */
export function underKey(soldiers: readonly RosterEntry[], key: number): number[] {
  const squads = bySquad(soldiers);
  const picked = squads.length > 1 ? (squads.find((s) => s.squad === key - 1)?.members ?? []) : soldiers.slice(key - 1, key);
  return picked.map((r) => r.id);
}
