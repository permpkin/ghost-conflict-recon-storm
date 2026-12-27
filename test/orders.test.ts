import { describe, expect, it } from "vitest";
import { AiDirector } from "../shared/ai";
import { roadsOf } from "../shared/driver";
import { NavGrid } from "../shared/nav";
import { keepsWheel } from "../shared/orders";
import { buildMap } from "../shared/map-build";
import { sketch } from "../shared/maps/sketch";
import { distance2d, seededRandom } from "../shared/math";
import { type GameEvent, parseClientMessage, type Station } from "../shared/protocol";
import type { KitKind } from "../shared/kits";
import { usualItem } from "../shared/items";
import { Button, Life, Stance } from "../shared/soldier";
import { World } from "../shared/world";

const wall = (x: number, z: number) => ({ ...usualItem("wall", x, z) });

/** Player 1 leads three AI teammates on flat ground, beside a jeep at (10, 30) that faces north. */
function setup({ kits = [] as KitKind[], items = [] as ReturnType<typeof wall>[], foe = null as { x: number; z: number } | null } = {}) {
  const map = buildMap({
    ...sketch({
      name: "Test", biome: "desert", hour: 12, size: 240, relief: 20, water: null, height: () => 5,
      zones: [{ x: foe?.x ?? -90, z: foe?.z ?? -90, radius: 1, count: 1 }],
      spawns: [{ x: 0, z: 40, yaw: 0 }, { x: 0, z: -80, yaw: 3.1 }],
      vehicles: [{ kind: "jeep", x: 10, z: 30, yaw: 0, team: 0 }],
    }),
    items: [...items, ...kits.map((kit, i) => ({ ...usualItem("supply", -60 + i * 4, 80), kit }))],
  });
  const w = new World("coop", seededRandom(5), map);
  w.addPlayer(1, "A");
  const me = w.soldiers[0];
  let seq = 0;
  const act = (more = {}) => {
    w.queueInput(1, { seq: ++seq, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0, stance: Stance.Stand, ...more }, w.tick);
    w.step();
  };
  const press = (buttons: number) => {
    act({ buttons });
    act();
  };
  // The player sets up each gun, then steps off it.
  const guns = kits.map((_, i) => {
    Object.assign(me.body, { x: -60 + i * 4, z: 81.2 });
    press(Button.Ride);
    Object.assign(me.body, { x: -6 + i * 5, z: 20 });
    press(Button.Ride);
    press(Button.Ride);
    return w.arsenal.guns[i];
  });
  Object.assign(me.body, { x: 0, z: 40 });
  const ai = new AiDirector(w.map, seededRandom(7));
  const events: GameEvent[] = [];
  const run = (seconds: number, until: () => boolean = () => false) => {
    for (let i = 0; i < seconds * 30 && !until(); i++) {
      if (i % 3 === 0) w.setAiInputs(1, ai.think(0.1, w.roster(), w.rows(), w.orderRows(1), w.fleet.rows(), [], [0], [], w.arms().guns));
      act();
      const now = w.takeEvents();
      ai.hear(now);
      events.push(...now);
    }
  };
  const send = (station: Station | null, to: number | null, at = { x: 0, y: 5, z: 0 }) => w.placeMark(1, at, to, null, station);
  const [jeep] = w.fleet.vehicles;
  return { w, me, guns, jeep, run, send, press, act, events };
}

describe("orders to a teammate who is lying down", () => {
  it("has them crawl to a gun or a vehicle, and still man it or get in", () => {
    for (const kind of ["man", "ride"] as const) {
      const { w, guns, jeep, run, send } = setup({ kits: ["turret"] });
      const { body } = w.soldiers[2];
      const at = kind === "man" ? guns[0] : jeep.state;
      Object.assign(body, { x: at.x - 7, z: at.z + 1, stance: Stance.Prone });
      send(kind === "man" ? { kind, on: guns[0].id } : { kind, on: jeep.id, seat: 1 }, 2);
      const there = () => (kind === "man" ? guns[0].gunner === 2 : jeep.seats[1] === 2);
      const stances = new Set<number>();
      run(20, () => !there() && stances.add(body.stance).size > 9);
      expect(there()).toBe(true);
      expect([...stances]).toEqual([Stance.Prone]);
    }
  });
});

describe("orders to man a gun", () => {
  it("sends the picked teammate, who stays on it until told to follow", () => {
    const { w, me, guns, run, send } = setup({ kits: ["turret"] });
    send({ kind: "man", on: guns[0].id }, 2);
    expect(w.marksFor(1)).toMatchObject([{ to: [2], station: { kind: "man", on: guns[0].id } }]);
    run(10);
    expect(guns[0].gunner).toBe(2);
    // Far away, and with nothing to shoot at, they still stay.
    Object.assign(me.body, { x: 60, z: 60 });
    run(10);
    expect(guns[0].gunner).toBe(2);
    w.setOrder(1, "follow", 2);
    expect(guns[0].gunner).toBeNull();
    run(14);
    expect(guns[0].gunner).toBeNull();
    expect(distance2d(w.soldiers[2].body, me.body)).toBeLessThan(25);
  });

  it("fills every gun close by when the whole team is told, and swaps the crew for someone picked by name", () => {
    const { w, guns, run, send } = setup({ kits: ["turret", "mortar"] });
    send({ kind: "man", on: guns[0].id }, null);
    run(10);
    const crew = guns.map((g) => g.gunner);
    expect(crew).not.toContain(null);
    expect(w.soldiers.filter((s) => s.team === 0 && s.order.kind === "man")).toHaveLength(2);
    const spare = [1, 2, 3].find((id) => !crew.includes(id))!;
    send({ kind: "man", on: guns[0].id }, spare);
    run(8);
    expect(guns[0].gunner).toBe(spare);
    expect(w.soldiers[crew[0]!].order.kind).toBe("follow");
  });

  it("never takes a gun from a person, and follows again once the gun is gone or empty", () => {
    const { w, me, guns, run, send, press } = setup({ kits: ["turret"] });
    Object.assign(me.body, { x: guns[0].x, z: guns[0].z + 1 });
    press(Button.Ride);
    expect(guns[0].gunner).toBe(0);
    send({ kind: "man", on: guns[0].id }, 1);
    expect(w.soldiers[1].order.kind).toBe("follow");
    press(Button.Ride);
    send({ kind: "man", on: guns[0].id }, 1);
    run(8);
    expect(guns[0].gunner).toBe(1);
    guns[0].rounds = 0;
    run(2);
    expect(guns[0].gunner).toBeNull();
    expect(w.soldiers[1].order.kind).toBe("follow");
  });

  it("shells enemies that only the player can see", () => {
    const { w, me, guns, run, send, events } = setup({ kits: ["mortar"], foe: { x: -6, z: -35 }, items: [{ ...wall(-6, 14), w: 40, h: 4 }] });
    const foe = w.soldiers.find((s) => s.team === 1)!;
    for (const s of w.soldiers) if (s.team === 0 && s.id > 1) s.life = Life.Dead;
    send({ kind: "man", on: guns[0].id }, 1);
    run(8);
    expect(guns[0].gunner).toBe(1);
    const launched = () => events.some((e) => e.k === "launch" && e.id === 1);
    expect(launched()).toBe(false);
    foe.hp = 1e6;
    // The player walks up to where the enemy is in view.
    Object.assign(me.body, { x: -6, z: 8, yaw: 0 });
    run(12, launched);
    expect(launched()).toBe(true);
  });
});

describe("orders to ride", () => {
  it("puts a teammate in the seat that was chosen, and moves AI out of it", () => {
    const { w, jeep, run, send } = setup();
    send({ kind: "ride", on: 0, seat: 3 }, 1);
    run(8);
    expect(jeep.seats).toEqual([null, null, null, 1]);
    send({ kind: "ride", on: 0, seat: 3 }, 2);
    run(8);
    expect(jeep.seats[3]).toBe(2);
    expect(jeep.seats).toContain(1);
    // Someone aboard changes seats on the spot.
    send({ kind: "ride", on: 0, seat: 0 }, 1);
    expect(jeep.seats[0]).toBe(1);
    w.setOrder(1, "follow", null);
    run(4);
    expect(jeep.seats).toEqual([null, null, null, null]);
  });

  it("fills the free seats with the whole team and leaves people where they are", () => {
    const { me, jeep, run, send, press } = setup();
    Object.assign(me.body, { x: 8.5, z: 30 });
    press(Button.Ride);
    expect(jeep.seats[0]).toBe(0);
    send({ kind: "ride", on: 0, seat: 0 }, 1);
    send({ kind: "ride", on: 0, seat: null }, null);
    run(10);
    expect(jeep.seats[0]).toBe(0);
    expect([...jeep.seats].sort()).toEqual([0, 1, 2, 3]);
  });

  it("lets a player ride with a chosen driver, and take the wheel", () => {
    const { w, me, jeep, run, send, press } = setup();
    send({ kind: "ride", on: 0, seat: 0 }, 1);
    run(8);
    expect(jeep.seats[0]).toBe(1);
    expect(keepsWheel(w.soldiers[1].order)).toBe(true);
    Object.assign(me.body, { x: 8.5, z: 30 });
    press(Button.Ride);
    expect(jeep.seats.slice(0, 2)).toEqual([1, 0]);
    press(Button.Handbrake);
    expect(jeep.seats.slice(0, 2)).toEqual([0, 1]);
    run(3);
    expect(jeep.seats.slice(0, 2)).toEqual([0, 1]);
  });
});

describe("orders to drive", () => {
  const row = [-6, -3, 0, 3, 6].map((x) => wall(10 + x, 0));

  it("drives around obstacles to the marker, keeps everyone aboard and waits", () => {
    const { w, jeep, run, send } = setup({ items: row });
    send({ kind: "ride", on: 0, seat: null }, null);
    run(10);
    expect(jeep.seats[0]).not.toBeNull();
    const crew = [...jeep.seats];
    // The whole team is told, and the passengers understand they are being driven.
    send(null, null, { x: 14, y: 5, z: -40 });
    run(40, () => distance2d(jeep.state, { x: 14, z: -40 }) < 3);
    run(3);
    expect(distance2d(jeep.state, { x: 14, z: -40 })).toBeLessThan(5);
    expect(jeep.seats).toEqual(crew);
    expect(jeep.hp).toBe(700);
    const parked = { ...jeep.state };
    run(5);
    expect(distance2d(jeep.state, parked)).toBeLessThan(0.3);
    expect(w.marksFor(1)[0].to).toEqual([crew[0]]);
    // A second marker behind them.
    send(null, crew[0], { x: 10, y: 5, z: 50 });
    run(50, () => distance2d(jeep.state, { x: 10, z: 50 }) < 3);
    run(3);
    expect(distance2d(jeep.state, { x: 10, z: 50 })).toBeLessThan(5);
  });

  it("stops and gets out when told to follow a player on foot", () => {
    const { w, jeep, run, send } = setup();
    send({ kind: "ride", on: 0, seat: 0 }, 1);
    run(8);
    send(null, 1, { x: 10, y: 5, z: -60 });
    run(4);
    expect(Math.hypot(jeep.state.v.x, jeep.state.v.z)).toBeGreaterThan(3);
    w.setOrder(1, "follow", 1);
    run(6);
    expect(jeep.seats[0]).toBeNull();
    expect(w.soldiers[1].life).toBe(Life.Active);
    expect(Math.hypot(jeep.state.v.x, jeep.state.v.z)).toBeLessThan(0.5);
  });
});

describe("switching soldiers", () => {
  const kinds = (w: World) => w.soldiers.slice(0, 4).map((s) => s.order.kind);

  it("keeps everyone's orders while the player goes through the whole squad", () => {
    const { w, guns, jeep, run, send } = setup({ kits: ["turret"] });
    send({ kind: "man", on: guns[0].id }, 1);
    send({ kind: "ride", on: 0, seat: 2 }, 2);
    w.placeMark(1, { x: 20, y: 5, z: 50 }, 3);
    w.setFacing(1, { x: 60, z: 50 }, 3);
    run(10);
    const before = w.soldiers.slice(1, 4).map((s) => ({ ...s.order }));
    expect(before[2].yaw).toBeCloseTo(-Math.PI / 2, 1);
    for (const id of [1, 2, 3, 0, 1, 2, 3]) {
      expect(w.switchSoldier(1, id)).toBe(true);
      run(0.3);
    }
    // The marker isn't lost either, but the player steering that soldier doesn't need it.
    expect(w.marksFor(1).flatMap((m) => m.to)).not.toContain(3);
    w.switchSoldier(1, 0);
    run(5);
    expect(w.soldiers.slice(1, 4).map((s) => s.order)).toEqual(before);
    expect(guns[0].gunner).toBe(1);
    expect(jeep.seats[2]).toBe(2);
    expect(distance2d(w.soldiers[3].body, { x: 20, z: 50 })).toBeLessThan(2);
    expect(w.marksFor(1).flatMap((m) => m.to)).toContain(3);
  });

  it("doesn't cancel a move, a gun or a seat someone is still on the way to, even when the player steers them", () => {
    const { w, guns, jeep, run, send, act } = setup({ kits: ["turret"] });
    w.placeMark(1, { x: 20, y: 5, z: 60 }, 1);
    send({ kind: "man", on: guns[0].id }, 2);
    send({ kind: "ride", on: 0, seat: 2 }, 3);
    run(0.5);
    for (const id of [1, 2, 3]) {
      w.switchSoldier(1, id);
      // The marker stays, so the player can see that the order stands.
      expect(w.marksFor(1).flatMap((m) => m.to).sort()).toEqual([1, 2, 3]);
      for (let i = 0; i < 30; i++) act({ mz: 1, buttons: Button.Handbrake });
    }
    w.switchSoldier(1, 0);
    expect(kinds(w)).toEqual(["follow", "go", "man", "ride"]);
    run(14);
    expect(distance2d(w.soldiers[1].body, { x: 20, z: 60 })).toBeLessThan(2.5);
    expect(guns[0].gunner).toBe(2);
    expect(jeep.seats[2]).toBe(3);
  });

  it("lets the player call off a move by ordering the whole team", () => {
    const { w } = setup();
    w.placeMark(1, { x: 20, y: 5, z: 60 }, 1);
    w.switchSoldier(1, 1);
    w.setOrder(1, "hold", null);
    expect(w.marksFor(1)).toEqual([]);
    w.switchSoldier(1, 0);
    expect(kinds(w)[1]).toBe("hold");
  });

  it("leaves the player's soldier where they are, and ends an order once the player moves someone", () => {
    const { w, me, run, act } = setup();
    w.setOrder(1, "hold", 1);
    w.switchSoldier(1, 1);
    expect(kinds(w)[0]).toBe("hold");
    for (let i = 0; i < 40; i++) act({ mz: 1, yaw: Math.PI });
    w.switchSoldier(1, 2);
    expect(kinds(w)).toEqual(["hold", "hold", "follow", "follow"]);
    const spot = { ...me.body };
    Object.assign(w.soldiers[2].body, { x: 50, z: 80 });
    run(6);
    expect(distance2d(me.body, spot)).toBeLessThan(2.5);
    // Whoever was following still does.
    expect(distance2d(w.soldiers[3].body, { x: 50, z: 80 })).toBeLessThan(40);
  });

  it("leaves a player's gun manned, and their vehicle with everyone in it", () => {
    const { w, me, guns, jeep, run, press } = setup({ kits: ["turret"] });
    Object.assign(me.body, { x: guns[0].x, z: guns[0].z + 1 });
    press(Button.Ride);
    w.switchSoldier(1, 1);
    run(10);
    expect(guns[0].gunner).toBe(0);
    Object.assign(w.soldiers[1].body, { x: 8.5, z: 30 });
    press(Button.Ride);
    run(8);
    const crew = [...jeep.seats];
    expect(crew.filter((id) => id !== null)).toHaveLength(3);
    w.switchSoldier(1, 0);
    run(8);
    expect(jeep.seats).toEqual(crew);
    w.setOrder(1, "follow", null);
    run(4);
    expect(jeep.seats).toEqual([null, null, null, null]);
  });

  it("keeps orders when the player goes down, is revived, or others join, leave and take over the AI", () => {
    const { w, me, run } = setup();
    w.setOrder(1, "hold", 1);
    w.placeMark(1, { x: 20, y: 5, z: 50 }, 2);
    const orders = () => [w.soldiers[1].order, w.soldiers[2].order];
    const before = orders();
    me.life = Life.Downed;
    me.bleedOut = 1e6;
    run(0.2);
    // The player stays with the fallen soldier, who gets up again under their control.
    expect(w.players.get(1)!.soldier).toBe(0);
    expect(orders()).toEqual(before);
    me.life = Life.Active;
    run(0.2);
    expect(me.controller).toBe(1);
    me.life = Life.Downed;
    expect(w.switchSoldier(1, 3)).toBe(true);
    me.life = Life.Active;
    run(0.2);
    expect(orders()).toEqual(before);
    // Nobody left this one behind on purpose, so they catch up. Someone new gets them, as they have no orders.
    expect(me.order.kind).toBe("follow");
    w.addPlayer(2, "B");
    expect(w.players.get(2)!.soldier).toBe(0);
    w.removePlayer(1);
    expect(w.hosts).toEqual([2, 2]);
    expect(orders()).toEqual(before);
    w.step();
    expect(orders()).toEqual(before);
  });
});

describe("while the player's soldier is down", () => {
  it("has the squad revive them, and keep their orders meanwhile", () => {
    const { w, me, run } = setup();
    w.setOrder(1, "hold", 1);
    const spot = { ...w.soldiers[1].body };
    Object.assign(me.body, { x: 30, z: 50 });
    run(0.2);
    me.life = Life.Downed;
    me.bleedOut = 1e6;
    run(25, () => me.life === Life.Active);
    expect(me.life).toBe(Life.Active);
    expect(me.controller).toBe(1);
    expect(distance2d(w.soldiers[1].body, spot)).toBeLessThan(2.5);
  });

  it("keeps the squad together when the player is dead, and ends the round once nobody stands", () => {
    const { w, me, run } = setup();
    w.setOrder(1, "hold", 1);
    const spot = { ...w.soldiers[1].body };
    me.life = Life.Dead;
    run(10);
    expect(w.players.get(1)!.soldier).toBe(0);
    expect(distance2d(w.soldiers[1].body, spot)).toBeLessThan(2.5);
    expect(distance2d(w.soldiers[2].body, me.body)).toBeLessThan(10);
    for (const s of w.soldiers) if (s.team === 0) s.life = Life.Dead;
    expect(w.switchSoldier(1, 1)).toBe(false);
    run(0.2);
    expect(w.phase).toBe("won1");
  });
});

describe("finding a way", () => {
  it("goes around a thin fence that lies between two rows of cells", () => {
    const { w } = setup({ items: [{ ...usualItem("fence", 0, 0), w: 12 }] });
    const nav = new NavGrid(w.map);
    expect(nav.walkable({ x: 0.5, z: 4 }, { x: 0.5, z: -4 })).toBe(false);
    expect(nav.findPath({ x: 0.5, z: 4 }, { x: 0.5, z: -4 })!.length).toBeGreaterThan(1);
  });

  it("takes vehicles around a steep hill, and over it only when there is no other way", () => {
    const { w } = setup();
    const n = Math.sqrt(w.map.heights.length);
    const cell = w.map.size / (n - 1);
    const ridge = (halfWidth: number) => {
      const heights = w.map.heights.map((_, i) => {
        const [x, z] = [(i % n) * cell - w.map.size / 2, Math.floor(i / n) * cell - w.map.size / 2];
        return Math.abs(x) < halfWidth ? Math.max(0, 6 - Math.abs(z) * 0.6) : 0;
      });
      return roadsOf({ ...w.map, boxes: [], heights }, "truck").findPath({ x: 0, z: 20 }, { x: 0, z: -20 })!;
    };
    expect(Math.max(...ridge(15).map((p) => Math.abs(p.x)))).toBeGreaterThan(12);
    expect(ridge(1000).length).toBeGreaterThan(0);
  });
});

describe("order messages", () => {
  const mark = (station: unknown) => parseClientMessage(JSON.stringify({ t: "mark", x: 0, y: 0, z: 0, to: null, yaw: null, station }));

  it("accepts guns and seats and refuses anything else", () => {
    expect(mark(null)).not.toBeNull();
    expect(mark({ kind: "man", on: 3 })).toMatchObject({ station: { kind: "man", on: 3 } });
    expect(mark({ kind: "ride", on: 0, seat: 2 })).toMatchObject({ station: { kind: "ride", on: 0, seat: 2 } });
    for (const bad of [undefined, 3, {}, { kind: "ride", on: 0 }, { kind: "man", on: -1 }, { kind: "ride", on: 0, seat: 0.5 }, { kind: "go", on: 1 }]) {
      expect(mark(bad)).toBeNull();
    }
  });

  it("refuses malformed directions", () => {
    const face = (m: object) => parseClientMessage(JSON.stringify({ t: "face", x: 1, z: 2, to: null, ...m }));
    expect(face({})).toEqual({ t: "face", x: 1, z: 2, to: null });
    for (const bad of [{ x: "1" }, { z: 1e9 }, { to: -1 }]) expect(face(bad)).toBeNull();
  });

  it("ignores vehicles, seats and guns that don't exist", () => {
    const { w, send } = setup();
    send({ kind: "ride", on: 99, seat: null }, 1);
    send({ kind: "ride", on: 0, seat: 99 }, 1);
    send({ kind: "man", on: 99 }, null);
    expect(w.marksFor(1)).toEqual([]);
    expect(w.soldiers[1].order.kind).toBe("follow");
  });
});
