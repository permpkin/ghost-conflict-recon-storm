import type { Vec3 } from "./math";
import { round, TARGET_KINDS, type TargetKind, type TargetRow, type Team } from "./protocol";
import { type Body, Life, type LifeId, TICK_RATE } from "./soldier";

/** Times in seconds, distances in metres. */
export const TARGET = {
  /** How long an enemy stays marked after a teammate calls them out, and after a player marks them as spotted. */
  called: 6,
  spotted: 12,
  /** Nobody calls out the same enemy again before losing sight of them for this long. */
  again: 12,
  /** Those who haven't got their target this long after the go code hold their fire again. */
  go: 20,
  /** Marks follow an enemy that somebody this close has in view, on a clear day. */
  range: 150,
} as const;

const CHECK_TICKS = 6;
/** Longer than the time between two checks. */
const LOST_TICKS = TICK_RATE;

interface Member {
  id: number;
  team: Team;
  squad?: number;
  life: LifeId;
  controller: number;
  body: Body;
}

/** Those who share marks: one squad, or with -1 every squad of a side. */
export interface Party {
  team: Team;
  squad: number;
}

interface Target extends Party, Vec3 {
  on: number;
  kind: TargetKind;
  /** The player whose go code counts, or 0 for a teammate who called it out. */
  owner: number;
  caller: number | null;
  seenAt: number;
  until: number;
  /** Tick of the go code. */
  go: number | null;
  /** Who is to kill them. */
  to: number[];
}

interface Hooks {
  /** Whether anyone in the party has this enemy in view. */
  sees(party: Party, enemy: Member): boolean;
  /** Nobody needs to look out for prisoners. */
  isHeld(id: number): boolean;
}

/** The enemies each squad has marked. Marks stay where an enemy was last seen, and never tell where they went. */
export class Targets {
  private list: Target[] = [];
  /** When AI last reported having an enemy in view, by squad and enemy. */
  private readonly reported = new Map<string, number>();
  private tick = 0;

  constructor(
    private readonly soldiers: readonly Member[],
    private readonly hooks: Hooks,
  ) {}

  /** An AI soldier has this enemy in view. The first to see them tells the others. */
  called(by: Member, party: Party, enemy: Member | undefined): void {
    if (!enemy || enemy.team === by.team || enemy.life !== Life.Active || by.life !== Life.Active) return;
    const key = `${party.team} ${party.squad} ${enemy.id}`;
    const last = this.reported.get(key) ?? -Infinity;
    this.reported.set(key, this.tick);
    if (this.tick - last < TARGET.again * TICK_RATE || this.find(party, enemy.id)) return;
    this.add(party, enemy, "spotted", { owner: 0, caller: by.id, seconds: TARGET.called });
  }

  /** A player marks an enemy. Marked to kill again, more teammates go for them. */
  mark(party: Party, enemy: Member, kind: TargetKind, owner: number, caller: number | null, to: number[]): void {
    const old = this.find(party, enemy.id);
    if (old) this.list.splice(this.list.indexOf(old), 1);
    const others = old?.kind === "kill" && kind === "kill" ? old.to : [];
    this.add(party, enemy, kind, { owner, caller, seconds: kind === "spotted" ? TARGET.spotted : Infinity, to: [...new Set([...others, ...to])] });
  }

  clear(party: Party, on: number): void {
    const old = this.find(party, on);
    if (old) this.list.splice(this.list.indexOf(old), 1);
  }

  /** The go code: everyone with a target from this player shoots. */
  go(owner: number): void {
    for (const t of this.list) if (t.kind === "kill" && t.owner === owner) t.go ??= this.tick;
  }

  /** How many enemies this soldier is to kill. */
  load(id: number): number {
    return this.list.filter((t) => t.to.includes(id)).length;
  }

  step(tick: number): void {
    this.tick = tick;
    this.list = this.list.filter((t) => tick < t.until && this.soldiers[t.on].life === Life.Active && !this.hooks.isHeld(t.on));
    for (const t of this.list) {
      if (t.go !== null && tick - t.go > TARGET.go * TICK_RATE) t.go = null;
      const enemy = this.soldiers[t.on];
      if ((tick + t.on) % CHECK_TICKS !== 0 || !this.hooks.sees(t, enemy)) continue;
      Object.assign(t, placeOf(enemy), { seenAt: tick });
    }
  }

  rows(wanted: (party: Party) => boolean): TargetRow[] {
    return this.list.filter(wanted).map((t) => {
      const unseen = this.tick - t.seenAt;
      const to = t.to.filter((id) => this.soldiers[id].life === Life.Active && this.soldiers[id].controller === 0);
      return [t.on, TARGET_KINDS.indexOf(t.kind), t.team, t.squad, t.owner, t.caller, t.x, t.y, t.z, unseen < LOST_TICKS ? 0 : Math.floor(unseen / TICK_RATE), t.go === null ? 0 : 1, to];
    });
  }

  private find({ team, squad }: Party, on: number): Target | undefined {
    return this.list.find((t) => t.on === on && t.team === team && t.squad === squad);
  }

  private add({ team, squad }: Party, enemy: Member, kind: TargetKind, how: { owner: number; caller: number | null; seconds: number; to?: number[] }): void {
    const { owner, caller, seconds, to = [] } = how;
    this.list.push({ team, squad, on: enemy.id, kind, owner, caller, ...placeOf(enemy), seenAt: this.tick, until: this.tick + seconds * TICK_RATE, go: null, to });
  }
}

const placeOf = ({ body: { x, y, z } }: Member): Vec3 => ({ x: round(x, 1), y: round(y, 1), z: round(z, 1) });
