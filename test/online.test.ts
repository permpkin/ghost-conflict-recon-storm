import { afterEach, describe, expect, it } from "vitest";
import { AiDirector } from "../shared/ai";
import { buildMap } from "../shared/map-build";
import { desert } from "../shared/maps";
import { aimAngles } from "../shared/math";
import { packInput, type RosterEntry, type ServerMessage, type SoldierRow } from "../shared/protocol";
import { Scenery } from "../shared/scenery";
import { Button, type Input } from "../shared/soldier";

/** Plays against a running server: start one with `npm start`, then `npm run test:online`. */
const server = process.env.ONLINE_URL;
type Snapshot = Extract<ServerMessage, { t: "snap" }>;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const newRoom = () => `T${Math.random().toString(36).slice(2, 9).toUpperCase()}`;

class TestClient {
  you = 0;
  roster: RosterEntry[] = [];
  latest: Snapshot | null = null;
  arrivals: number[] = [];
  bytes = 0;
  shots = 0;
  hits = 0;
  closed: { code: number; reason: string } | null = null;
  readonly socket: WebSocket;
  scenery!: Scenery;
  private ai!: AiDirector;
  private readonly timers: ReturnType<typeof setInterval>[] = [];
  private seq = 0;

  constructor(room: string, mode: string, private readonly fights = false, map = "desert") {
    this.socket = new WebSocket(`${server}/ws/${room}?mode=${mode}&name=Bot&map=${map}`);
    this.socket.addEventListener("message", (e) => this.receive(String(e.data)));
    this.socket.addEventListener("close", (e) => {
      this.closed = { code: e.code, reason: e.reason };
      this.stop();
    });
    this.timers.push(setInterval(() => this.sendInput(), 1000 / 30), setInterval(() => this.runAi(), 100));
  }

  own: Input = { seq: 0, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0, stance: 0 };

  private receive(text: string): void {
    const m = JSON.parse(text) as ServerMessage;
    if (m.t === "welcome") {
      this.you = m.you;
      this.scenery = new Scenery(buildMap(m.map));
      this.ai = new AiDirector(this.scenery.map);
    }
    if (m.t === "roster") this.roster = m.soldiers;
    if (m.t === "scenery") this.scenery.load(m.rows);
    if (m.t !== "snap") return;
    for (const e of m.e) if (e.k === "break") this.scenery.apply(e);
    this.latest = m;
    this.arrivals.push(performance.now());
    this.bytes += text.length;
    this.shots += m.e.filter((e) => e.k === "shot").length;
    this.hits += m.e.filter((e) => e.k === "hit").length;
    if (m.host === this.you) this.ai.hear(m.e);
  }

  private sendInput(): void {
    if (this.socket.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify({ t: "in", i: packInput({ ...this.own, seq: ++this.seq }), v: this.latest?.tick ?? 0 }));
  }

  private runAi(): void {
    const s = this.latest;
    if (!s || s.host !== this.you || this.socket.readyState !== WebSocket.OPEN) return;
    const mine = s.me?.id;
    // Let the AI steer this client's own soldier too, so the test plays a real fight.
    const rows = s.s.map((r) => (this.fights && r[0] === mine ? (r.with(10, 0) as SoldierRow) : r));
    const inputs = this.ai.think(0.1, this.roster, rows, s.orders, s.v, s.g);
    const own = inputs.find((i) => i.id === mine);
    if (own) this.own = own.input;
    this.socket.send(
      JSON.stringify({ t: "ai", i: inputs.filter((i) => i.id !== mine).map((i) => [i.id, packInput(i.input)]) }),
    );
  }

  stop(): void {
    this.timers.forEach(clearInterval);
    this.socket.close();
  }
}

describe.skipIf(!server)("online", { timeout: 60_000 }, () => {
  const clients: TestClient[] = [];
  const connect = (...args: ConstructorParameters<typeof TestClient>) => {
    const c = new TestClient(...args);
    clients.push(c);
    return c;
  };
  afterEach(() => clients.splice(0).forEach((c) => c.stop()));

  it("runs a full eight-player match smoothly and survives the host leaving", async () => {
    const room = newRoom();
    const team = Array.from({ length: 8 }, () => connect(room, "versus"));
    await wait(1500);
    const ninth = connect(room, "versus");
    await wait(500);
    expect(ninth.closed?.code).toBe(4001);

    const start = team.map((c) => ({ tick: c.latest!.tick, n: c.arrivals.length, bytes: c.bytes }));
    await wait(5000);
    team.forEach((c, i) => {
      const rate = (c.latest!.tick - start[i].tick) / 5;
      expect(rate).toBeGreaterThan(28.5);
      expect(rate).toBeLessThan(31.5);
    });
    const gaps = team[7].arrivals.slice(start[7].n).map((t, i, a) => (i ? t - a[i - 1] : 66)).sort((a, b) => a - b);
    const kbps = (team[7].bytes - start[7].bytes) / 5 / 1024;
    console.log(`snapshot gap p95 ${gaps[Math.floor(gaps.length * 0.95)].toFixed(0)} ms, ${kbps.toFixed(1)} KB/s per player`);

    const host = team.find((c) => c.you === c.latest!.host)!;
    const others = team.filter((c) => c !== host);
    const round = others[0].latest!.s.map((r) => r[9]);
    host.stop();
    await wait(800);
    const after = others[0].latest!;
    expect(others.some((c) => c.you === after.host)).toBe(true);
    expect(after.s.map((r) => r[9])).toEqual(round);
    expect(after.s.filter((r) => r[10] === 0)).toHaveLength(1);
  });

  it("shows a late joiner the same damage as the player who caused it", async () => {
    const room = newRoom();
    const shooter = connect(room, "coop");
    await wait(500);
    const { x, z } = shooter.latest!.me!;
    const wall = shooter.scenery.pieces.find((p) => p.whole.kind === "sandbag" && p.whole.x === -4 && p.whole.z === 58)!;
    const { yaw, pitch } = aimAngles({ x, y: shooter.latest!.me!.y + 1.6, z }, wall.whole);
    shooter.own = { ...shooter.own, yaw, pitch, buttons: Button.Fire | Button.Aim };
    for (let i = 0; i < 40 && shooter.scenery.state().length === 0; i++) await wait(500);
    expect(shooter.scenery.state().length).toBeGreaterThan(0);
    shooter.own = { ...shooter.own, buttons: 0 };
    await wait(300);
    const late = connect(room, "coop");
    await wait(500);
    expect(late.scenery.map.boxes).toEqual(shooter.scenery.map.boxes);
  });

  it("plays a co-op fight with host-run AI on both sides", async () => {
    const c = connect(newRoom(), "coop", true);
    for (let i = 0; i < 40 && c.hits < 3; i++) await wait(1000);
    console.log(`${c.shots} shots, ${c.hits} hits, phase ${c.latest?.phase}`);
    expect(c.hits).toBeGreaterThanOrEqual(3);
  });

  it("disconnects malformed and flooding clients", async () => {
    const bad = connect(newRoom(), "coop");
    const flood = connect(newRoom(), "coop");
    await wait(500);
    bad.socket.send('{"t":"in","i":[1,9,0,0,0,0,0],"v":0}');
    for (let i = 0; i < 200; i++) flood.socket.send('{"t":"order","order":"hold","to":null}');
    await wait(500);
    expect(bad.closed?.code).toBe(1008);
    expect(flood.closed?.code).toBe(1008);
  });

  it("saves, lists, plays, changes and deletes a map", async () => {
    const api = `${server!.replace(/^ws/, "http")}/api/maps`;
    const send = (method: string, path: string, body?: unknown, key = "") =>
      fetch(api + path, { method, headers: { "X-Map-Key": key }, body: body === undefined ? undefined : JSON.stringify(body) });
    const file = { ...desert(), name: `Test ${newRoom()}` };
    const saved = await send("POST", "", file);
    expect(saved.status).toBe(201);
    const { id, key } = (await saved.json()) as { id: string; key: string };
    const listed = (await (await fetch(api)).json()) as { id: string; name: string }[];
    expect(listed.find((m) => m.id === id)?.name).toBe(file.name);
    expect(JSON.stringify(listed)).not.toMatch(/key|owner/);
    expect(await (await fetch(`${api}/${id}`)).json()).toEqual(file);

    const room = newRoom();
    const first = connect(room, "coop", false, id);
    await wait(700);
    expect(first.scenery.map.name).toBe(file.name);
    // Editing the map doesn't change a match already running on it, and the room's map beats the link's.
    expect((await send("PUT", `/${id}`, { ...file, items: [] }, "0".repeat(64))).status).toBe(403);
    expect((await send("PUT", `/${id}`, { ...file, items: [] }, key)).status).toBe(200);
    const second = connect(room, "coop", false, "forest");
    await wait(500);
    expect(second.scenery.map.boxes).toEqual(first.scenery.map.boxes);

    expect((await send("DELETE", `/${id}`)).status).toBe(403);
    expect((await send("DELETE", `/${id}`, undefined, key)).status).toBe(200);
    expect((await fetch(`${api}/${id}`)).status).toBe(404);
    const late = connect(newRoom(), "coop", false, id);
    await wait(500);
    expect(late.closed?.code).toBe(4004);
  });

  it("refuses bad, unplayable and oversized maps, and saves from another site", async () => {
    const api = `${server!.replace(/^ws/, "http")}/api/maps`;
    const post = (body: string, headers = {}) => fetch(api, { method: "POST", body, headers });
    expect((await post("{")).status).toBe(400);
    expect((await post(JSON.stringify({ ...desert(), size: 5000 }))).status).toBe(400);
    expect((await post(JSON.stringify({ ...desert(), zones: [] }))).status).toBe(422);
    expect((await post(" ".repeat(200 * 1024))).status).toBe(413);
    expect((await post(JSON.stringify(desert()), { Origin: "https://elsewhere.example" })).status).toBe(403);
  });

  it("refuses sockets opened by another site", async () => {
    const http = server!.replace(/^ws/, "http");
    const headers = { Upgrade: "websocket", Connection: "Upgrade", Origin: "https://elsewhere.example" };
    const { get } = await import(http.startsWith("https") ? "node:https" : "node:http");
    const status = await new Promise((done, fail) => {
      get(`${http}/ws/ABCD`, { headers }, (r: { statusCode: number }) => done(r.statusCode))
        .on("upgrade", () => done(101))
        .on("error", fail);
    });
    expect(status).toBe(403);
  });
});
