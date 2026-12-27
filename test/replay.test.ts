import { describe, expect, it } from "vitest";
import { MatchFeed } from "../client/feed";
import { isHeader, isPart } from "../client/replay/check";
import { pack, ReplayFile, writeReplay } from "../client/replay/file";
import type { ReplayHeader } from "../client/replay/format";
import { Recorder, type Recording } from "../client/replay/recorder";
import { Replay } from "../client/replay/replay";
import { AiDirector } from "../shared/ai";
import { buildMap } from "../shared/map-build";
import { BUILT_IN } from "../shared/maps";
import { distance2d, seededRandom } from "../shared/math";
import type { MapFile } from "../shared/map-file";
import type { GameEvent, Mode, ServerMessage } from "../shared/protocol";
import { Life } from "../shared/soldier";
import { Scenery } from "../shared/scenery";
import { World } from "../shared/world";

const nothing = { roster() {}, recruits() {}, events() {}, own() {} };

/** Stands in for the connection to a server. */
class Live extends MatchFeed {
  readonly recorder: Recorder;
  constructor(map: MapFile, mode: Mode, done: (r: Recording) => void) {
    super(nothing);
    [this.you, this.mode, this.scenery] = [1, mode, new Scenery(buildMap(map))];
    this.recorder = new Recorder(this, done);
    this.recorder.begin(map);
  }
  override get viewTick() { return this.latest?.tick ?? 0; }
  /** Through JSON, so that nothing is shared with the world. */
  hear(m: ServerMessage): void {
    const copy = JSON.parse(JSON.stringify(m)) as ServerMessage;
    this.recorder.take(copy);
    this.take(copy as never);
  }
  get state() { return stateOf(this); }
}

const stateOf = (feed: MatchFeed) => {
  const [, , scenery] = feed.catchUp();
  const { s, v, g, k, a, j } = feed.latest!;
  return { s, v, g, k, a, j, scenery, names: feed.roster.map((r) => r.name) };
};

/** A mission with AI on both sides, explosions, and the player killed after `dies` seconds at the latest. */
function play(mode: Mode, map: MapFile, seconds: number, dies: number) {
  const w = new World(mode, seededRandom(5), buildMap(map));
  const ai = new AiDirector(w.map, seededRandom(6));
  w.addPlayer(1, "Ann");
  const recordings: Recording[] = [];
  const live = new Live(map, mode, (r) => recordings.push(r));
  const states = new Map<number, Live["state"]>();
  live.hear({ t: "roster", round: w.round, soldiers: w.roster() });
  live.hear({ t: "scenery", rows: w.scenery.state(), ground: w.scenery.groundState() });
  live.hear({ t: "players", players: w.playerList() });
  const mine = w.soldiers[w.players.get(1)!.soldier!];
  const kinds = new Set<GameEvent["k"]>();
  let died: number | null = null;
  for (let i = 1; i <= seconds * 30; i++) {
    if (i % 3 === 0) w.setAiInputs(1, ai.think(0.1, w.roster(), w.rows(), w.orderRows(1), w.fleet.rows(), w.grenadeRows(), undefined, w.awareness.rows(), [], [], [], w.jobRows()));
    if (i % 200 === 0) {
      const box = w.map.boxes[(i * 7) % w.map.boxes.length];
      w.explode({ x: box.x, y: box.y, z: box.z }, mine);
    }
    if (i === dies * 30) for (let k = 0; k < 3; k++) w.explode({ ...mine.body }, mine);
    // The others hold out, so that the mission goes on without the player.
    for (const s of w.soldiers) if (s.team === mine.team && s !== mine && s.life === Life.Active) s.hp = 1000;
    w.step();
    const recruits = w.takeRecruits();
    if (recruits.length > 0) live.hear({ t: "recruits", soldiers: recruits });
    if (w.tick % 2 > 0) continue;
    const { s, v } = w.rowsDue(1, w.viewpoint(1));
    const e = w.takeEvents();
    for (const { k } of e) kinds.add(k);
    if (e.some((x) => x.k === "down" && x.id === mine.id)) died ??= w.tick;
    ai.hear(e);
    live.hear({
      t: "snap", tick: w.tick, s: JSON.parse(s), v: JSON.parse(v), e, g: w.grenadeRows(), k: w.arms(null), me: w.ownState(1), phase: w.phase,
      hosts: w.hosts, score: w.score, over: w.over, left: null, wave: w.waveRow(), a: w.awareness.rows(), j: w.jobRows(), w: w.postureRows(), c: w.cargoRows(), car: null, orders: [], heard: [], marks: [],
    });
    if (w.tick % 300 === 0) states.set(w.tick, live.state);
  }
  return { live, states, recordings, kinds, died };
}

/** Loading takes a few turns of the event loop. */
async function run(replay: Replay, until: () => boolean): Promise<void> {
  for (let i = 0; !until(); i++) {
    if (i > 200_000) throw new Error("The replay got stuck");
    if (replay.advance(0.2) === 0) await new Promise((done) => setTimeout(done));
  }
}

const open = async (blob: Blob, map: MapFile) => {
  const failures: unknown[] = [];
  return { failures, replay: new Replay(await ReplayFile.open(blob), new Scenery(buildMap(map)), nothing, (e) => failures.push(e)) };
};

describe.each([["coop", "city"], ["waves", "desert"]] as const)("a recorded %s mission", (mode, id) => {
  const map = BUILT_IN[id]();
  const played = play(mode, map, 65, 50);

  it("shows the same from the start, and from anywhere it jumps to", async () => {
    const { live, states } = played;
    expect([...played.kinds]).toEqual(expect.arrayContaining(["hit", "down", "break", "blast", ...(mode === "waves" ? ["shot"] : [])]));
    const { info, file } = (await live.recorder.finish())!;
    expect(info).toMatchObject({ outcome: "left", title: map.name, team: 0, you: 1 });
    expect(played.died).not.toBeNull();
    expect(info.deaths[0]).toBe(played.died);

    const { replay, failures } = await open(file, map);
    expect(replay.file.header.parts.length).toBeGreaterThan(2);
    await replay.jump(0);
    await run(replay, () => !replay.playing);
    expect(stateOf(replay)).toEqual(live.state);
    // Backwards, forwards, and into the middle of a part. The view trails the newest snapshot by 3.5 ticks.
    for (const tick of [900, 1500, 300]) {
      await replay.jump((tick - 3.5 - replay.from) / 30);
      const { s, v, ...rest } = stateOf(replay);
      const then = states.get(tick)!;
      expect(rest).toEqual({ g: then.g, k: then.k, a: then.a, j: then.j, scenery: then.scenery, names: then.names });
      expect(s).toEqual(then.s);
      expect(v).toEqual(then.v);
    }
    // Where somebody goes next is where they are found a moment later.
    await replay.jump(30);
    replay.playing = true;
    await run(replay, () => replay.time > 30.5);
    const ways = replay.roster.map(({ id }) => ({ id, way: replay.wayOf(id) })).filter(({ way }) => way.length > 3);
    expect(ways.length).toBeGreaterThan(0);
    const { id, way } = ways[0];
    let nearest = Infinity;
    await run(replay, () => {
      const s = replay.sample().soldiers[id];
      nearest = Math.min(nearest, distance2d(s, way[2]));
      return replay.time > 37;
    });
    expect(nearest).toBeLessThan(1);
    expect(failures).toEqual([]);
  });

  it("is kept once, when the player leaves after dying", async () => {
    const { live, recordings } = played;
    live.recorder.leave();
    live.recorder.leave();
    await expect.poll(() => recordings.length).toBe(1);
    expect(live.recorder.ready).toBe(false);
  });
});

it("a mission nobody died in isn't kept until it ends", async () => {
  const { live, recordings } = play("coop", BUILT_IN.desert(), 3, 99);
  const quiet = (tick: number, phase: "playing" | "won1") => live.hear({ t: "snap", tick, s: [], v: [], phase });
  live.recorder.leave();
  live.hear({ t: "roster", round: 2, soldiers: live.roster });
  live.hear({ t: "snap", tick: 100, s: [], v: [], g: [], k: { stock: [], loads: [], guns: [] }, phase: "playing" });
  quiet(102, "won1");
  quiet(110, "won1");
  await new Promise((done) => setTimeout(done, 20));
  expect(recordings).toEqual([]);
  quiet(222, "won1");
  await expect.poll(() => recordings.length).toBe(1);
  expect(recordings[0].info).toMatchObject({ outcome: "lost", from: 100, to: 222 });
});

describe("replay files from strangers", () => {
  const map = BUILT_IN.desert();
  const span = { from: 0, to: 4 };
  const row = [0, 1, 0, 1, 0, 0, 0, 0, 0, 100, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 2];
  const outfit = { primary: "rifle", secondary: "pistol", model: "rifleman", camo: "auto", tone: "tan" };
  const good = (change: (p: Record<string, any>) => void = () => {}) => {
    const part = {
      key: [
        { t: "roster", round: 0, soldiers: [{ id: 0, team: 0, role: "assault", name: "Ann", outfit: { ...outfit } }] },
        { t: "scenery", rows: [], ground: [] },
      ],
      messages: [{ t: "snap", tick: 0, s: [[...row]], v: [], g: [], k: { stock: [], loads: [], guns: [] }, e: [{ k: "throw", id: 0 }] }, { t: "snap", tick: 4, s: [], v: [] }],
    };
    change(part);
    return part;
  };
  const header = (more: object = {}) => ({
    version: 1, mode: "coop", title: "Test", you: 1, team: 0, at: 0, outcome: "lost", from: 0, to: 4, deaths: [], map, parts: [{ ...span, bytes: 5 }], ...more,
  });

  it("are refused when anything in a part has the wrong shape", () => {
    expect(isPart(good(), span)).toBe(true);
    expect(isPart(good((p) => Object.assign(p.messages[0], { a: [[0, 1, 1, 0, 3, 7.5, null, 0.4]], j: [[0, 1, 0, 1, 1, null, 3]], w: [[0, 2]], c: [[0, 1, 1, 1, null]] })), span)).toBe(true);
    const bad: ((p: Record<string, any>) => void)[] = [
      (p) => (p.messages[0].s[0][0] = 1e9),
      (p) => (p.messages[0].s[0][0] = "__proto__"),
      (p) => (p.messages[0].s[0][1] = Infinity),
      (p) => (p.messages[0].s[0][1] = null),
      (p) => p.messages[0].s[0].pop(),
      (p) => (p.messages[0].e = [{ k: "constructor" }]),
      (p) => (p.messages[0].e = [{ k: "blast", at: { x: 0, y: 0, z: 0 }, radius: 1e9, by: 0 }]),
      (p) => delete p.messages[0].k,
      (p) => (p.messages[0].a = [[0, 1, 1, 0, 9, null, null, 1]]),
      (p) => (p.messages[0].a = [[0, 1, 1, 0, 1, "8", null, 1]]),
      (p) => (p.messages[0].j = [[0, 999, 0, 1, 1, null, null]]),
      (p) => (p.messages[0].j = 5),
      (p) => (p.messages[0].w = [[0, 3]]),
      (p) => (p.messages[0].w = [0]),
      (p) => (p.messages[0].c = [[0, 1, 1, 1, -1]]),
      (p) => (p.messages[1].tick = 0),
      (p) => (p.messages[1].tick = 5),
      (p) => (p.messages[1].t = "welcome"),
      (p) => (p.key[0].soldiers[0].id = 3),
      (p) => (p.key[0].soldiers[0].outfit.model = "toString"),
      (p) => (p.key[0].soldiers[0].name = { a: 1 }),
      (p) => (p.key[0].soldiers[0].wave = { skill: "9" }),
      (p) => p.key.shift(),
    ];
    for (const change of bad) expect(isPart(good(change), span), String(change)).toBe(false);
  });

  it("are refused when the header is wrong", () => {
    expect(isHeader(header())).toBe(true);
    expect(isHeader(header({ map: { name: "Level", level: "gr-m01" } }))).toBe(true);
    for (const more of [
      { map: { name: "x", level: "../../secret" } }, { map: { ...map, size: 1e6 } }, { map: null }, { mode: "other" }, { parts: [] },
      { to: 9 }, { parts: [{ ...span, bytes: -1 }] }, { deaths: ["x"] },
    ]) expect(isHeader(header(more)), JSON.stringify(more).slice(0, 80)).toBe(false);
  });

  it("open with a message for the player", async () => {
    const blob = async (more: object, part = good()) => {
      const packed = await pack(JSON.stringify(part));
      return writeReplay(header({ parts: [{ ...span, bytes: packed.size }], ...more }) as unknown as ReplayHeader, [packed]);
    };
    const fine = await blob({});
    expect(await (await ReplayFile.open(fine)).read(0)).toEqual(good());
    await expect(ReplayFile.open(new Blob(["hello, this is not one"]))).rejects.toThrow("isn't a replay");
    await expect(ReplayFile.open(fine.slice(0, fine.size - 3))).rejects.toThrow("damaged");
    await expect(ReplayFile.open(fine.slice(0, 40))).rejects.toThrow("damaged");
    await expect(ReplayFile.open(await blob({ version: 99 }))).rejects.toThrow("another version");
    const broken = await ReplayFile.open(await blob({}, good((p) => (p.messages[0].s = 1))));
    await expect(broken.read(0)).rejects.toThrow("damaged");
  });

  it("can't unpack to more than fits in memory", async () => {
    const bomb = await pack(" ".repeat(65 * 2 ** 20));
    expect(bomb.size).toBeLessThan(2 ** 20);
    const file = await writeReplay(header({ parts: [{ ...span, bytes: bomb.size }] }) as unknown as ReplayHeader, [bomb]);
    await expect((await ReplayFile.open(file)).read(0)).rejects.toThrow("damaged");
  });
});
