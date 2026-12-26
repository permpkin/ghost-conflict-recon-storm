import { describe, expect, it } from "vitest";
import { DrivePredictor } from "../client/driving";
import { AiDirector } from "../shared/ai";
import { VehicleStatus } from "../shared/fleet";
import { type BoxKind, type GameMap, terrainHeight } from "../shared/map";
import { createDesertMap } from "../shared/maps";
import { aimAngles, seededRandom } from "../shared/math";
import type { GameEvent } from "../shared/protocol";
import { headingOf } from "../shared/quat";
import { Button, type Input, Life, sightOrigin } from "../shared/soldier";
import {
  cloneVehicle, createVehicle, type Drive, isOverturned, outline, stepVehicle, toWorld, VEHICLE_KINDS, VEHICLES, type VehicleState,
  wheelCount,
} from "../shared/vehicle";
import { Scenery } from "../shared/scenery";
import { World } from "../shared/world";

const map = createDesertMap();
const flat: GameMap = { ...map, heights: new Float32Array(map.heights.length), boxes: [] };
const still = (seq: number, more: Partial<Input> = {}): Input => ({
  seq, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0, stance: 0, ...more,
});
const go = (throttle: number, steer = 0, handbrake = false): Drive => ({ throttle, steer, handbrake });

describe.each(VEHICLE_KINDS)("%s physics", (kind) => {
  const spec = VEHICLES[kind];
  const speed = (s: { v: { x: number; z: number } }) => Math.hypot(s.v.x, s.v.z);

  it("settles on its suspension and stays put", () => {
    const s = createVehicle(flat, kind, 0, 0, 0.4);
    s.y += 0.6;
    for (let i = 0; i < 120; i++) stepVehicle(flat, s, kind, go(0));
    expect(s.y).toBeCloseTo(spec.ride, 1);
    expect(Math.hypot(s.x, s.z)).toBeLessThan(0.1);
    expect(Math.hypot(s.v.x, s.v.y, s.v.z)).toBeLessThan(0.05);
  });

  it("accelerates to its top speed, brakes and reverses", () => {
    const s = createVehicle(flat, kind, 0, 80, 0);
    for (let i = 0; i < 210; i++) stepVehicle(flat, s, kind, go(1));
    expect(s.z).toBeLessThan(40);
    expect(speed(s)).toBeGreaterThan(spec.topSpeed * 0.75);
    expect(speed(s)).toBeLessThan(spec.topSpeed + 0.5);
    let ticks = 0;
    while (s.v.z < -0.5 && ticks < 200) {
      stepVehicle(flat, s, kind, go(-1));
      ticks++;
    }
    expect(ticks).toBeLessThan(75);
    for (let i = 0; i < 60; i++) stepVehicle(flat, s, kind, go(-1));
    expect(s.v.z).toBeGreaterThan(2);
  });

  it("turns right when steering right, without rolling over at full speed", () => {
    const s = createVehicle(flat, kind, -40, 80, 0);
    for (let i = 0; i < 150; i++) stepVehicle(flat, s, kind, go(1));
    const x = s.x;
    for (let i = 0; i < 45; i++) stepVehicle(flat, s, kind, go(1, 1));
    expect(s.x).toBeGreaterThan(x + 1);
    expect(headingOf(s.q)).toBeLessThan(-0.3);
    expect(isOverturned(s)).toBe(false);
  });

  it("stops at a wall instead of passing through", () => {
    const wall = { ...flat, boxes: [{ x: 0, y: 1.1, z: -20, hx: 10, hy: 1.1, hz: 0.15, kind: "wall" as const }] };
    const s = createVehicle(wall, kind, 0, 10, 0);
    let knock = 0;
    for (let i = 0; i < 240; i++) knock = Math.max(knock, stepVehicle(wall, s, kind, go(1)));
    expect(knock).toBeGreaterThan(6);
    expect(toWorld(s, { x: 0, y: 0, z: spec.hull.at.z - spec.hull.half.z }).z).toBeGreaterThan(-20.1);
  });

  it("stays finite and on the map while thrashing over rough terrain", () => {
    const random = seededRandom(3);
    for (let run = 0; run < 6; run++) {
      const s = createVehicle(map, kind, (random() - 0.5) * 120, (random() - 0.5) * 120, random() * 6);
      let drive = go(1);
      for (let i = 0; i < 600; i++) {
        if (i % 40 === 0) drive = go(random() < 0.8 ? 1 : -1, random() * 2 - 1, random() < 0.15);
        stepVehicle(map, s, kind, drive);
      }
      expect(Number.isFinite(s.x + s.y + s.z + s.q.w + s.w.x)).toBe(true);
      expect(Math.abs(s.x)).toBeLessThan(86);
      expect(s.y - terrainHeight(map, s.x, s.z)).toBeGreaterThan(0);
      expect(s.y - terrainHeight(map, s.x, s.z)).toBeLessThan(4);
    }
  });
});

function setup(players = 1, mode: "coop" | "versus" = "coop", map = createDesertMap()) {
  const w = new World(mode, seededRandom(5), map);
  for (let i = 1; i <= players; i++) w.addPlayer(i, `P${i}`);
  const seq = new Map<number, number>();
  const send = (id: number, more: Partial<Input> = {}) => {
    seq.set(id, (seq.get(id) ?? 0) + 1);
    w.queueInput(id, still(seq.get(id)!, more), w.tick);
  };
  const mine = (id: number) => w.soldiers[w.players.get(id)!.soldier!];
  const stand = (id: number, v: number) => {
    const { state, kind } = w.fleet.vehicles[v];
    const b = mine(id).body;
    const side = toWorld(state, { x: -VEHICLES[kind].hull.half.x - 0.8, y: 0, z: 0 });
    b.x = side.x;
    b.z = side.z;
    b.y = terrainHeight(map, b.x, b.z);
  };
  const press = (id: number, buttons: number) => {
    send(id, { buttons });
    w.step();
    send(id);
    w.step();
  };
  return { w, send, mine, stand, press };
}

describe("riding", () => {
  it("seats several players, lets one drive, and carries the others", () => {
    const { w, send, mine, stand, press } = setup(3);
    for (const id of [1, 2, 3]) {
      stand(id, 0);
      press(id, Button.Ride);
    }
    const jeep = w.fleet.vehicles[0];
    expect(jeep.seats.slice(0, 3)).toEqual([mine(1).id, mine(2).id, mine(3).id]);
    const z = jeep.state.z;
    for (let i = 0; i < 60; i++) {
      send(1, { mz: 1 });
      send(2, { mz: -1, mx: 1 });
      w.step();
    }
    expect(jeep.state.z).toBeLessThan(z - 8);
    for (const id of [1, 2, 3]) expect(Math.hypot(mine(id).body.x - jeep.state.x, mine(id).body.z - jeep.state.z)).toBeLessThan(2);
    press(3, Button.Ride);
    expect(w.fleet.rideOf(mine(3).id)).toBeNull();
    expect(outline(jeep.state, "jeep", mine(3).body.x, mine(3).body.z).gap).toBeGreaterThan(0.2);
  });

  it("keeps driver and server in step, so prediction doesn't drift", () => {
    const open = { ...map, boxes: [] };
    const { w, send, stand, press } = setup(1, "coop", open);
    stand(1, 0);
    press(1, Button.Ride);
    const local = cloneVehicle(w.carState(1)!);
    for (let i = 0; i < 90; i++) {
      const input = { mz: 1, mx: Math.sin(i / 12) };
      send(1, input);
      w.step();
      stepVehicle(open, local, "jeep", go(input.mz, input.mx));
    }
    expect(w.carState(1)!.x).toBeCloseTo(local.x, 6);
    expect(w.carState(1)!.z).toBeCloseTo(local.z, 6);
  });

  it("doesn't go faster when a client floods inputs", () => {
    const { w, send, stand, press } = setup();
    stand(1, 0);
    press(1, Button.Ride);
    const { state } = w.fleet.vehicles[0];
    const z = state.z;
    for (let i = 0; i < 60; i++) {
      for (let k = 0; k < 3; k++) send(1, { mz: 1 });
      w.step();
    }
    const flooded = z - state.z;
    const fair = createVehicle(map, "jeep", 9.5, 65, 0);
    for (let i = 0; i < 70; i++) stepVehicle(map, fair, "jeep", go(1));
    expect(flooded).toBeLessThan(65 - fair.z + 0.5);
  });

  it("hands over the wheel, and keeps enemies out", () => {
    const { w, mine, stand, press } = setup(2, "versus");
    stand(1, 0);
    press(1, Button.Ride);
    stand(2, 0);
    press(2, Button.Ride);
    expect(w.fleet.rideOf(mine(2).id)).toBeNull();
    // Switching soldier leaves the first one at the wheel. The player then boards and takes it.
    const first = mine(1).id;
    w.switchSoldier(1, 1);
    stand(1, 0);
    press(1, Button.Ride);
    expect(w.fleet.vehicles[0].seats[0]).toBe(1);
    expect(w.fleet.vehicles[0].seats).toContain(first);
  });

  it("lets passengers shoot from a moving vehicle but not the driver", () => {
    const { w, send, mine, stand, press } = setup(2);
    stand(1, 0);
    press(1, Button.Ride);
    stand(2, 0);
    press(2, Button.Ride);
    const events: GameEvent[] = [];
    for (let i = 0; i < 30; i++) {
      send(1, { mz: 1, buttons: Button.Fire });
      send(2, { buttons: Button.Fire });
      w.step();
      events.push(...w.takeEvents());
    }
    const shooters = new Set(events.filter((e) => e.k === "shot").map((e) => e.id));
    expect([...shooters]).toEqual([mine(2).id]);
  });
});

describe.each(VEHICLE_KINDS.filter((k) => VEHICLES[k].type !== "tracks"))("%s with flat tyres", (kind) => {
  const run = (flats: number, ticks: number, drive = go(1)) => {
    const s = createVehicle(flat, kind, 0, 80, 0);
    s.flats = flats;
    for (let i = 0; i < ticks; i++) stepVehicle(flat, s, kind, drive);
    return s;
  };
  const all = (1 << wheelCount(VEHICLES[kind])) - 1;
  const speed = (s: VehicleState) => Math.hypot(s.v.x, s.v.z);

  it("sags on the corner that is flat", () => {
    const s = run(1, 120, go(0));
    const { x, z } = VEHICLES[kind].axles[0];
    const corner = (side: number) => toWorld(s, { x: x * side, y: 0, z }).y;
    expect(corner(-1)).toBeLessThan(corner(1) - 0.04);
  });

  it("pulls toward the flat side", () => {
    expect(run(1, 120).x).toBeLessThan(-1);
    expect(run(2, 120).x).toBeGreaterThan(1);
    expect(Math.abs(run(0, 120).x)).toBeLessThan(0.1);
  });

  it("gets slower with every flat but still drives on none", () => {
    const [fine, one, none] = [run(0, 180), run(1, 180), run(all, 180)].map(speed);
    expect(one).toBeLessThan(fine);
    expect(none).toBeLessThan(one);
    expect(none).toBeGreaterThan(2);
  });
});

describe("tyres and windows", () => {
  /** Player 1 takes one shot at a point on a vehicle, from a point relative to it. */
  function gunner(players = 1, mode: "coop" | "versus" = "coop") {
    const game = setup(players, mode, { ...map, heights: flat.heights, boxes: [] });
    const { w, send, mine } = game;
    const fire = (v: number, from: { x: number; z: number }, target: { x: number; y: number; z: number }) => {
      const { state } = w.fleet.vehicles[v];
      const { body } = mine(1);
      const at = toWorld(state, target);
      Object.assign(body, { x: state.x + from.x, y: 0, z: state.z + from.z, ammo: 30, cooldown: 0 });
      let a = aimAngles(body, at);
      for (let k = 0; k < 6; k++) a = aimAngles(sightOrigin(w.map, { ...body, ...a }), at);
      const events: GameEvent[] = [];
      for (let i = 0; i < 40; i++) {
        send(1, { ...a, buttons: Button.Aim });
        w.step();
      }
      w.takeEvents();
      while (!events.some((e) => e.k === "shot")) {
        send(1, { ...a, buttons: Button.Aim | Button.Fire });
        w.step();
        events.push(...w.takeEvents());
        if (events.length > 200 || w.tick > 3000) throw new Error("never fired");
      }
      send(1);
      w.step();
      return events;
    };
    return { ...game, fire };
  }
  const wheelAt = (kind: "jeep" | "truck", axle: number, side: number) => {
    const spec = VEHICLES[kind];
    return { x: spec.axles[axle].x * side, y: spec.wheelRadius - spec.ride, z: spec.axles[axle].z };
  };

  it("pops only the tyre that is hit, and tells latecomers", () => {
    const { w, fire } = gunner();
    const jeep = w.fleet.vehicles[0];
    const hits = Array.from({ length: 3 }, () => fire(0, { x: 6, z: -1 }, wheelAt("jeep", 0, 1)));
    expect(hits.flat().some((e) => e.k === "shot" && e.hit === "tyre")).toBe(true);
    expect(jeep.state.flats).toBe(2);
    expect(jeep.hp).toBe(VEHICLES.jeep.hp);
    expect(w.fleet.rows()[0][13]).toBe(2);
  });

  it("lets a bullet through the glass to hit the driver", () => {
    const { w, fire, stand, press, mine } = gunner(2, "versus");
    stand(2, 0);
    press(2, Button.Ride);
    const jeep = w.fleet.vehicles[0];
    const driver = mine(2);
    expect(jeep.seats[0]).toBe(driver.id);
    const before = driver.hp;
    const { at } = VEHICLES.jeep.windows[0];
    fire(0, { x: at.x, z: -5 }, at);
    expect(jeep.broken).toBe(1);
    expect(driver.hp).toBeLessThan(before);
    expect(w.fleet.rows()[0][14]).toBe(1);
  });

  it("breaks the pane under the reticle, though the gun sits beside the eye", () => {
    const { w, fire } = gunner();
    const { at } = VEHICLES.jeep.windows[1];
    fire(0, { x: 4.2, z: -4.6 }, at);
    expect(w.fleet.vehicles[0].broken).toBe(2);
  });

  it("loses its glass and tyres to an explosion beside it", () => {
    const { w, mine } = gunner();
    const jeep = w.fleet.vehicles[0];
    w.explode({ x: jeep.state.x + 1.4, y: 0.3, z: jeep.state.z }, mine(1));
    expect(jeep.broken).toBe(3);
    expect(jeep.state.flats).toBe(15);
  });

  it("predicts a flat on the driver's client exactly", () => {
    const open = { ...map, boxes: [] };
    const { w, send, stand, press } = setup(1, "coop", open);
    stand(1, 0);
    press(1, Button.Ride);
    w.fleet.vehicles[0].state.flats = 5;
    const local = cloneVehicle(w.carState(1)!);
    expect(local.flats).toBe(5);
    for (let i = 0; i < 60; i++) {
      send(1, { mz: 1 });
      w.step();
      stepVehicle(open, local, "jeep", go(1));
    }
    expect(w.carState(1)!.x).toBeCloseTo(local.x, 6);
  });
});

describe("vehicle damage", () => {
  it("runs over enemies", () => {
    const { w, send, stand, press } = setup();
    stand(1, 0);
    press(1, Button.Ride);
    const { state } = w.fleet.vehicles[0];
    const foe = w.soldiers.find((s) => s.team === 1)!;
    foe.body.x = state.x;
    foe.body.z = state.z - 14;
    foe.body.y = terrainHeight(map, foe.body.x, foe.body.z);
    for (let i = 0; i < 90 && foe.life === Life.Active; i++) {
      send(1, { mz: 1 });
      w.step();
    }
    expect(foe.life).toBe(Life.Dead);
  });

  it("stops bullets, burns, explodes and throws riders out", () => {
    const { w, send, mine, stand, press } = setup(2, "versus");
    stand(2, 2);
    press(2, Button.Ride);
    const jeep = w.fleet.vehicles[2];
    const shooter = mine(1);
    shooter.body.x = jeep.state.x + 14;
    shooter.body.z = jeep.state.z + 2;
    shooter.body.y = terrainHeight(map, shooter.body.x, shooter.body.z);
    shooter.body.ammo = 999;
    const events: GameEvent[] = [];
    for (let i = 0; i < 400 && jeep.status !== VehicleStatus.Wreck; i++) {
      const at = toWorld(jeep.state, { x: 0, y: 0.05, z: -1.15 });
      let a = aimAngles(shooter.body, at);
      for (let k = 0; k < 4; k++) a = aimAngles(sightOrigin(map, { ...shooter.body, ...a }), at);
      send(1, { ...a, buttons: Button.Fire | Button.Aim });
      w.step();
      events.push(...w.takeEvents());
    }
    expect(jeep.status).toBe(VehicleStatus.Wreck);
    expect(events.some((e) => e.k === "blast")).toBe(true);
    expect(events.some((e) => e.k === "shot" && e.hit === "metal")).toBe(true);
    expect(jeep.seats.every((s) => s === null)).toBe(true);
    expect(w.soldiers[4].life).toBe(Life.Downed);
  });

  it("can be set back on its wheels", () => {
    const { w, stand, press } = setup();
    const jeep = w.fleet.vehicles[0];
    jeep.state.q = { x: 0, y: 0, z: 1, w: 0 };
    jeep.state.y += 0.6;
    for (let i = 0; i < 90; i++) w.step();
    expect(isOverturned(jeep.state)).toBe(true);
    stand(1, 0);
    press(1, Button.Ride);
    for (let i = 0; i < 60; i++) w.step();
    expect(isOverturned(jeep.state)).toBe(false);
  });
});

describe("smashing scenery", () => {
  /** Drive player 1 in vehicle `v` straight at a solid, from `run` metres away. */
  function charge(v: number, kind: BoxKind, run: number, ticks: number) {
    const { w, send, stand, press } = setup();
    stand(1, v);
    press(1, Button.Ride);
    const { state, kind: model } = w.fleet.vehicles[v];
    w.map.heights.fill(0);
    const piece = w.scenery.pieces.find((p) => p.whole.kind === kind)!;
    // Alone on level ground, so only this object matters.
    const { whole } = piece;
    w.map.boxes = [Object.assign(whole, { y: whole.hy })];
    piece.boxes = w.map.boxes;
    Object.assign(state, createVehicle(w.map, model, whole.x, whole.z + whole.hz + run, 0));
    const z = state.z;
    let slowest = Infinity;
    for (let i = 0; i < ticks; i++) {
      send(1, { mz: 1 });
      w.step();
      if (z - state.z > run * 0.5) slowest = Math.min(slowest, -state.v.z);
    }
    return { events: w.takeEvents(), past: state.z < whole.z - whole.hz - 1, slowest };
  }

  it("fells a tree with a truck at speed but not from a crawl", () => {
    const fast = charge(1, "trunk", 24, 130);
    expect(fast.events.some((e) => e.k === "break")).toBe(true);
    expect(fast.past).toBe(true);
    expect(fast.slowest).toBeGreaterThan(2);
    const slow = charge(1, "trunk", 3.2, 30);
    expect(slow.events.some((e) => e.k === "break")).toBe(false);
    expect(slow.past).toBe(false);
  });

  it("drives through a crate without stopping, but never through rock", () => {
    const crate = charge(0, "crate", 14, 110);
    expect(crate.events.some((e) => e.k === "break")).toBe(true);
    expect(crate.past).toBe(true);
    const rock = charge(0, "rock", 14, 110);
    expect(rock.events.some((e) => e.k === "break")).toBe(false);
    expect(rock.past).toBe(false);
  });

  it("predicts the same crash on the driver's client", () => {
    const { w, send, stand, press } = setup();
    stand(1, 0);
    press(1, Button.Ride);
    const { state } = w.fleet.vehicles[0];
    const scenery = new Scenery(createDesertMap());
    const wall = w.scenery.pieces.find((p) => p.whole.kind === "brick")!.whole;
    const alongX = wall.hx > wall.hz;
    const start = createVehicle(w.map, "jeep", wall.x + (alongX ? 0 : 12), wall.z + (alongX ? 12 : 0), alongX ? 0 : Math.PI / 2);
    Object.assign(state, start);
    const driver = new DrivePredictor(scenery);
    driver.reconcile(0, "jeep", w.carState(1), w.players.get(1)!.ack);
    let seq = w.players.get(1)!.ack;
    let worst = 0;
    let broke = 0;
    const late: { car: VehicleState; ack: number; events: GameEvent[] }[] = [];
    for (let i = 0; i < 75; i++) {
      send(1, { mz: 1 });
      driver.apply(still(++seq, { mz: 1 }));
      w.step();
      late.push({ car: w.carState(1)!, ack: w.players.get(1)!.ack, events: w.takeEvents() });
      // The server's word arrives six ticks late.
      if (late.length <= 6) continue;
      const { car, ack, events } = late.shift()!;
      for (const e of events) if (e.k === "break") { broke++; scenery.apply(e); }
      const before = driver.view(1, 0)!;
      driver.reconcile(0, "jeep", car, ack);
      const after = driver.current!;
      worst = Math.max(worst, Math.hypot(before.x - after.x, before.z - after.z));
    }
    expect(broke).toBeGreaterThan(0);
    expect(worst).toBeLessThan(1);
  });
});

describe("AI squad", () => {
  it("rides with the player and gets out with them", () => {
    const { w, send, stand, press } = setup();
    const ai = new AiDirector(map, seededRandom(9));
    const run = (ticks: number, more: Partial<Input> = {}) => {
      for (let i = 0; i < ticks; i++) {
        if (i % 3 === 0) w.setAiInputs(w.hosts[0], ai.think(0.1, w.roster(), w.rows(), w.orderRows(w.hosts[0]), w.fleet.rows()));
        send(1, more);
        w.step();
      }
    };
    stand(1, 0);
    press(1, Button.Ride);
    run(240);
    const jeep = w.fleet.vehicles[0];
    expect([...jeep.seats].sort()).toEqual([0, 1, 2, 3]);
    run(30, { mz: 1 });
    run(60, { buttons: Button.Handbrake });
    expect(jeep.seats).not.toContain(null);
    press(1, Button.Ride);
    run(90);
    expect(jeep.seats.every((s) => s === null)).toBe(true);
  });
});

describe("armoured vehicles", () => {
  /** Player 1 at the wheel and player 2 at the gun of a tank, on open ground. */
  function crew(mode: "coop" | "versus" = "coop") {
    const open = { ...map, heights: flat.heights, boxes: [], plants: [], vehicles: [{ kind: "t72" as const, x: 0, z: 60, yaw: 0, team: 0 as const }] };
    const game = setup(2, mode, open);
    game.stand(1, 0);
    game.press(1, Button.Ride);
    return { ...game, tank: game.w.fleet.vehicles[0] };
  }
  const board = ({ w, mine, tank }: ReturnType<typeof crew>, id: number) => {
    tank.seats[1] = mine(id).id;
    w.step();
  };

  it("turns on the spot", () => {
    const s = createVehicle(flat, "t72", 0, 0, 0);
    for (let i = 0; i < 60; i++) stepVehicle(flat, s, "t72", go(0, 1));
    expect(headingOf(s.q)).toBeLessThan(-1);
    expect(Math.hypot(s.x, s.z)).toBeLessThan(0.3);
  });

  it("fires shells that need loading, whoever is at the gun", () => {
    const game = crew();
    const { w, send, mine, tank } = game;
    board(game, 2);
    const events: GameEvent[] = [];
    const fire = (ticks: number) => {
      for (let i = 0; i < ticks; i++) {
        send(2, { yaw: 1, pitch: -0.05, buttons: Button.Fire });
        w.step();
        events.push(...w.takeEvents());
      }
    };
    fire(30);
    expect(events.filter((e) => e.k === "shot" && e.id === mine(2).id)).toHaveLength(1);
    expect(events.filter((e) => e.k === "blast")).toHaveLength(1);
    // Someone else sits down at the same gun.
    tank.seats[1] = null;
    w.step();
    tank.seats[1] = mine(2).id;
    mine(2).body.cooldown = 0;
    fire(30);
    expect(events.filter((e) => e.k === "blast")).toHaveLength(1);
    fire(VEHICLES.t72.turret!.interval * 30);
    expect(events.filter((e) => e.k === "blast")).toHaveLength(2);
  });

  it("lets one person switch between the wheel and the gun", () => {
    const { w, press, mine, tank } = crew();
    press(1, Button.Reload);
    expect(tank.seats.slice(0, 2)).toEqual([null, mine(1).id]);
    press(1, Button.Handbrake);
    expect(tank.seats.slice(0, 2)).toEqual([mine(1).id, null]);
    // A person at the gun keeps it.
    tank.seats[1] = mine(2).id;
    w.step();
    press(1, Button.Reload);
    expect(tank.seats.slice(0, 2)).toEqual([mine(1).id, mine(2).id]);
  });

  it("keeps its crew safe until it blows up", () => {
    const { w, mine, tank } = crew();
    const { x, y, z } = tank.state;
    w.explode({ x: x + 2.4, y, z }, mine(2), { radius: 6, power: 100, damage: 150 });
    expect(mine(1).hp).toBe(100);
    expect(tank.hp).toBeLessThan(VEHICLES.t72.hp);
    expect(tank.state.flats).toBe(0);
    for (let i = 0; i < 20; i++) w.explode({ x: x + 2.4, y, z }, mine(2), { radius: 6, power: 100, damage: 150 });
    const driver = mine(1);
    for (let i = 0; i < 150; i++) w.step();
    expect(tank.status).toBe(VehicleStatus.Wreck);
    expect(driver.life).not.toBe(Life.Active);
  });

  it("shrugs off bullets but not shells", () => {
    const { w, mine, tank } = crew("versus");
    const by = mine(2);
    w.fleet.shot({ t: 1, vehicle: tank, wheel: null }, 34, by);
    expect(VEHICLES.t72.hp - tank.hp).toBeLessThan(2);
    w.fleet.shot({ t: 1, vehicle: tank, wheel: null }, 1500, by, true);
    expect(VEHICLES.t72.hp - tank.hp).toBeGreaterThan(700);
  });
});
