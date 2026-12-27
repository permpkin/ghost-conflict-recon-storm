import type { GameEvent } from "../../shared/protocol";
import type { GroundRow } from "../../shared/ground";
import { Scenery, type SceneryRow } from "../../shared/scenery";
import { distance2d } from "../../shared/math";
import type { Waypoint } from "../../shared/nav";
import { TICK_RATE } from "../../shared/soldier";
import { DELAY_TICKS, type FeedHandlers, MatchFeed } from "../feed";
import type { ReplayFile } from "./file";
import type { Part, ReplayMessage } from "./format";

/** After a jump the picture still moves this many frames, so everyone settles into their pose. */
const SETTLE_FRAMES = 4;
/** Seconds ahead that someone's way is shown, and metres between two points on it. */
const AHEAD = 6;
const APART = 0.5;
/** Metres between two updates that nobody covers by walking or driving, so they were put somewhere else. */
const JUMP = 30;
/** Most seconds to animate in one frame, however fast it plays. */
const LONGEST_STEP = 0.25;

/** Plays a recorded mission as if its messages came in now. */
export class Replay extends MatchFeed {
  playing = true;
  speed = 1;
  /** The soldier the player had at this point. */
  mine: number | null = null;
  readonly from: number;
  readonly to: number;
  private now: number;
  private part = 0;
  private queue: ReplayMessage[] = [];
  private at = 0;
  private readonly loaded = new Map<number, Part>();
  private readonly loading = new Map<number, Promise<Part>>();
  private jumps = 0;
  private jumping = false;
  private settling = 0;
  /** Where everyone goes next, looked up once a second. */
  private ways: { key: string; of: Map<number, (Waypoint & { tick: number })[]> } = { key: "", of: new Map() };
  /** Follows the damage during a jump, so the drawn map changes only once. */
  private readonly shadow: Scenery;

  constructor(
    readonly file: ReplayFile,
    protected override readonly scenery: Scenery,
    on: FeedHandlers,
    private readonly failed: (error: unknown) => void,
  ) {
    super(on);
    const { header } = file;
    [this.you, this.mode] = [header.you, header.mode];
    [this.from, this.to] = [header.from, header.to];
    this.now = this.from;
    this.shadow = new Scenery({ ...scenery.map, boxes: scenery.pieces.map((p) => p.whole) });
  }

  override get viewTick(): number {
    return this.now;
  }

  /** Seconds since the start, and in all. */
  get time(): number {
    return (this.now - this.from) / TICK_RATE;
  }

  get length(): number {
    return (this.to - this.from) / TICK_RATE;
  }

  /** Move on by `dt` seconds of real time. Returns how many seconds of the mission to animate. */
  advance(dt: number): number {
    if (this.jumping) return 0;
    if (this.settling > 0) {
      this.settling--;
      return 1 / 60;
    }
    if (!this.playing) return 0;
    const step = Math.min(dt * this.speed, LONGEST_STEP);
    const next = Math.min(this.now + step * TICK_RATE, this.to);
    if (!this.pump(next + DELAY_TICKS)) return 0;
    this.now = next;
    if (next === this.to) this.playing = false;
    return step;
  }

  /** Go to a moment, in seconds since the start. */
  async jump(seconds: number): Promise<void> {
    const mine = ++this.jumps;
    this.jumping = true;
    const tick = Math.min(this.to, Math.max(this.from, this.from + seconds * TICK_RATE));
    const { parts } = this.file.header;
    const index = Math.max(0, parts.findLastIndex((p) => p.from <= tick));
    try {
      const part = await this.load(index);
      if (mine !== this.jumps) return;
      this.enter(index, [...part.key, ...part.messages]);
      this.now = tick;
      this.pump(tick + DELAY_TICKS);
      this.scenery.load(this.shadow.state(), this.shadow.groundState());
      this.settling = SETTLE_FRAMES;
    } catch (error) {
      if (mine === this.jumps) this.failed(error);
    } finally {
      if (mine === this.jumps) this.jumping = false;
    }
  }

  /** The way someone went over the next few seconds. */
  wayOf(id: number): readonly Waypoint[] {
    const key = `${this.jumps} ${Math.floor(this.now / TICK_RATE)}`;
    if (this.ways.key !== key) this.ways = { key, of: this.lookAhead() };
    return this.ways.of.get(id)?.filter((p) => p.tick > this.now) ?? [];
  }

  private lookAhead(): Map<number, (Waypoint & { tick: number })[]> {
    const ways = new Map<number, (Waypoint & { tick: number })[]>();
    const ended = new Set<number>();
    for (const [id, x, y, z] of this.timeline.latest?.s ?? []) ways.set(id, [{ x, y, z, tick: 0 }]);
    for (const m of [...this.queue.slice(this.at), ...(this.loaded.get(this.part + 1)?.messages ?? [])]) {
      if (m.t !== "snap") continue;
      if (m.tick > this.now + AHEAD * TICK_RATE) break;
      for (const [id, x, y, z] of m.s) {
        const way = ways.get(id);
        const step = way ? distance2d(way.at(-1)!, { x, z }) : 0;
        if (step > JUMP) ended.add(id);
        if (way && step >= APART && !ended.has(id)) way.push({ x, y, z, tick: m.tick });
      }
    }
    return ways;
  }

  /** Nothing that is still loading counts any more. */
  stop(): void {
    this.jumps++;
    this.jumping = true;
  }

  private enter(index: number, queue: ReplayMessage[]): void {
    [this.part, this.queue, this.at] = [index, queue, 0];
    for (const i of this.loaded.keys()) if (i < index || i > index + 1) this.loaded.delete(i);
    this.prepare(index + 1);
  }

  private prepare(index: number): void {
    if (index < this.file.header.parts.length) this.load(index).catch((error: unknown) => this.failed(error));
  }

  private load(index: number): Promise<Part> {
    const part = this.loaded.get(index);
    if (part) return Promise.resolve(part);
    let loading = this.loading.get(index);
    if (!loading) {
      loading = this.file.read(index).then((p) => {
        this.loaded.set(index, p);
        return p;
      }).finally(() => this.loading.delete(index));
      this.loading.set(index, loading);
    }
    return loading;
  }

  /** Take every message up to a tick. Returns false when the next part isn't there yet. */
  private pump(until: number): boolean {
    for (;;) {
      const m = this.queue[this.at];
      if (!m) {
        const next = this.part + 1;
        if (next === this.file.header.parts.length) return true;
        const part = this.loaded.get(next);
        if (!part) return false;
        // Its key only repeats what is known by now.
        this.enter(next, part.messages);
        continue;
      }
      if (m.t === "snap" && m.tick > until) return true;
      this.at++;
      if (m.t === "mine") this.mine = m.id;
      else this.take(m);
    }
  }

  protected override loadScenery(rows: SceneryRow[], ground: GroundRow[]): void {
    if (this.jumping) this.shadow.load(rows, ground);
    else super.loadScenery(rows, ground);
  }

  /** During a jump only lasting damage matters. */
  protected override happened(events: GameEvent[]): void {
    if (!this.jumping) return super.happened(events);
    for (const e of events) {
      if (e.k === "break") this.shadow.apply(e);
      else if (e.k === "dig") this.shadow.applyGround(e.rows);
    }
  }
}
