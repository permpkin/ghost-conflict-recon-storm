import { Vector3 } from "three";
import { beforeEach, describe, expect, it } from "vitest";
import { Foley } from "../client/foley";
import type { SoldierState } from "../client/soldier-view";
import type { Sound } from "../client/sound";
import { buildMap } from "../shared/map-build";
import { desert } from "../shared/maps";
import { type JobKind, JOBS } from "../shared/jobs";
import type { AlertRow, JobRow } from "../shared/protocol";

const map = buildMap(desert());
const enemy = (x: number, z: number, more: Partial<SoldierState> = {}) =>
  ({ hidden: false, x, y: 0, z, yaw: 0, pitch: 0, stance: 0, life: 0, buttons: 0, knock: 0, dive: 0, grip: 0, reloading: false, ...more }) as SoldierState;
const watching = (id: number): AlertRow => [id, 0, 0, 0, 2, null, null, 1];

describe("what enemies say", () => {
  let said: string[];
  let finish: (() => void)[];
  let foley: Foley;
  const start = (hunts = false) => {
    [said, finish] = [[], []];
    const sound = {
      playSmall: () => true, reload() {}, isSpeaking: () => false, silence() {},
      say: (who: number, name: string, _r: string, _d: number, _p: number, part?: number, then?: () => void) => {
        said.push(`${who} ${name}${part === undefined ? "" : ` ${part}`}`);
        if (then) finish.push(then);
        // Conversations here have two parts.
        return part === undefined || part < 2;
      },
    } as unknown as Sound;
    foley = new Foley(sound, map, { heardAt: (at: Vector3) => ({ distance: at.length(), pan: 0 }), hostile: () => true, hunts: () => hunts, gun: () => "rifle" });
  };
  const run = (seconds: number, states: SoldierState[], alerts: AlertRow[] = []) => {
    for (let t = 0; t < seconds; t += 0.1) foley.update(0.1, states, [], alerts);
  };
  beforeEach(() => start());

  it("call out once when they spot someone, and not while they still see them", () => {
    const people = [enemy(0, 0)];
    run(1, people);
    run(10, people, [watching(0)]);
    expect(said).toEqual(["0 spotted"]);
    run(5, people);
    run(1, people, [watching(0)]);
    expect(said.filter((s) => s === "0 spotted")).toHaveLength(2);
  });

  it("chat only while they know of nobody, and take turns", () => {
    run(41, [enemy(0, 0)]);
    expect(new Set(said)).toEqual(new Set(["0 idle"]));
    start();
    const pair = [enemy(0, 0), enemy(3, 0)];
    while (said.length === 0) run(0.1, pair);
    finish[0]();
    const [first, second] = said.map((s) => s.split(" "));
    expect(first[1]).toMatch(/^talk:/);
    expect(second).toEqual([first[0] === "0" ? "1" : "0", first[1], "1"]);
    run(0.1, pair, [watching(0)]);
    const before = said.length;
    finish[1]();
    expect(said).toHaveLength(before);
  });

  it("have nothing to chat about when they came for the squad, and can't speak when held or dead", () => {
    start(true);
    run(60, [enemy(0, 0)]);
    start();
    run(60, [enemy(0, 0, { grip: -1 }), enemy(20, 0, { life: 2 }), enemy(40, 0, { hidden: true })], [watching(0), watching(1), watching(2)]);
    expect(said).toEqual([]);
  });

  it("warn of a grenade when it lands near them", () => {
    const people = [enemy(5, 0), enemy(2, 0), enemy(40, 0)];
    for (const y of [3, 2.5, 2, 1.5, 1, 1.1, 1.2]) foley.update(0.1, people, [[7, 0, y, 0]], []);
    expect(said).toEqual(["1 grenade"]);
  });

  it("speak once when they give an order, report or curse a driver, and search without a word", () => {
    start(true);
    const job = (kind: JobKind, stage: 0 | 1 = 0): JobRow => [0, JOBS.indexOf(kind), stage, 0, 0, null, 1];
    const people = [enemy(0, 0), enemy(3, 0)];
    const during = (row: JobRow) => {
      said = [];
      for (let i = 0; i < 15; i++) foley.update(0.1, people, [], [watching(0), watching(1)], [row]);
      return said;
    };
    foley.update(0.1, people, [], [watching(0), watching(1)]);
    expect(during(job("order"))).toEqual(["0 spotted"]);
    expect(during(job("order", 1))).toEqual([expect.stringMatching(/^0 talk:\d+ 0$/)]);
    expect(during(job("report"))).toEqual([expect.stringMatching(/^0 talk:\d+ 0$/)]);
    expect(during(job("rage"))).toEqual(["0 grenade"]);
    expect(during(job("inspect"))).toEqual(["0 spotted"]);
    expect(during(job("call"))).toEqual([]);
    for (const kind of ["up", "look", "sweep"] as const) expect(during(job(kind))).toEqual([]);
  });
});
