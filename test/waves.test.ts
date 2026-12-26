import { describe, expect, it } from "vitest";
import { AiDirector } from "../shared/ai";
import { Driver } from "../shared/driver";
import { VehicleStatus } from "../shared/fleet";
import { buildMap, mapProblems } from "../shared/map-build";
import { type MapFile, parseMapFile } from "../shared/map-file";
import { BUILT_IN, BUILT_IN_IDS } from "../shared/maps";
import { sketch } from "../shared/maps/sketch";
import { distance2d, seededRandom } from "../shared/math";
import type { NavGrid, Point } from "../shared/nav";
import { GRENADES, Life, MAX_HP } from "../shared/soldier";
import { findEntries, planWave, WAVES } from "../shared/waves";
import { World } from "../shared/world";

const field = (more: Partial<MapFile> = {}): MapFile => ({
  ...sketch({
    name: "Field", biome: "desert", hour: 12, size: 180, relief: 20, water: null, height: () => 5,
    zones: [{ x: 0, z: 0, radius: 5, count: 3 }],
    spawns: [{ x: 0, z: 70, yaw: 0 }, { x: 0, z: -70, yaw: 3 }],
    vehicles: [{ kind: "jeep", x: 20, z: 70, yaw: 0, team: 0 }, { kind: "truck", x: 0, z: -20, yaw: 0, team: 1, crew: 3 }],
  }),
  ...more,
});

/** One player who stands still, on a squad that can be made impossible to kill. */
function play(file: MapFile, { immortal = true, seed = 5 } = {}) {
  const w = new World("waves", seededRandom(seed), buildMap(file));
  w.addPlayer(1, "A");
  const ai = new AiDirector(w.map, seededRandom(seed + 1));
  w.scenery.listen((area) => ai.mapChanged(area));
  const squad = w.soldiers.filter((s) => s.team === 0);
  const enemies = () => w.soldiers.filter((s) => s.team === 1 && s.life === Life.Active);
  let tick = 0;
  /** Stops early when `until` says so, and returns whether it did. */
  const run = (seconds: number, until: () => boolean = () => false): boolean => {
    for (let i = 0; i < seconds * 30; i++) {
      if (until()) return true;
      if (immortal) for (const s of squad) if (s.life === Life.Active) s.hp = 1000;
      if (tick++ % 3 === 0) {
        w.setAiInputs(1, ai.think(0.1, w.roster(), w.rows(), w.orderRows(1), w.fleet.rows(), [], undefined, w.awareness.rows(), w.arms().guns, [], [], w.jobRows()));
      }
      w.step();
      w.takeRecruits();
      ai.hear(w.takeEvents());
    }
    return until();
  };
  /** Kill whoever is there until the wave is beaten. */
  const beat = () => {
    run(120, () => {
      for (const s of enemies()) s.life = Life.Dead;
      return w.waveRow()!.next !== null;
    });
  };
  return { w, run, beat, squad, enemies };
}

describe("wave plans", () => {
  it("never get easier, and grow in more than numbers", () => {
    for (let n = 1; n < 40; n++) {
      const [a, b] = [planWave(n, 1), planWave(n + 1, 1)];
      expect(b.count).toBeGreaterThanOrEqual(a.count);
      expect(b.traits.skill).toBeGreaterThanOrEqual(a.traits.skill);
      expect(b.traits.grenades).toBeGreaterThanOrEqual(a.traits.grenades);
      expect(b.fronts).toBeGreaterThanOrEqual(a.fronts);
      expect(b.vehicles.length).toBeGreaterThanOrEqual(a.vehicles.length);
      expect(b.snipers).toBeGreaterThanOrEqual(a.snipers);
      expect(b.gap).toBeLessThanOrEqual(a.gap);
    }
    expect(planWave(1, 1).vehicles).toEqual([]);
    expect(planWave(12, 1).vehicles).toContain("truck");
    expect(planWave(5, 4).count).toBeGreaterThan(planWave(5, 1).count);
    expect(planWave(1000, 4).count).toBe(WAVES.most);
  });
});

describe("wave marks in map files", () => {
  const good = field({
    stands: [{ x: 0, z: 0, yaw: 0 }],
    entries: [{ x: 70, z: 0, by: "foot" }, { x: -70, z: 0, by: "vehicle" }],
  });

  it("survive saving and are used", () => {
    expect(parseMapFile(JSON.parse(JSON.stringify(good)))).toEqual({ file: good });
    expect(mapProblems(good)).toEqual([]);
    const { foot, vehicles } = findEntries(buildMap(good));
    expect(foot).toEqual([{ x: 70, z: 0 }]);
    expect(vehicles).toMatchObject([{ x: -70, z: 0 }]);
    const { squad } = play(good);
    for (const s of squad) expect(distance2d(s.body, { x: 0, z: 0 })).toBeLessThan(4);
  });

  it("are checked like everything else", () => {
    const bad: Partial<Record<keyof MapFile, unknown>>[] = [
      { stands: [good.stands[0], good.stands[0]] },
      { stands: [{ x: 0, z: 0 }] },
      { entries: [{ x: 0, z: 500, by: "foot" }] },
      { entries: [{ x: 0, z: 70, by: "boat" }] },
      { entries: Array(17).fill(good.entries[0]) },
      { entries: null, stands: 3 },
    ];
    for (const change of bad) expect(parseMapFile({ ...good, ...change })).toHaveProperty("error");
    expect(mapProblems({ ...good, entries: [{ x: 20, z: 0, by: "foot" }] })).toHaveLength(1);
  });

  it.each(BUILT_IN_IDS)("can be missing: %s still has ways in for both", (id) => {
    const map = buildMap({ ...BUILT_IN[id](), stands: [], entries: [] });
    const { foot, vehicles } = findEntries(map);
    expect(foot.length).toBeGreaterThanOrEqual(4);
    expect(vehicles.length).toBeGreaterThanOrEqual(2);
    for (const e of [...foot, ...vehicles]) expect(distance2d(e, map.spawns[0])).toBeGreaterThan(WAVES.keepAway);
  });
});

describe("built-in maps", () => {
  it.each(BUILT_IN_IDS)("%s keeps its vehicle entries clear of parked vehicles", (id) => {
    const { w } = play(BUILT_IN[id]());
    for (const e of findEntries(w.map).vehicles) {
      for (const v of w.fleet.vehicles) expect(distance2d(v.state, e)).toBeGreaterThan(WAVES.parking);
    }
  });
});

describe("wave drivers", () => {
  const drive = (path: Point[] | null) => {
    const nav = { setParked() {}, isOpen: () => true, findPath: () => path } as unknown as NavGrid;
    const driver = new Driver("jeep", nav);
    const pose = { x: 0, y: 0, z: 0, q: { x: 0, y: 0, z: 0, w: 1 } };
    return { driver, drive: driver.drive(pose, { end: "stay", points: [{ x: 0, z: -50 }] }, [], false, 100, 0.1) };
  };

  it("set off forwards", () => {
    expect(drive([{ x: 0, z: -50 }]).drive.throttle).toBeGreaterThan(0);
  });

  it("wait for a better report when they can't reach where the squad was last seen", () => {
    expect(drive(null).driver.finished).toBe(false);
  });
});

describe("wave mode", () => {
  it("starts empty, then sends a wave that comes to a squad that stays out of sight", () => {
    // A ridge hides the squad, so only their orders can lead the enemies there.
    const { w, run, enemies, squad } = play(field({
      ...sketch({ ...field(), height: (_x, z) => 4 + 14 * Math.exp(-(((z - 45) / 7) ** 2)) }),
      entries: [{ x: 0, z: -60, by: "foot" }],
    }));
    expect(enemies()).toEqual([]);
    expect(w.phase).toBe("playing");
    expect(w.waveRow()).toEqual({ n: 0, left: 0, next: WAVES.firstBreak });
    expect(w.fleet.vehicles.filter((v) => v.status === VehicleStatus.Fine)).toHaveLength(1);
    run(WAVES.firstBreak + 1);
    expect(enemies().length).toBeGreaterThan(0);
    expect(run(80, () => enemies().some((e) => squad.some((s) => distance2d(s.body, e.body) < 25)))).toBe(true);
  }, 20_000);

  it("lets squad mates open fire without waiting for the player", () => {
    const { run, enemies, squad } = play(field({ stands: [{ x: 0, z: 40, yaw: 0 }] }));
    run(WAVES.firstBreak + 5, () => enemies().length > 0);
    const [foe] = enemies();
    foe.hp = 1e6;
    const fired = run(6, () => {
      for (const e of enemies()) if (e !== foe) e.life = Life.Dead;
      Object.assign(foe.body, { x: 0, z: 0, grenades: 0, ammo: 0, reserve: 0, stowedAmmo: 0, stowedReserve: 0 });
      return squad.slice(1).some((s) => s.firedAt > 0);
    });
    expect(fired).toBe(true);
    expect(foe.firedAt).toBeLessThanOrEqual(0);
  }, 20_000);

  it("gives a dead player their soldier back after the wave", () => {
    const { w, run, beat, squad } = play(field());
    run(WAVES.firstBreak + 1);
    squad[0].life = Life.Dead;
    run(1);
    expect(w.players.get(1)!.soldier).toBe(0);
    beat();
    expect(squad[0]).toMatchObject({ life: Life.Active, controller: 1 });
    expect(w.players.get(1)!.soldier).toBe(0);
  }, 20_000);

  it("brings the squad back between waves and clears the bodies away", () => {
    const { w, run, beat, squad, enemies } = play(field(), { immortal: false });
    run(WAVES.firstBreak + 1);
    const [me, down, dead] = squad;
    down.life = Life.Downed;
    down.bleedOut = 1e6;
    dead.life = Life.Dead;
    me.hp = 5;
    me.body.grenades = 0;
    beat();
    expect(w.waveRow()).toMatchObject({ n: 1, left: 0 });
    for (const s of squad) expect(s).toMatchObject({ life: Life.Active, hp: MAX_HP });
    expect(me.body.grenades).toBe(GRENADES);
    run(WAVES.body + 1);
    expect(w.soldiers.filter((s) => s.team === 1).every((s) => s.gone)).toBe(true);
    expect(w.rows().filter((r) => r[0] >= 4).every((r) => r[21] === 0)).toBe(true);
    expect(run(WAVES.pause, () => enemies().length > 0)).toBe(true);
    expect(w.score[0]).toBe(2);
  }, 20_000);

  it("drives later waves in, lets them out to fight, and clears the vehicles", () => {
    const { w, run, beat, enemies } = play(field({ stands: [{ x: 0, z: 0, yaw: 0 }], entries: [{ x: -75, z: 0, by: "vehicle" }] }));
    while (w.waveRow()!.n < WAVES.vehicles[0] - 1) {
      run(WAVES.pause + 1, () => w.waveRow()!.next === null);
      beat();
    }
    const brought = () => w.fleet.vehicles.filter((v) => v.brought);
    expect(run(60, () => brought().length > 0)).toBe(true);
    const crew = enemies().filter((s) => s.crew !== undefined);
    expect(crew.length).toBeGreaterThan(1);
    expect(brought()[0].seats).toContain(crew[0].id);
    for (const s of crew) s.hp = 1e6;
    expect(run(40, () => crew.every((s) => !w.fleet.rideOf(s.id)))).toBe(true);
    expect(distance2d(brought()[0].state, { x: -75, z: 0 })).toBeGreaterThan(25);
    beat();
    run(WAVES.pause / 2 + 1);
    expect(brought()).toEqual([]);
  }, 30_000);

  it("never has more enemies than the limit, and sends in again whoever got stuck", () => {
    const { w, run, enemies } = play(field());
    run(WAVES.firstBreak + 1);
    const before = w.waveRow()!.left;
    const [lost] = enemies();
    // Somewhere they can't walk from, far from everyone.
    const hold = () => Object.assign(lost.body, { x: 88, z: -88, vx: 0, vz: 0 });
    let resent = false;
    run(WAVES.stuck + 5, () => {
      if (w.soldiers[lost.id] === lost && !lost.gone) hold();
      else resent = true;
      expect(enemies().length).toBeLessThanOrEqual(WAVES.alive);
      return resent;
    });
    expect(resent).toBe(true);
    expect(w.waveRow()!.left).toBeLessThanOrEqual(before);
  }, 20_000);

  it("ends when the squad falls, reports the wave, and starts over", () => {
    const { w, run, squad } = play(field(), { immortal: false });
    run(WAVES.firstBreak + 1);
    for (const s of squad) s.life = Life.Dead;
    run(0.2);
    expect(w.phase).toBe("won1");
    expect(w.result()).toMatchObject({ winner: 1, score: [1, 0] });
    run(9);
    expect(w.phase).toBe("playing");
    expect(w.score[0]).toBe(0);
    expect(w.soldiers.filter((s) => s.team === 0 && s.life === Life.Active)).toHaveLength(4);
  });
});
