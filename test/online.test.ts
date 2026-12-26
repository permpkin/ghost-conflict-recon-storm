import { afterEach, describe, expect, it } from "vitest";
import { AiDirector } from "../shared/ai";
import { buildMap } from "../shared/map-build";
import { LIMITS } from "../shared/map-file";
import { desert } from "../shared/maps";
import { aimAngles } from "../shared/math";
import { type MapInfo, type MatchSummary, packAi, packInput, type PlayerInfo, type RoomInfo, type RosterEntry, type ServerMessage, type SoldierRow } from "../shared/protocol";
import { Scenery } from "../shared/scenery";
import { Timeline } from "../shared/timeline";
import { Button, type Input } from "../shared/soldier";

/** Plays against a running server: start one with `npm start`, then `npm run test:online`. */
const server = process.env.ONLINE_URL;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const newRoom = () => `T${Math.random().toString(36).slice(2, 9).toUpperCase()}`;

class TestClient {
  you = 0;
  roster: RosterEntry[] = [];
  private readonly timeline = new Timeline();
  get latest() {
    return this.timeline.latest;
  }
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

  invite = "";
  difficulty = "";
  players: PlayerInfo[] = [];
  notices: string[] = [];

  constructor(room: string, mode: string, private readonly fights = false, map = "desert", more: Record<string, string> = {}, cookie = "") {
    const query = new URLSearchParams({ mode, name: "Bot", map, ...more });
    // Node's WebSocket takes headers, which the browser types don't know about.
    const options = { headers: { Cookie: cookie } } as unknown as string[];
    this.socket = new WebSocket(`${server}/ws/${room}?${query}`, options);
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
      if ("level" in m.map) throw new Error("Expected a map");
      this.you = m.you;
      this.invite = m.invite;
      this.difficulty = m.difficulty;
      this.scenery = new Scenery(buildMap(m.map));
      this.ai = new AiDirector(this.scenery.map);
    }
    if (m.t === "players") this.players = m.players;
    if (m.t === "notice") this.notices.push(m.text);
    if (m.t === "roster") {
      this.roster = m.soldiers;
      this.timeline.reset();
    }
    if (m.t === "recruits") for (const r of m.soldiers) this.roster[r.id] = r;
    if (m.t === "scenery") this.scenery.load(m.rows, m.ground);
    if (m.t !== "snap") return;
    const { e: events, hosts } = this.timeline.add(m);
    for (const e of events) {
      if (e.k === "break") this.scenery.apply(e);
      else if (e.k === "dig") this.scenery.applyGround(e.rows);
    }
    this.arrivals.push(performance.now());
    this.bytes += text.length;
    this.shots += events.filter((e) => e.k === "shot").length;
    this.hits += events.filter((e) => e.k === "hit").length;
    if (hosts.includes(this.you)) this.ai.hear(events);
  }

  /** Leave our side's AI standing still. */
  passive = false;

  private sendInput(): void {
    if (this.socket.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify({ t: "in", i: [packInput({ ...this.own, seq: ++this.seq })], v: this.latest?.tick ?? 0 }));
  }

  private runAi(): void {
    const s = this.latest;
    if (!s || !s.hosts.includes(this.you) || this.socket.readyState !== WebSocket.OPEN) return;
    const mine = s.me?.id;
    // Let the AI steer this client's own soldier too, so the test plays a real fight.
    const rows = s.s.map((r) => (this.fights && r[0] === mine ? (r.with(10, 0) as SoldierRow) : r));
    const inputs = this.ai.think(0.1, this.roster, rows, s.orders, s.v, s.g, ([0, 1] as const).filter((t) => s.hosts[t] === this.you && !(t === 0 && this.passive)), s.a, s.k.guns, [], [], s.j, s.w, s.targets);
    const own = inputs.find((i) => i.id === mine);
    if (own) this.own = own.input;
    this.socket.send(
      JSON.stringify({ t: "ai", i: inputs.filter((i) => i.id !== mine).map(packAi) }),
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

    const host = team.find((c) => c.you === c.latest!.hosts[0])!;
    const others = team.filter((c) => c !== host);
    const round = others[0].latest!.s.map((r) => r[7]);
    host.stop();
    await wait(800);
    const after = others[0].latest!;
    expect(others.some((c) => c.you === after.hosts[0])).toBe(true);
    expect(after.s.map((r) => r[7])).toEqual(round);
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
    for (let i = 0; i < 80 && shooter.scenery.state().length === 0; i++) await wait(500);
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

  it("sends waves in, and tells late joiners who is there", async () => {
    const room = newRoom();
    const a = connect(room, "waves", true);
    await wait(1000);
    expect(a.latest!.wave).toMatchObject({ n: 0, left: 0 });
    for (let i = 0; i < 40 && !a.latest!.s.some((r) => r[0] >= 4 && r[7] === 0); i++) await wait(500);
    expect(a.latest!.wave).toMatchObject({ n: 1, next: null });
    const b = connect(room, "coop");
    await wait(700);
    const here = b.latest!.s.filter((r) => r[0] >= 4 && r[21] === 1);
    expect(here.length).toBeGreaterThan(0);
    for (const [id] of here) expect(b.roster[id].wave).toEqual(a.roster[id].wave);
  }, 40_000);

  it("shows everyone the guns and looks each player picked, and ignores made-up ones", async () => {
    const room = newRoom();
    const mine = Array(4).fill("smg,heavypistol,recon,snow,dark,on").join(";");
    const a = connect(room, "coop", false, "desert", { outfits: mine });
    await wait(500);
    const b = connect(room, "coop", false, "desert", { outfits: mine.replaceAll("smg", "railgun") });
    await wait(700);
    const outfit = { primary: "smg", secondary: "heavypistol", model: "recon", camo: "snow", tone: "dark", silencer: "on" };
    const theirs = b.latest!.me!.id;
    for (const c of [a, b]) {
      expect(c.roster.filter((r) => r.team === 0 && r.id !== theirs).map((r) => r.outfit)).toEqual(Array(3).fill(outfit));
      expect(c.roster[theirs].outfit.primary).not.toBe("smg");
    }
    b.socket.send(JSON.stringify({ t: "outfits", outfits: mine.replaceAll("smg", "marksman") }));
    await wait(500);
    for (const c of [a, b]) expect(c.roster[theirs].outfit).toEqual({ ...outfit, primary: "marksman" });
    expect(b.latest!.me!.ammo).toBe(10);
    b.socket.send(JSON.stringify({ t: "outfits", outfits: "nonsense" }));
    await wait(300);
    expect(b.closed?.code).toBe(1008);
  });

  it("puts people in the squads they choose, before and during a match", async () => {
    const room = newRoom();
    const a = connect(room, "coop");
    await wait(500);
    const b = connect(room, "coop", false, "desert", { squad: "own" });
    const c = connect(room, "coop");
    await wait(700);
    const squads = (from: TestClient) => [a, b, c].map((p) => from.roster[from.latest!.s.find((r) => r[10] === p.you)![0]].squad);
    for (const p of [a, b, c]) expect(squads(p)).toEqual([0, 1, 0]);
    c.socket.send(JSON.stringify({ t: "squad", squad: null }));
    await wait(700);
    for (const p of [a, b, c]) {
      expect(squads(p)).toEqual([0, 1, 2]);
      expect(p.roster.filter((r) => r.team === 0)).toHaveLength(12);
      expect(p.latest!.s).toHaveLength(p.roster.length);
    }
    expect([a, b, c].map((c) => a.players.find((p) => p.id === c.you)?.squad)).toEqual([0, 1, 2]);
  });

  it("disconnects malformed and flooding clients", async () => {
    const bad = connect(newRoom(), "coop");
    const flood = connect(newRoom(), "coop");
    await wait(500);
    bad.socket.send('{"t":"in","i":[[1,9,0,0,0,0,0]],"v":0}');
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
    const list = async (query = "") => (await (await fetch(api + query)).json()) as MapInfo[];
    expect((await list()).some((m) => m.id === id), "guests' maps are unlisted").toBe(false);
    const known = (await list(`?ids=${id}`)).find((m) => m.id === id);
    expect(known).toMatchObject({ name: file.name, mine: false, owned: false });
    expect(JSON.stringify(known)).not.toMatch(/key|owner/);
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
    expect((await post(JSON.stringify({ ...desert(), zones: [], vehicles: [] }))).status).toBe(422);
    expect((await post(" ".repeat(LIMITS.bytes + 1))).status).toBe(413);
    expect((await post(JSON.stringify(desert()), { Origin: "https://elsewhere.example" })).status).toBe(403);
  });

  /** Signs in to a test account, which only a local server allows. */
  async function signIn(name: string): Promise<string> {
    const response = await fetch(`${server!.replace(/^ws/, "http")}/auth/test/start?as=${name}`, { redirect: "manual" });
    expect(response.status).toBe(302);
    return response.headers.get("Set-Cookie")!.split(";")[0];
  }

  it("lists public matches, and lets in accounts and invited friends only", async () => {
    const api = `${server!.replace(/^ws/, "http")}/api`;
    const room = newRoom();
    const [ann, bob] = [await signIn("Ann"), await signIn("Bob")];
    const guest = connect(room, "versus", false, "desert", { visit: "public" });
    await wait(400);
    expect(guest.closed?.code).toBe(4003);

    const first = connect(room, "versus", false, "desert", { visit: "public", team: "1" }, ann);
    await wait(700);
    expect(first.players[0].team).toBe(1);
    const listed = async () => ((await (await fetch(`${api}/rooms`)).json()) as RoomInfo[]).find((r) => r.room === room);
    expect(await listed()).toMatchObject({ mode: "versus", players: 1, max: 8 });
    expect(JSON.stringify(await listed())).not.toContain(first.invite);

    const stranger = connect(room, "versus", false, "desert", { visit: "listed" });
    const forged = connect(room, "versus", false, "desert", { visit: "listed", account: "me" });
    const friend = connect(room, "versus", false, "desert", { invite: first.invite });
    const second = connect(room, "versus", false, "desert", { visit: "listed" }, bob);
    await wait(700);
    expect(stranger.closed?.code).toBe(4003);
    expect(forged.closed?.code).toBe(4003);
    expect(friend.closed).toBeNull();
    expect(second.closed).toBeNull();

    // The same account again takes over its seat.
    const again = connect(room, "versus", false, "desert", { visit: "listed" }, bob);
    await wait(500);
    expect(second.closed?.code).toBe(4007);
    expect(again.players).toHaveLength(3);

    first.socket.send(JSON.stringify({ t: "report", id: again.you }));
    first.socket.send(JSON.stringify({ t: "remove", id: again.you }));
    friend.socket.send(JSON.stringify({ t: "remove", id: again.you }));
    await wait(500);
    expect(first.notices).toEqual(["Reported Bot"]);
    expect(again.closed?.code).toBe(4006);
    const back = connect(room, "versus", false, "desert", { visit: "listed" }, bob);
    await wait(400);
    expect(back.closed?.code).toBe(4006);

    for (const c of [first, friend]) c.stop();
    await wait(700);
    expect(await listed()).toBeUndefined();
    const late = connect(room, "versus", false, "desert", { visit: "listed" }, bob);
    await wait(400);
    expect(late.closed?.code).toBe(4005);
  });

  it("gives everyone the difficulty its first player chose, and lists it", async () => {
    const room = newRoom();
    const first = connect(room, "coop", false, "desert", { visit: "public", difficulty: "easy" }, await signIn("Ann"));
    await wait(700);
    const second = connect(room, "coop", false, "desert", { invite: first.invite, difficulty: "elite" });
    await wait(500);
    for (const c of [first, second]) expect(c.difficulty).toBe("easy");
    expect(Math.max(...second.roster.map((r) => r.grenades ?? 0))).toBeLessThanOrEqual(1);
    const rooms = (await (await fetch(`${server!.replace(/^ws/, "http")}/api/rooms`)).json()) as RoomInfo[];
    expect(rooms.find((r) => r.room === room)).toMatchObject({ mode: "coop", difficulty: "easy" });
    const odd = connect(newRoom(), "coop", false, "desert", { difficulty: "impossible" });
    await wait(500);
    expect(odd.difficulty).toBe("normal");
  });

  it("plays at the time and in the weather its first player chose", async () => {
    const room = newRoom();
    const first = connect(room, "coop", false, "desert", { time: "midnight", weather: "sandstorm", windway: "90" });
    await wait(700);
    const second = connect(room, "coop", false, "desert", { time: "midday", weather: "lava" });
    await wait(500);
    for (const c of [first, second]) expect(c.scenery.map).toMatchObject({ hour: 0, weather: "sandstorm", wind: { speed: 13, toward: 90 } });
  });

  it("lets players command a squad from above, unless whoever opened the match turned that off", async () => {
    const above = connect(newRoom(), "coop", false, "desert", { squad: "own", command: "1" });
    const room = newRoom();
    const refused = connect(room, "coop", false, "desert", { commanders: "off", command: "1" });
    await wait(1500);
    expect(above.players[0]).toMatchObject({ commands: true, leads: [0] });
    expect(above.latest!.me).toBeNull();
    expect(above.latest!.s.filter((r) => above.roster[r[0]].team === 0).every((r) => r[10] === 0)).toBe(true);
    expect(refused.players[0]).toMatchObject({ commands: false, leads: [] });
    expect(refused.latest!.me).not.toBeNull();
    expect(refused.notices).toEqual(["Commanders are turned off in this match"]);
  });

  it("gives a lone commander several squads, and takes orders for all of them at once", async () => {
    const above = connect(newRoom(), "coop", false, "desert", { size: "1", squad: "own", squads: "4", command: "1" });
    await wait(1500);
    expect(above.players[0]).toMatchObject({ commands: true, leads: [0, 1, 2, 3] });
    const ours = above.roster.filter((r) => r.team === 0).map((r) => r.id);
    expect(ours).toHaveLength(16);
    const list = ours.map((to) => ({ t: "path", to, stops: [{ x: 0, y: 5, z: 20 }] }));
    for (let i = 0; i < 20; i++) above.socket.send(JSON.stringify({ t: "orders", list }));
    await wait(500);
    expect(above.closed).toBeNull();
    expect(above.latest!.orders.filter((o) => ours.includes(o[0]) && o[1] === 2)).toHaveLength(16);
  });

  it("closes a single-player match to others, with only the soldiers asked for", async () => {
    const room = newRoom();
    const alone = connect(room, "coop", false, "desert", { size: "1", roles: "sniper,medic" });
    await wait(1000);
    const other = connect(room, "coop");
    await wait(500);
    expect(alone.roster.filter((r) => r.team === 0).map((r) => r.role)).toEqual(["sniper", "medic"]);
    expect(other.closed?.code).toBe(4001);
  });

  it("gives each side only the enemies it can see", async () => {
    const room = newRoom();
    const [a, b] = [connect(room, "versus"), connect(room, "versus")];
    await wait(1500);
    for (const c of [a, b]) {
      const team = c.players.find((p) => p.id === c.you)!.team;
      const seen = (r: SoldierRow) => r[21] === 1;
      const [own, foes] = [c.latest!.s.filter((r) => c.roster[r[0]].team === team), c.latest!.s.filter((r) => c.roster[r[0]].team !== team)];
      expect(own.every(seen)).toBe(true);
      expect(foes.some(seen)).toBe(false);
      expect(foes.every((r) => r[1] === 0 && r[3] === 0)).toBe(true);
    }
  });

  it("keeps finished matches for players with accounts", async () => {
    const api = `${server!.replace(/^ws/, "http")}/api`;
    expect((await fetch(`${api}/matches`)).status).toBe(401);
    const cookie = await signIn(`Vet${newRoom()}`);
    const history = async () => (await (await fetch(`${api}/matches`, { headers: { Cookie: cookie } })).json()) as MatchSummary[];
    expect(await history()).toEqual([]);
    // An ambush at the squad's start, so the mission is soon over.
    const file = desert();
    const { x, z } = file.spawns[0];
    const guards = Array.from({ length: 10 }, (_, i) => ({ x: x - 9 + i * 2, z: z - 9, yaw: Math.PI }));
    const map = await fetch(`${api}/maps`, { method: "POST", body: JSON.stringify({ ...file, zones: [], guards }) });
    expect(map.status, await map.clone().text()).toBe(201);
    const c = connect(newRoom(), "coop", false, ((await map.json()) as { id: string }).id, { difficulty: "hard" }, cookie);
    c.passive = true;
    let found: MatchSummary[] = [];
    for (let i = 0; i < 45 && found.length === 0; i++) {
      await wait(1000);
      if (c.latest?.over) found = await history();
    }
    expect(found[0]).toMatchObject({ mode: "coop", difficulty: "hard", open: false, you: 0, players: [{ name: "Bot", team: 0 }] });
  });

  it("ties maps to the account that saved them", async () => {
    const http = server!.replace(/^ws/, "http");
    const [ann, bob] = [await signIn("Ann"), await signIn("Bob")];
    const send = (method: string, path: string, cookie: string, body?: unknown, key = "") =>
      fetch(`${http}/api/maps${path}`, { method, headers: { Cookie: cookie, "X-Map-Key": key }, body: body ? JSON.stringify(body) : undefined });
    const file = { ...desert(), name: `Owned ${newRoom()}` };
    const { id, key } = (await (await send("POST", "", "", file)).json()) as { id: string; key: string };
    // Signing in and saving again claims a guest's map.
    expect(await (await send("PUT", `/${id}`, ann, file, key)).json()).toMatchObject({ id, listed: true });
    expect((await send("PUT", `/${id}`, bob, file, key)).status).toBe(403);
    expect((await send("PUT", `/${id}`, "", file, key)).status).toBe(401);
    const listFor = async (cookie: string) => ((await (await send("GET", "", cookie)).json()) as MapInfo[]).find((m) => m.id === id);
    expect(await listFor(ann)).toMatchObject({ mine: true });
    expect(await listFor(bob)).toMatchObject({ mine: false, owned: true });
    expect((await send("POST", `/${id}`, "")).status).toBe(401);
    for (const name of ["Bob", "Cat", "Dan"]) expect((await send("POST", `/${id}`, await signIn(name))).status).toBe(200);
    expect(await listFor(bob), "hidden after three reports").toBeUndefined();
    expect(await listFor(ann)).toBeDefined();
    expect((await send("DELETE", `/${id}`, ann)).status).toBe(200);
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
