import { Pace } from "./interest";
import { lerp } from "./math";
import type { GrenadeRow, SnapMessage, Snapshot, SoldierRow, Update, VehicleRow } from "./protocol";

type Row = SoldierRow | VehicleRow;

/** Two copies around a moment, and how far between them it is. */
export interface Between<R> {
  a: R;
  b: R;
  t: number;
}

/** Copies kept of one row. At the full rate that is over a second. */
const KEEP = 20;

/** Everything known about one soldier or vehicle over the last second or so. */
class Track<R extends Row> {
  private readonly copies: { tick: number; row: R }[] = [];
  private readonly pace = new Pace();

  constructor(private readonly isBlank: (row: R) => boolean) {}

  add(tick: number, row: R, gap: number, every: number): void {
    const last = this.copies.at(-1);
    const blank = this.isBlank(row);
    if (!last || (this.isBlank(last.row) && !blank)) this.pace.start(every, tick);
    else if (!blank) this.pace.change(every, tick);
    // Nothing changed for a while before this. Without a copy from then, they would seem to set off long ago.
    if (last && last.tick < tick - gap) this.copies.push({ tick: tick - gap, row: last.row });
    this.copies.push({ tick, row });
    while (this.copies.length > KEEP) this.copies.shift();
  }

  /** The newest copy, as an update for someone who has none yet. */
  whole(): Update<R> {
    return [...this.copies.at(-1)!.row, 0, this.pace.every];
  }

  at(view: number): Between<R> {
    const { a, b, t } = around(this.copies, view - this.pace.lagAt(view));
    return { a: a.row, b: b.row, t };
  }
}

/** Puts snapshots, which leave out whatever isn't due or didn't change, back together. */
export class Timeline {
  latest: Snapshot | null = null;
  private soldiers: Track<SoldierRow>[] = [];
  private vehicles: Track<VehicleRow>[] = [];
  private grenades: { tick: number; rows: GrenadeRow[] }[] = [];

  /** The next snapshot is complete again. */
  reset(): void {
    this.latest = null;
    this.soldiers = [];
    this.vehicles = [];
    this.grenades = [];
  }

  add(m: SnapMessage): Snapshot {
    const { s, v, ...rest } = m;
    const before = this.latest;
    // The first snapshot after a roster holds every field.
    const now = { ...before, e: [], ...rest } as unknown as Snapshot;
    now.s = merge(before?.s, s, m.tick, this.soldiers, (row) => row[21] === 0);
    now.v = merge(before?.v, v, m.tick, this.vehicles, () => false);
    this.grenades.push({ tick: m.tick, rows: now.g });
    if (this.grenades.length > KEEP) this.grenades.shift();
    return (this.latest = now);
  }

  /** The newest state of everything in one snapshot, for a timeline that starts here. Null before the first snapshot. */
  whole(): SnapMessage | null {
    if (!this.latest) return null;
    const { s: _s, v: _v, e: _e, ...rest } = this.latest;
    return { ...rest, t: "snap", s: this.soldiers.map((track) => track.whole()), v: this.vehicles.map((track) => track.whole()) };
  }

  soldiersAt(view: number): Between<SoldierRow>[] {
    return this.soldiers.map((track) => track.at(view));
  }

  grenadesAt(view: number): GrenadeRow[] {
    if (this.grenades.length === 0) return [];
    const { a, b, t } = around(this.grenades, view);
    return a.rows.map((from) => {
      const to = b.rows.find((g) => g[0] === from[0]) ?? from;
      return [from[0], lerp(from[1], to[1], t), lerp(from[2], to[2], t), lerp(from[3], to[3], t)];
    });
  }

  vehiclesAt(view: number): Between<VehicleRow>[] {
    return this.vehicles.map((track) => track.at(view));
  }
}

/** The last entry at or before `when`, the one after it, and how far between them that is. */
function around<T extends { tick: number }>(list: readonly T[], when: number): { a: T; b: T; t: number } {
  let i = list.length - 1;
  while (i > 0 && list[i].tick > when) i--;
  const a = list[i];
  const b = list[Math.min(i + 1, list.length - 1)];
  const t = b.tick > a.tick ? Math.min(1, Math.max(0, (when - a.tick) / (b.tick - a.tick))) : 0;
  return { a, b, t };
}

function merge<R extends Row>(
  before: R[] | undefined,
  updates: Update<R>[],
  tick: number,
  tracks: Track<R>[],
  isBlank: (row: R) => boolean,
): R[] {
  const rows = before ? [...before] : [];
  for (const update of updates) {
    const [gap, every] = update.slice(-2) as [number, number];
    const row = update.slice(0, -2) as unknown as R;
    rows[row[0]] = row;
    (tracks[row[0]] ??= new Track(isBlank)).add(tick, row, gap, every);
  }
  return rows;
}
