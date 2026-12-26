/**
 * Fills one match with simulated players and measures what the server and each connection had to carry.
 * Start a server with `npm start`, then: npm run load -- [players] [mode] [map] [seconds]
 * It doesn't open converted levels.
 */
import { readdirSync, readFileSync } from "node:fs";
import { AI_INTERVAL, AiDirector } from "../shared/ai";
import { buildMap } from "../shared/map-build";
import { inputsPerMessage, MATCH_SIZES, packAi, packInput, type RosterEntry, type ServerMessage, type SoldierRow } from "../shared/protocol";
import { Scenery } from "../shared/scenery";
import { type Input, TICK_RATE } from "../shared/soldier";
import { Timeline } from "../shared/timeline";

const [players = "64", mode = "versus", map = "desert", seconds = "20"] = process.argv.slice(2);
const count = Number(players);
const size = MATCH_SIZES.find((n) => n >= Math.max(count, mode === "versus" ? 8 : 4)) ?? 64;
const server = process.env.ONLINE_URL ?? "ws://localhost:8787";
const room = `L${Math.random().toString(36).slice(2, 9).toUpperCase()}`;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One AI plays for everybody, from the eyes of the first player on each side. */
const brains = new Map<number, { ai: AiDirector; scenery: Scenery }>();
let orders = new Map<number, Input>();

class Player {
  you = 0;
  roster: RosterEntry[] = [];
  readonly timeline = new Timeline();
  bytes = 0;
  rows = 0;
  arrivals: number[] = [];
  closed = "";
  private seq = 0;
  private unsent: Input[] = [];
  private readonly socket: WebSocket;

  constructor(name: string) {
    this.socket = new WebSocket(`${server}/ws/${room}?${new URLSearchParams({ mode, map, name, size: String(size) })}`);
    this.socket.addEventListener("message", (e) => this.receive(String(e.data)));
    this.socket.addEventListener("close", (e) => (this.closed = `${e.code} ${e.reason}`));
  }

  private receive(text: string): void {
    this.bytes += text.length;
    const m = JSON.parse(text) as ServerMessage;
    if (m.t === "welcome") {
      this.you = m.you;
      if (brains.size === 0 && !("level" in m.map)) {
        const scenery = new Scenery(buildMap(m.map));
        const ai = new AiDirector(scenery.map);
        scenery.listen((area) => ai.mapChanged(area));
        brains.set(this.you, { ai, scenery });
      }
    } else if (m.t === "roster") {
      this.roster = m.soldiers;
      this.timeline.reset();
      brains.get(this.you)?.ai.reset();
    } else if (m.t === "recruits") {
      for (const r of m.soldiers) this.roster[r.id] = r;
    } else if (m.t === "scenery") {
      brains.get(this.you)?.scenery.load(m.rows, m.ground);
    } else if (m.t === "snap") {
      this.rows += m.s.length;
      this.arrivals.push(performance.now());
      const { e: events } = this.timeline.add(m);
      const brain = brains.get(this.you);
      if (!brain) return;
      for (const e of events) {
        if (e.k === "break") brain.scenery.apply(e);
        else if (e.k === "dig") brain.scenery.applyGround(e.rows);
      }
      brain.ai.hear(events);
    }
  }

  sendInput(): void {
    const { latest } = this.timeline;
    if (!latest || this.socket.readyState !== WebSocket.OPEN) return;
    const own = latest.me && orders.get(latest.me.id);
    this.unsent.push({ mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0, stance: 0, ...own, seq: ++this.seq });
    if (this.unsent.length < inputsPerMessage(size)) return;
    this.socket.send(JSON.stringify({ t: "in", i: this.unsent.map(packInput), v: Math.max(0, latest.tick - 2) }));
    this.unsent = [];
  }

  /** What the AI host's browser sends for the soldiers nobody plays. */
  sendAi(): void {
    const { latest } = this.timeline;
    if (!latest?.hosts.includes(this.you) || this.socket.readyState !== WebSocket.OPEN) return;
    const mine = latest.s.filter((r) => r[10] === 0 && latest.hosts[this.roster[r[0]].team] === this.you && orders.has(r[0]));
    this.socket.send(JSON.stringify({ t: "ai", i: mine.map((r) => packAi({ id: r[0], input: orders.get(r[0])!, sees: null })) }));
  }

  close(): void {
    this.socket.close();
  }
}

/** Every soldier as anyone sees them, so that the AI can fight for both sides. */
function think(): void {
  const [first] = everyone;
  const brain = brains.get(first.you);
  const { latest } = first.timeline;
  if (!brain || !latest) return;
  const rows = latest.s.map((r): SoldierRow => {
    const own = everyone.find((p) => p.timeline.latest?.me?.id === r[0])?.timeline.latest?.s[r[0]];
    return (own ?? r).with(10, 0) as SoldierRow;
  });
  const { v, g, k } = latest;
  orders = new Map(brain.ai.think(AI_INTERVAL, first.roster, rows, [], v, g, [0, 1], latest.a, k.guns, [], [], latest.j, latest.w, latest.targets).map(({ id, input }) => [id, input]));
}

/** Processor seconds used so far by the local server's runtime, or null when it runs elsewhere. */
function serverTime(): number | null {
  if (!/localhost|127\.0\.0\.1/.test(server) || process.platform !== "linux") return null;
  let ticks = 0;
  for (const pid of readdirSync("/proc").filter((d) => /^\d+$/.test(d))) {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      if (!stat.includes("(workerd)")) continue;
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      ticks += Number(fields[11]) + Number(fields[12]);
    } catch {
      // It ended in the meantime.
    }
  }
  return ticks / 100;
}

const everyone: Player[] = [];
console.log(`Room ${room}. Join it in a browser to see the match`);
for (let i = 0; i < count; i++) {
  everyone.push(new Player(`Load ${i + 1}`));
  await wait(i === 0 ? 1500 : 40);
}
const timers = [
  setInterval(() => everyone.forEach((p) => p.sendInput()), 1000 / TICK_RATE),
  setInterval(() => {
    think();
    everyone.forEach((p) => p.sendAi());
  }, AI_INTERVAL * 1000),
];
await wait(4000);

const from = everyone.map((p) => ({ bytes: p.bytes, rows: p.rows, n: p.arrivals.length, tick: p.timeline.latest?.tick ?? 0 }));
const [began, busy] = [performance.now(), serverTime()];
const own = process.cpuUsage();
await wait(Number(seconds) * 1000);
const time = (performance.now() - began) / 1000;
const used = serverTime();
const mine = process.cpuUsage(own);
timers.forEach(clearInterval);

const sorted = (list: number[]) => list.sort((a, b) => a - b);
const pick = (list: number[], share: number) => list[Math.min(list.length - 1, Math.floor(list.length * share))];
const rates = sorted(everyone.map((p, i) => (p.bytes - from[i].bytes) / time / 1024));
const ticks = sorted(everyone.map((p, i) => ((p.timeline.latest?.tick ?? 0) - from[i].tick) / time));
const gaps = sorted(everyone.flatMap((p, i) => p.arrivals.slice(from[i].n).map((t, k, a) => (k ? t - a[k - 1] : 0)).slice(1)));
const rows = everyone.reduce((sum, p, i) => sum + p.rows - from[i].rows, 0) / time / count;
const closed = everyone.filter((p) => p.closed);

console.log(`${count} players in ${mode} on ${map}, ${everyone[0].roster.length} soldiers, ${time.toFixed(0)} s`);
console.log(`Server ticks per second: ${ticks[0].toFixed(1)} for the slowest player (should be ${TICK_RATE})`);
console.log(`Time between snapshots: ${pick(gaps, 0.5).toFixed(0)} ms median, ${pick(gaps, 0.95).toFixed(0)} ms p95, ${pick(gaps, 0.999).toFixed(0)} ms p99.9`);
console.log(`Sent to each player: ${pick(rates, 0.5).toFixed(1)} KB/s median, ${rates.at(-1)!.toFixed(1)} KB/s most, ${(rates.reduce((a, b) => a + b, 0) / 1024).toFixed(2)} MB/s in total before compression`);
console.log(`Soldier rows per player: ${rows.toFixed(0)} per second`);
if (busy !== null && used !== null) console.log(`Server processor: ${(((used - busy) / time) * 100).toFixed(0)}% of one core`);
console.log(`This script: ${((mine.user + mine.system) / 1e4 / time).toFixed(0)}% of one core. Over 90% makes the times above unreliable`);
if (closed.length > 0) console.log(`Disconnected: ${closed.length}, first ${closed[0].closed}`);
everyone.forEach((p) => p.close());
setTimeout(() => process.exit(closed.length > 0 ? 1 : 0), 300);
