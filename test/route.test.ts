import { describe, expect, it } from "vitest";
import { AiDirector } from "../shared/ai";
import type { GameMap, Route } from "../shared/map";
import { buildMap, mapProblems } from "../shared/map-build";
import { countEnemies, type MapFile, parseMapFile } from "../shared/map-file";
import { BUILT_IN, BUILT_IN_IDS } from "../shared/maps";
import { item, sketch } from "../shared/maps/sketch";
import { distance2d, seededRandom } from "../shared/math";
import type { GameEvent } from "../shared/protocol";
import { joinRoute, nextLeg } from "../shared/route";
import { Button, type Input, Life } from "../shared/soldier";
import { VEHICLE_KINDS, type VehicleKind, VEHICLES } from "../shared/vehicle";
import { World } from "../shared/world";

const line: Route["points"] = [{ x: -30, z: 0 }, { x: 0, z: 0 }, { x: 30, z: 0 }];
/** Open, level ground. The player starts far from everything, behind a hill. */
const field = (more: Partial<MapFile>): MapFile => ({
  ...sketch({
    name: "Field", biome: "desert", hour: 12, size: 180, relief: 20, water: null,
    height: (_x, z) => 4 + 14 * Math.exp(-(((z - 45) / 7) ** 2)),
    zones: [], spawns: [{ x: 0, z: 70, yaw: 0 }, { x: 0, z: -70, yaw: 3 }], vehicles: [],
  }),
  ...more,
});

/** `hidden` keeps the enemies from ever seeing the player's side. */
function play(map: GameMap, hidden = false, seed = 5) {
  const w = new World("coop", seededRandom(seed), map);
  w.addPlayer(1, "A");
  const ai = new AiDirector(w.map, seededRandom(seed + 1));
  w.scenery.listen((area) => ai.mapChanged(area));
  let tick = 0;
  // The player's side stays put, so only the enemies act.
  const rows = () => w.rows().map((r) => {
    if (hidden && w.soldiers[r[0]].team === 0) r[21] = 0;
    return r;
  });
  const run = (seconds: number, each?: (events: GameEvent[]) => void) => {
    for (let i = 0; i < seconds * 30; i++) {
      if (tick++ % 3 === 0) w.setAiInputs(1, ai.think(0.1, w.roster(), rows(), [], w.fleet.rows(), [], undefined, w.awareness.rows(), [], [], [], w.jobRows()).filter((o) => w.soldiers[o.id].team === 1));
      w.step();
      const events = w.takeEvents();
      ai.hear(events);
      each?.(events);
    }
  };
  return { w, run, enemies: w.soldiers.filter((s) => s.team === 1) };
}
/** Records in which order something comes near the points. */
function log(points: Route["points"], at: () => { x: number; z: number }, reach: number) {
  const seen: number[] = [];
  return { seen, note: () => {
    const i = points.findIndex((p) => distance2d(p, at()) < reach);
    if (i >= 0 && seen.at(-1) !== i) seen.push(i);
  } };
}

describe("routes in map files", () => {
  const good = field({
    routes: [{ end: "return", points: line }],
    zones: [{ x: 0, z: 0, radius: 5, count: 2, route: 0 }],
    vehicles: [{ kind: "jeep", x: -30, z: 10, yaw: 0, team: 1, crew: 2, route: 0 }],
  });

  it("survive saving, and count the crew as enemies", () => {
    expect(parseMapFile(JSON.parse(JSON.stringify(good)))).toEqual({ file: good });
    expect(countEnemies(good)).toBe(4);
    expect(mapProblems(good)).toEqual([]);
  });

  it("are empty in maps saved before they existed", () => {
    const { routes: _, stands: _s, entries: _e, sites: _p, ...old } = field({ zones: [{ x: 0, z: 0, radius: 5, count: 2 }] });
    expect(parseMapFile(JSON.parse(JSON.stringify(old)))).toEqual({ file: { ...old, routes: [], stands: [], entries: [], sites: [] } });
  });

  it("are checked like everything else", () => {
    const bad: [string, Partial<Record<keyof MapFile, unknown>>][] = [
      ["one point", { routes: [{ end: "stay", points: [{ x: 0, z: 0 }] }] }],
      ["too many points", { routes: [{ end: "stay", points: Array(17).fill({ x: 0, z: 0 }) }] }],
      ["too many routes", { routes: Array(13).fill(good.routes[0]) }],
      ["outside", { routes: [{ end: "stay", points: [{ x: 0, z: 0 }, { x: 0, z: 91 }] }] }],
      ["ending", { routes: [{ end: "loop", points: line }] }],
      ["missing route", { routes: [], vehicles: [] }],
      ["route by name", { zones: [{ ...good.zones[0], route: "0" }] }],
      ["crew", { vehicles: [{ ...good.vehicles[0], crew: 5 }] }],
      ["routes", { routes: null, zones: [{ ...good.zones[0], route: 0 }] }],
    ];
    for (const [what, change] of bad) expect(parseMapFile({ ...good, ...change }), what).toHaveProperty("error");
  });

  it("can hold toilets and places for bodies, which enemies must be able to get to", () => {
    const toilet = { use: "toilet" as const, x: 20, z: 5 };
    const map = { ...good, sites: [toilet, { use: "bodies" as const, x: -20, z: 5 }] };
    expect(parseMapFile(JSON.parse(JSON.stringify(map)))).toMatchObject({ file: { sites: map.sites } });
    expect(mapProblems(map)).toEqual([]);
    for (const sites of [Array(9).fill(toilet), [{ ...toilet, use: "bar" }], [{ ...toilet, x: 500 }]]) {
      expect(parseMapFile({ ...good, sites })).toHaveProperty("error");
    }
    const blocked = { ...map, items: [item("crate", 20, 5)] };
    expect(mapProblems(blocked)).toEqual([expect.stringContaining("The toilet (place 1)")]);
  });

  it("must be reachable, with room for a vehicle to drive", () => {
    const wall = (z: number, w: number) => item("block", 15, z, { w: 10, d: w, h: 1 });
    // A gap of just over a metre: fine on foot, too narrow for a jeep.
    const items = [-81, -63, -45, -27, -9.5].map((z) => wall(z, 18)).concat([9.8, 27.8, 45.8, 63.8, 81].map((z) => wall(z, 18)));
    const map = { ...good, items, spawns: [{ x: 0, z: 70, yaw: 0 }, { x: 0, z: -70, yaw: 3 }] as MapFile["spawns"] };
    expect(mapProblems(map)).toEqual(["Vehicle 1 (jeep) can't get to point 3 of route 1"]);
  });
});

it("turns around at the end of a route, or stops there", () => {
  const walk = (end: Route["end"]) => {
    const route = { end, points: line };
    const at = [];
    for (let leg: ReturnType<typeof nextLeg> = joinRoute(route, { x: -29, z: 5 }); leg && at.length < 6; leg = nextLeg(route, leg)) at.push(leg.to);
    return at;
  };
  expect(walk("return")).toEqual([0, 1, 2, 1, 0, 1]);
  expect(walk("stay")).toEqual([0, 1, 2]);
  expect(joinRoute({ end: "return", points: line }, { x: 5, z: 0 }, { to: 0, step: -1 })).toEqual({ to: 1, step: -1 });
});

describe("enemies on a route", () => {
  it.each(["return", "stay"] as const)("walk it from end to end (%s)", (end) => {
    const { run, enemies } = play(buildMap(field({ routes: [{ end, points: line }], guards: [{ x: -30, z: 3, yaw: 0, route: 0 }] })));
    const l = log(line, () => enemies[0].body, 4);
    run(end === "return" ? 110 : 60, l.note);
    expect(l.seen.slice(0, 4)).toEqual(end === "return" ? [0, 1, 2, 1] : [0, 1, 2]);
  }, 20_000);

  it("leave it when they notice something and come back afterwards", () => {
    const { w, run, enemies: [e] } = play(buildMap(field({ routes: [{ end: "return", points: line }], guards: [{ x: -30, z: 3, yaw: 0, route: 0 }] })));
    run(5);
    w.awareness.heard(0, { ...e.body, z: e.body.z - 18 }, 48);
    let far = 0;
    run(12, () => (far = Math.max(far, Math.abs(e.body.z))));
    expect(far).toBeGreaterThan(8);
    const l = log(line, () => e.body, 4);
    run(110, l.note);
    expect(l.seen).toContain(2);
  }, 20_000);
});

describe("enemy crews", () => {
  const convoy = (kind: VehicleKind, end: Route["end"], more: Partial<MapFile> = {}) =>
    play(buildMap(field({
      routes: [{ end, points: line }], vehicles: [{ kind, x: -34, z: 8, yaw: 0, team: 1, crew: Math.min(3, VEHICLES[kind].seats.length), route: 0 }], ...more,
    })));

  it.each(VEHICLE_KINDS)("drive a %s back and forth around obstacles", (kind) => {
    const { w, run } = convoy(kind, "return", { items: [item("rock", 14, 0, { w: 4, d: 4 }), item("block", -15, 2)] });
    const [car] = w.fleet.vehicles;
    expect(car.seats.filter((s) => s !== null)).toHaveLength(Math.min(3, car.seats.length));
    const l = log(line, () => car.state, 7);
    run(100, l.note);
    expect(l.seen.slice(0, 5)).toEqual([0, 1, 2, 1, 0]);
    expect(car.hp).toBeGreaterThan(500);
  }, 30_000);

  it("keep going on flat tyres", () => {
    const { w, run } = convoy("jeep", "return");
    const [car] = w.fleet.vehicles;
    // Both on the left, so it pulls that way.
    car.state.flats = 0b0101;
    const l = log(line, () => car.state, 7);
    run(120, l.note);
    expect(l.seen.slice(0, 4)).toEqual([0, 1, 2, 1]);
  }, 30_000);

  it("get out at the end of a one-way route and stay there", () => {
    const { w, run, enemies } = convoy("jeep", "stay");
    run(60);
    const [car] = w.fleet.vehicles;
    expect(distance2d(car.state, line[2])).toBeLessThan(8);
    expect(car.seats.every((s) => s === null)).toBe(true);
    for (const e of enemies) expect(distance2d(e.body, line[2])).toBeLessThan(14);
  }, 20_000);

  it("get out to fight, then drive on", () => {
    const { w, run, enemies } = convoy("jeep", "return");
    const [car] = w.fleet.vehicles;
    const player = w.soldiers[w.players.get(1)!.soldier!];
    run(4);
    Object.assign(player.body, { x: car.state.x + 20, z: car.state.z, y: 4 });
    let out = 0;
    run(8, () => {
      // The others keep the round going, and not even a hit to the head ends this.
      Object.assign(player, { hp: 1000, life: Life.Active });
      out = Math.max(out, enemies.filter((e) => !car.seats.includes(e.id)).length);
    });
    expect(out).toBe(3);
    // Nobody is left to keep the fight going.
    for (const s of w.soldiers) if (s.team === 0 && s !== player) s.life = Life.Dead;
    Object.assign(player.body, { x: 0, z: 75 });
    run(90);
    expect(car.seats.filter((s) => s !== null)).toHaveLength(3);
    const at = { ...car.state };
    run(4);
    expect(distance2d(at, car.state)).toBeGreaterThan(3);
  }, 30_000);

  it("fight from inside an armoured carrier, while the one in the back gets out", () => {
    const { w, run } = convoy("bmp", "return");
    const [car] = w.fleet.vehicles;
    const [driver, gunner] = car.seats;
    const player = w.soldiers[w.players.get(1)!.soldier!];
    run(2);
    const shots = new Set<number>();
    Object.assign(player.body, { x: car.state.x + 25, z: car.state.z, y: 4 });
    run(12, (events) => {
      player.hp = 1000;
      for (const e of events) if (e.k === "shot" && e.mounted) shots.add(e.id);
    });
    expect(car.seats.slice(0, 2)).toEqual([driver, gunner]);
    expect(car.seats[2]).toBeNull();
    expect([...shots]).toEqual([gunner]);
  }, 30_000);

  it("pass the wheel on, and leave the vehicle to players once they are dead", () => {
    // One more enemy far away keeps the round going.
    const { w, run, enemies } = convoy("jeep", "return", { guards: [{ x: 0, z: -75, yaw: 0 }] });
    const [car] = w.fleet.vehicles;
    const kill = (id: number) => {
      w.fleet.eject(w.soldiers[id]);
      w.soldiers[id].life = Life.Dead;
    };
    kill(car.seats[0]!);
    run(3);
    expect(car.seats[0]).not.toBeNull();
    const board = () => {
      // The moving jeep may have knocked the last one down. The same key would revive them.
      for (const s of w.soldiers) if (s.life === Life.Downed) s.life = Life.Dead;
      w.step();
      if (w.soldiers[w.players.get(1)!.soldier!].life !== Life.Active) {
        w.switchSoldier(1, w.soldiers.find((s) => s.team === 0 && s.life === Life.Active)!.id);
      }
      const player = w.soldiers[w.players.get(1)!.soldier!];
      Object.assign(player.body, { x: car.state.x + 1.6, y: car.state.y, z: car.state.z, buttons: 0, knock: 0 });
      const input: Input = { seq: 0, mx: 0, mz: 0, yaw: 0, pitch: 0, stance: 0, buttons: Button.Ride };
      w.queueInput(1, { ...input, seq: 1 + w.players.get(1)!.ack }, w.tick);
      w.step();
      return player.id;
    };
    expect(car.seats).not.toContain(board());
    for (const e of enemies) if (e.crew !== undefined && e.life !== Life.Dead) kill(e.id);
    car.state.v = { x: 0, y: 0, z: 0 };
    expect(board()).toBe(car.seats[0]);
  }, 20_000);

  it("don't let AI drive anything else", () => {
    const w = new World("coop", seededRandom(1), buildMap(field({
      guards: [{ x: 0, z: 0, yaw: 0 }], vehicles: [{ kind: "jeep", x: 2, z: 0, yaw: 0, team: 1 }],
    })));
    w.addPlayer(1, "A");
    const e = w.soldiers.find((s) => s.team === 1)!;
    w.fleet.toggle(e);
    expect(w.fleet.vehicles[0].seats.indexOf(e.id)).toBe(1);
    const input: Input = { seq: 0, mx: 0, mz: 1, yaw: 0, pitch: 0, stance: 0, buttons: Button.Handbrake };
    for (let i = 0; i < 10; i++) {
      w.setAiInputs(1, [{ id: e.id, input, sees: null }]);
      w.step();
    }
    expect(w.fleet.vehicles[0].seats[0]).toBeNull();
  });
});

describe("built-in maps", () => {
  it.each(BUILT_IN_IDS)("%s has patrols that get round their routes", (id) => {
    const file = BUILT_IN[id]();
    const crewed = file.vehicles.flatMap((v, i) => (v.crew ? [{ route: file.routes[v.route!], i }] : []));
    expect(crewed.length).toBeGreaterThan(0);
    expect([...file.zones, ...file.guards].some((o) => o.route !== undefined)).toBe(true);
    const { w, run } = play(buildMap(file), true);
    const logs = crewed.map(({ route, i }) => log(route.points, () => w.fleet.vehicles[i].state, 8));
    run(150, () => logs.forEach((l) => l.note()));
    crewed.forEach(({ route }, i) => {
      expect(new Set(logs[i].seen).size, `${id} vehicle ${crewed[i].i}: ${logs[i].seen}`).toBe(route.points.length);
    });
  }, 60_000);
});
