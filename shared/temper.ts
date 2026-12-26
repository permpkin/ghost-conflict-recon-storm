/** What kind of soldier an enemy is. The server decides it once, when they appear. */
export interface Temper {
  /** Place in the pecking order. The lowest number in earshot gives the orders. No two are the same. */
  rank: number;
  /** How keen they are to close in, from 0 to 1. */
  aggression: number;
  /** How much they value their own skin, from 0 to 1. */
  worth: number;
}

/** Whose turn it is to lead. Everyone knows, so when one falls the next takes over at once. */
export const outranks = (a: Temper, b: Temper): boolean => a.rank < b.rank;

/** How ready they are to leave cover, from 0 to 1. */
export const eagerness = ({ aggression, worth }: Temper): number => 0.6 * aggression + 0.4 * (1 - worth);

/** Times an order has to be repeated before they follow it. About a third go at once, and a third each need one or two reminders. */
export function reminders(t: Temper): 0 | 1 | 2 {
  const keen = eagerness(t);
  return keen > 0.58 ? 0 : keen > 0.42 ? 1 : 2;
}

/** Runs at the enemy without waiting for an order, in the open if need be. About one in ten. */
export const isRash = ({ aggression, worth }: Temper): boolean => aggression > 0.72 && worth < 0.4;

/** Evenly spread between 0 and 1, and always the same for the same numbers. */
function mix(...parts: number[]): number {
  let h = 0x811c9dc5;
  for (const p of parts) {
    h = Math.imul(h ^ Math.round(p * 4096), 0x01000193);
    h ^= h >>> 15;
  }
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** `luck` is any chance number, so that the same map doesn't bring the same people every time. */
export const temperOf = (id: number, luck: number): Temper => ({
  // The fraction is the id, so ranks can't tie.
  rank: Math.floor(mix(id, luck, 1) * 1000) + id / 1000,
  aggression: Math.round(mix(id, luck, 2) * 100) / 100,
  worth: Math.round(mix(id, luck, 3) * 100) / 100,
});
