import { describe, expect, it } from "vitest";
import { STANDARD } from "../shared/loadout";
import { AiDirector } from "../shared/ai";
import { stepGrenade, throwGrenade } from "../shared/grenade";
import type { GameMap } from "../shared/map";
import { createDesertMap } from "../shared/maps";
import { seededRandom } from "../shared/math";
import type { GameEvent } from "../shared/protocol";
import { Button, createBody, type Input, Life, muzzlePosition, Stance } from "../shared/soldier";
import { createVehicle } from "../shared/vehicle";
import { World } from "../shared/world";

const flat: GameMap = { ...createDesertMap(), heights: new Float32Array(91 * 91), boxes: [] };
const press = (seq: number, buttons: number): Input => ({
  seq, mx: 0, mz: 0, yaw: 0, pitch: 0.4, buttons, stance: Stance.Stand,
});

function fly(map: GameMap, windup: number, vehicles: Parameters<typeof stepGrenade>[2] = []) {
  const g = throwGrenade(map, { ...createBody(STANDARD.assault, 0, 0, 0, 0), pitch: 0.4 }, windup);
  while (g.fuse > 0) stepGrenade(map, g, vehicles);
  return g.p;
}

/** Player 1 against one enemy, everyone else out of the way. */
function setup(distance: number, map = flat) {
  const w = new World("versus", seededRandom(2), map);
  w.addPlayer(1, "A");
  const [me, foe] = [w.soldiers[0], w.soldiers[4]];
  for (const s of w.soldiers) if (s !== me && s !== foe) s.life = Life.Dead;
  Object.assign(me.body, { x: 0, y: 0, z: 20 });
  Object.assign(foe.body, { x: 0, y: 0, z: 20 - distance });
  return { w, me, foe };
}

describe("grenades", () => {
  it("fly further the longer the throw is held", () => {
    expect(-fly(flat, 0.05).z).toBeLessThan(16);
    expect(-fly(flat, 0.6).z).toBeGreaterThan(22);
  });

  it("bounce off walls instead of passing through", () => {
    const wall = { x: 0, y: 5, z: -8, hx: 20, hy: 5, hz: 0.2, kind: "wall" as const };
    const at = fly({ ...flat, boxes: [wall] }, 0.6);
    expect(at.z).toBeGreaterThan(-7.8);
    expect(at.y).toBeGreaterThan(0);
  });

  it("bounce off vehicles", () => {
    const truck = { kind: "truck" as const, state: createVehicle(flat, "truck", 0, -8, Math.PI / 2) };
    const g = throwGrenade(flat, { ...createBody(STANDARD.assault, 0, 0, 0, 0), pitch: -0.2 }, 0.6);
    while (g.fuse > 0) stepGrenade(flat, g, [truck]);
    expect(g.p.z).toBeGreaterThan(-7.5);
  });

  it("cannot be thrown from a vehicle, even when wound up while getting in", () => {
    const { w, me } = setup(60);
    const jeep = w.fleet.vehicles[0];
    Object.assign(me.body, { x: jeep.state.x + 2, y: jeep.state.y, z: jeep.state.z });
    for (let i = 1; i < 60; i++) {
      const ride = i === 8 || i === 40 ? Button.Ride : 0;
      w.queueInput(1, press(i, (i < 30 ? Button.Throw : 0) | ride), w.tick);
      w.step();
      if (i === 20) expect(w.fleet.rideOf(me.id)).not.toBeNull();
    }
    expect(w.fleet.rideOf(me.id)).toBeNull();
    expect(w.takeEvents().some((e) => e.k === "throw")).toBe(false);
    expect(me.body.grenades).toBe(3);
  });

  it("throw on release, use up the supply, and keep the weapon quiet meanwhile", () => {
    const { w, me } = setup(60);
    const events: GameEvent[] = [];
    let seq = 0;
    const hold = (n: number, buttons: number) => {
      for (let i = 0; i < n; i++) {
        w.queueInput(1, press(++seq, buttons), w.tick);
        w.step();
        events.push(...w.takeEvents());
      }
    };
    hold(12, Button.Throw | Button.Fire);
    expect(events).toHaveLength(0);
    hold(1, 0);
    expect(events.filter((e) => e.k === "throw")).toHaveLength(1);
    expect(me.body.grenades).toBe(2);
    expect(w.grenadeRows()).toHaveLength(1);
    hold(90, 0);
    expect(events.filter((e) => e.k === "blast")).toHaveLength(1);
    expect(w.grenadeRows()).toHaveLength(0);
    for (let i = 0; i < 4; i++) {
      hold(3, Button.Throw);
      hold(2, 0);
    }
    expect(me.body.grenades).toBe(0);
    expect(events.filter((e) => e.k === "throw")).toHaveLength(3);
  });

  it("are not thrown by someone knocked down mid-throw", () => {
    const { w, me } = setup(60);
    for (let i = 1; i < 30; i++) {
      w.queueInput(1, press(i, i < 15 ? Button.Throw : 0), w.tick);
      if (i === 10) me.body.knock = 2;
      w.step();
    }
    expect(w.takeEvents().some((e) => e.k === "throw")).toBe(false);
    expect(me.body.grenades).toBe(3);
  });

  it("get thrown by AI, which also runs from the ones that land near it", () => {
    const { w, me, foe } = setup(18);
    Object.assign(foe.body, { yaw: Math.PI });
    const ai = new AiDirector(w.map, seededRandom(6));
    let throws = 0;
    for (let i = 0; i < 1500 && throws === 0; i++) {
      me.hp = foe.hp = 100;
      if (i % 3 === 0) w.setAiInputs(1, ai.think(0.1, w.roster(), w.rows(), w.orderRows(1), w.fleet.rows(), w.grenadeRows()));
      w.step();
      throws += w.takeEvents().filter((e) => e.k === "throw" && e.id === foe.id).length;
    }
    expect(throws).toBe(1);

    const [run] = ai
      .think(0.1, w.roster(), w.rows(), [], [], [[1, foe.body.x, foe.body.y, foe.body.z - 2]])
      .filter((i) => i.id === foe.id);
    expect(run.input.buttons & Button.Sprint).toBeTruthy();
    expect(-Math.cos(run.input.yaw)).toBeGreaterThan(0.5);
  });
});

describe("carried grenades", () => {
  /** One shot from 12 m at a place on the enemy: metres to their side, and height. `turn` is 0 when they face away. */
  function hit(turn: number, x: number, y: number, change: (foe: World["soldiers"][number], w: World) => void = () => undefined) {
    const { w, me, foe } = setup(12);
    foe.body.yaw = turn;
    change(foe, w);
    for (let i = 0; i < 3; i++) w.step();
    w.takeEvents();
    // An AI soldier shoots along the barrel, straight from the muzzle.
    me.controller = 0;
    const from = muzzlePosition(me.body);
    Object.assign(me.body, { yaw: Math.atan2(-(x - from.x), 12), pitch: Math.atan2(y - from.y, 12), spread: 0 });
    // The muzzle moves a little with the turn.
    const moved = muzzlePosition(me.body);
    Object.assign(me.body, { x: me.body.x + from.x - moved.x, z: me.body.z + from.z - moved.z });
    w["shoot"](me, w.tick);
    return { foe, me, w, events: w.takeEvents() };
  }
  const blasts = (events: GameEvent[]) => events.filter((e) => e.k === "blast").length;

  it("go off when someone shoots them from behind", () => {
    const { foe, me, events } = hit(0, 0.1, 0.95);
    expect(blasts(events)).toBe(1);
    expect(foe.life).toBe(Life.Downed);
    expect(foe.body.grenades).toBe(0);
    expect(events.find((e) => e.k === "down")).toMatchObject({ id: foe.id, by: me.id });
    expect(me.hp).toBe(100);
  });

  it("hang lower when their carrier crouches, and on top when they lie down", () => {
    expect(blasts(hit(0, 0.1, 0.5, (f) => (f.body.stance = Stance.Crouch)).events)).toBe(1);
    expect(blasts(hit(0, 0.1, 0.36, (f) => (f.body.stance = Stance.Prone)).events)).toBe(1);
  });

  it("are covered by the body from the front, and missed by shots elsewhere", () => {
    for (const [turn, x, y] of [[Math.PI, 0.1, 0.95], [0, 0.1, 1.3], [0, 0.1, 0.6]]) {
      const { foe, events } = hit(turn, x, y);
      expect(blasts(events)).toBe(0);
      expect(events.some((e) => e.k === "hit" && e.id === foe.id)).toBe(true);
    }
  });

  it("are only where some are left, the right pocket last", () => {
    expect(blasts(hit(0, 0.1, 0.95, (f) => (f.body.grenades = 0)).events)).toBe(0);
    expect(blasts(hit(0, -0.1, 0.95, (f) => (f.body.grenades = 1)).events)).toBe(0);
    expect(blasts(hit(0, 0.1, 0.95, (f) => (f.body.grenades = 1)).events)).toBe(1);
  });

  it("hurt others close by, and are seen by everyone", () => {
    const { w } = hit(0, 0.1, 0.95, (f, w) => {
      const mate = w.soldiers[5];
      Object.assign(mate, { life: Life.Active });
      Object.assign(mate.body, { x: 2, y: 0, z: f.body.z });
    });
    expect(w.soldiers[5].hp).toBeLessThan(60);
    expect(w.rows()[4][27]).toBe(0);
    expect(w.rows()[5][27]).toBe(3);
  });
});
