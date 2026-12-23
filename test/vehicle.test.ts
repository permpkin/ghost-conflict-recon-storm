import { describe, expect, it } from "vitest";
import { AiDirector } from "../shared/ai";
import { VehicleStatus } from "../shared/fleet";
import { createDesertMap, type GameMap, terrainHeight } from "../shared/map";
import { aimAngles, seededRandom } from "../shared/math";
import type { GameEvent } from "../shared/protocol";
import { headingOf } from "../shared/quat";
import { Button, type Input, Life, sightOrigin } from "../shared/soldier";
import {
  cloneVehicle, createVehicle, type Drive, isOverturned, outline, stepVehicle, toWorld, VEHICLE_KINDS, VEHICLES,
} from "../shared/vehicle";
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

function setup(players = 1, mode: "coop" | "versus" = "coop") {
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
    const { w, send, stand, press } = setup();
    stand(1, 0);
    press(1, Button.Ride);
    const local = cloneVehicle(w.carState(1)!);
    for (let i = 0; i < 90; i++) {
      const input = { mz: 1, mx: Math.sin(i / 12) };
      send(1, input);
      w.step();
      stepVehicle(map, local, "jeep", go(input.mz, input.mx));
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

describe("AI squad", () => {
  it("rides with the player and gets out with them", () => {
    const { w, send, stand, press } = setup();
    const ai = new AiDirector(map, seededRandom(9));
    const run = (ticks: number, more: Partial<Input> = {}) => {
      for (let i = 0; i < ticks; i++) {
        if (i % 3 === 0) w.setAiInputs(w.host, ai.think(0.1, w.roster(), w.rows(), w.orderRows(w.host), w.fleet.rows()));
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
