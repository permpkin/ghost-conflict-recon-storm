/** How hard enemies are in co-op and waves. Versus has none, because its AI plays on both sides. */
export const DIFFICULTIES = ["easy", "normal", "hard", "elite"] as const;
export type Difficulty = (typeof DIFFICULTIES)[number];
export const DIFFICULTY_NAMES: Record<Difficulty, string> = { easy: "Easy", normal: "Normal", hard: "Hard", elite: "Elite" };

export interface Hardness {
  /** Share of enemies who carry grenades, and the fewest and most each of those has. */
  carriers: number;
  grenades: readonly [least: number, most: number];
  /** These multiply what enemies have on normal: how far off they aim, how long before they shoot, how fast they notice someone. */
  error: number;
  reaction: number;
  alertness: number;
}

/** Everything a difficulty changes. */
export const HARDNESS: Record<Difficulty, Hardness> = {
  easy: { carriers: 0.1, grenades: [1, 1], error: 1.5, reaction: 1.5, alertness: 0.75 },
  normal: { carriers: 0.3, grenades: [1, 2], error: 1, reaction: 1, alertness: 1 },
  hard: { carriers: 0.55, grenades: [2, 2], error: 0.75, reaction: 0.7, alertness: 1.3 },
  elite: { carriers: 0.8, grenades: [2, 3], error: 0.55, reaction: 0.5, alertness: 1.6 },
};

/** The difficulty asked for, or normal when there is no such thing. */
export const difficultyOf = (asked: unknown): Difficulty => DIFFICULTIES.find((d) => d === asked) ?? "normal";

/** Hands grenades to one enemy after another, so that even a small group gets the right share of carriers. */
export class GrenadeIssue {
  private owed: number;

  constructor(
    private readonly hardness: Pick<Hardness, "carriers" | "grenades">,
    private readonly random: () => number,
  ) {
    this.owed = random();
  }

  /** Grenades for the next enemy. */
  next(): number {
    this.owed += this.hardness.carriers;
    if (this.owed < 1) return 0;
    this.owed--;
    const [least, most] = this.hardness.grenades;
    return least + Math.floor(this.random() * (most - least + 1));
  }
}
