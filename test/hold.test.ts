import { describe, expect, it } from "vitest";
import { AiDirector } from "../shared/ai";
import { Grip, HOLD, isBehind } from "../shared/hold";
import type { Box } from "../shared/map";
import { createDesertMap } from "../shared/maps";
import { distance2d, seededRandom } from "../shared/math";
import { type GameEvent, type Mode, parseClientMessage } from "../shared/protocol";
import { Button, type Input, Life, Stance } from "../shared/soldier";
import { type Soldier, World } from "../shared/world";

const desert = createDesertMap();
const NORTH = 0;

/** Flat, empty ground. Player 1 stands right behind the first enemy, who looks north. */
function setup({ guards = [{ x: 0, z: 0, yaw: NORTH }], boxes = [] as Box[], mode = "coop" as Mode, mates = false } = {}) {
  const map = { ...desert, sight: 1, hour: 12, heights: new Float32Array(desert.heights.length), boxes, zones: [], guards, vehicles: [], foliage: [], crates: [], routes: [] };
  const w = new World(mode, seededRandom(20), map);
  w.addPlayer(1, "A");
  const me = w.soldiers[0];
  const foes = w.soldiers.filter((s) => s.team === 1);
  for (const s of w.soldiers) {
    s.body.y = 0;
    if (s.team === 0 && s !== me && !mates) s.life = Life.Dead;
  }
  Object.assign(foes[0].body, { x: 0, z: 0, yaw: NORTH });
  Object.assign(me.body, { x: 0, z: 1, yaw: NORTH });
  const events: GameEvent[] = [];
  let seq = 0;
  let ai: { director: AiDirector; teams: (0 | 1)[] } | null = null;
  const act = (seconds = 0, more: Partial<Input> = {}) => {
    for (let i = 0; i < Math.max(1, Math.round(seconds * 30)); i++) {
      if (ai && w.tick % 3 === 0) {
        w.setAiInputs(1, ai.director.think(0.1, w.roster(), w.rows(), w.orderRows(1), w.fleet.rows(), [], ai.teams, w.awareness.rows(), [], [], [], w.jobRows()));
      }
      w.queueInput(1, { seq: ++seq, mx: 0, mz: 0, yaw: NORTH, pitch: 0, buttons: 0, stance: Stance.Stand, ...more }, w.tick);
      w.step();
      const now = w.takeEvents();
      ai?.director.hear(now);
      events.push(...now);
    }
  };
  const grab = () => {
    act(0, { buttons: Button.Use | Button.Ride });
    act();
  };
  return { w, me, foes, foe: foes[0], act, grab, events, think: (...teams: (0 | 1)[]) => (ai = { director: new AiDirector(w.map, seededRandom(24)), teams }) };
}

const holds = (w: World, a: Soldier, b: Soldier) => w.holds.byHolder(a.id)?.prisoner === b;
const PISTOL = Button.Sidearm;

describe("grabbing", () => {
  it("works from right behind, with the pistol out, and shows in the rows", () => {
    const { w, me, foe, grab } = setup();
    grab();
    expect(holds(w, me, foe)).toBe(true);
    expect([me.body.hold, foe.body.hold]).toEqual([Grip.Holding, Grip.Held]);
    expect(me.body.slot).toBe(1);
    expect(w.rows()[me.id][25]).toBe(foe.id + 1);
    expect(w.rows()[foe.id][25]).toBe(-(me.id + 1));
  });

  it.each([
    ["from the front", { z: -1, yaw: Math.PI }],
    ["from too far off", { z: 2.2 }],
    ["looking away", { yaw: Math.PI }],
    ["lying down", { stance: Stance.Prone }],
  ])("doesn't work %s", (_, body) => {
    const { me, foe, w, act } = setup();
    Object.assign(me.body, body);
    act(0, { yaw: me.body.yaw, stance: me.body.stance, buttons: Button.Ride });
    expect(holds(w, me, foe)).toBe(false);
  });

  it("doesn't work through a wall, or on an enemy who has seen the player", () => {
    const wall: Box = { x: 0, y: 1.5, z: 0.5, hx: 3, hy: 1.5, hz: 0.05, kind: "wall" };
    const { map } = setup({ boxes: [wall] }).w;
    expect(isBehind(map, { x: 0, y: 0, z: 1, yaw: 0 }, { x: 0, y: 0, z: 0, yaw: 0 })).toBe(false);
    const { w, me, foe, act, grab } = setup();
    act();
    w.awareness.saw(foe, me);
    grab();
    expect(holds(w, me, foe)).toBe(false);
  });

  it("cuts off a radio call, and the prisoner learns nothing new", () => {
    const { w, me, foe, act, grab, events } = setup();
    act();
    w.awareness.saw(foe, me);
    act(1);
    expect(w.awareness.rows()[0][5]).not.toBeNull();
    grab();
    expect(events).toContainEqual({ k: "radio", id: foe.id, sent: false });
    w.awareness.heard(0, me.body, 50);
    act(1);
    expect(w.awareness.rows()).toEqual([]);
  });
});

describe("a prisoner", () => {
  it("is walked about slowly, right in front, and not into walls", () => {
    const wall: Box = { x: 0, y: 1.5, z: -4, hx: 5, hy: 1.5, hz: 0.1, kind: "wall" };
    const { w, me, foe, act, grab } = setup({ boxes: [wall] });
    grab();
    const from = me.body.z;
    act(1, { mz: 1, buttons: PISTOL | Button.Sprint });
    expect(from - me.body.z).toBeGreaterThan(1.2);
    expect(from - me.body.z).toBeLessThan(2.1);
    expect(distance2d(me.body, foe.body)).toBeCloseTo(HOLD.gap, 2);
    act(6, { mz: 1, buttons: PISTOL });
    expect(holds(w, me, foe)).toBe(true);
    // The face of the wall is at -3.9.
    expect(foe.body.z).toBeGreaterThan(-3.65);
    act(0.5, { yaw: Math.PI / 2, buttons: PISTOL });
    expect(foe.body.x).toBeCloseTo(me.body.x - HOLD.gap, 1);
  });

  it("is choked without a sound or blood, but not by the press that grabbed them", () => {
    const { w, me, foe, act, foes, events } = setup({ guards: [{ x: 0, z: 0, yaw: 0 }, { x: 12, z: 0, yaw: 0 }] });
    act(HOLD.choke + 1, { buttons: Button.Use | Button.Ride });
    expect(foe.life).toBe(Life.Active);
    act(0, { buttons: PISTOL });
    act(HOLD.choke + 0.2, { buttons: PISTOL | Button.Use });
    expect(foe.life).toBe(Life.Dead);
    expect(me.body.hold).toBe(Grip.None);
    expect(events.filter((e) => e.k === "shot" || e.k === "hit")).toEqual([]);
    expect(events).toContainEqual({ k: "down", id: foe.id, by: me.id, dead: true, zone: "body" });
    expect(w.awareness.rows().some((r) => r[0] === foes[1].id)).toBe(false);
  });

  it("is shot by firing without aiming, which others hear", () => {
    const { w, foe, foes, act, grab, events } = setup({ guards: [{ x: 0, z: 0, yaw: 0 }, { x: 12, z: 0, yaw: 0 }] });
    grab();
    act(1, { buttons: PISTOL });
    act(0, { buttons: PISTOL | Button.Fire });
    expect(foe.life).toBe(Life.Dead);
    expect(events.some((e) => e.k === "hit" && e.zone === "head")).toBe(true);
    expect(w.awareness.rows().some((r) => r[0] === foes[1].id)).toBe(true);
  });

  it("isn't hit by shots aimed past them, which reach the enemy beyond", () => {
    const { w, me, foe, foes, act, grab } = setup({ guards: [{ x: 0, z: 0, yaw: 0 }, { x: 0, z: -8, yaw: 0 }] });
    grab();
    Object.assign(foes[1].body, { x: 0, z: -8 });
    act(1, { buttons: PISTOL | Button.Aim, pitch: -0.03 });
    act(0.5, { buttons: PISTOL | Button.Aim | Button.Fire, pitch: -0.03 });
    expect(holds(w, me, foe)).toBe(true);
    expect(foe.hp).toBe(100);
    expect(foes[1].hp).toBeLessThan(100);
  });

  it("is pushed over and knows about the player once the pistol is put away", () => {
    const { w, me, foe, act, grab } = setup();
    grab();
    act(0.5, { buttons: PISTOL });
    act();
    expect(me.body.hold).toBe(Grip.None);
    expect(foe.life).toBe(Life.Active);
    expect(foe.body.knock).toBeGreaterThan(2);
    expect(w.awareness.rows()[0][0]).toBe(foe.id);
  });

  it("gets loose when the holder goes down", () => {
    const { w, me, foe, act, grab } = setup();
    grab();
    me.body.knock = 2;
    act();
    expect(w.rows()[foe.id][25]).toBe(0);
    expect(foe.body.hold).toBe(Grip.None);
  });

  it("struggles free in versus", () => {
    const { w, me, foe, act, grab } = setup({ mode: "versus" });
    grab();
    expect(holds(w, me, foe)).toBe(true);
    act(HOLD.struggle - 0.5, { buttons: PISTOL });
    expect(holds(w, me, foe)).toBe(true);
    act(1, { buttons: PISTOL });
    expect(holds(w, me, foe)).toBe(false);
    expect(foe.life).toBe(Life.Active);
  });
});

describe("a human shield", () => {
  /** An enemy 12 m to the north, or to the east, with everyone awake. */
  function standoff(x: number, z: number, yaw: number, seconds: number) {
    const t = setup({ guards: [{ x: 0, z: 0, yaw: 0 }, { x, z, yaw }] });
    t.grab();
    Object.assign(t.foes[1].body, { x, z, yaw });
    t.think(1);
    let first: number | null = null;
    for (let i = 0; i < seconds * 30 && first === null; i++) {
      t.me.hp = 100;
      t.act(0, { buttons: PISTOL });
      if (t.events.some((e) => e.k === "shot" && e.id === t.foes[1].id)) first = i / 30;
    }
    return { ...t, first };
  }

  it("stops bullets", () => {
    const { w, me, foe, foes, grab } = setup({ guards: [{ x: 0, z: 0, yaw: 0 }, { x: 0, z: -10, yaw: Math.PI }] });
    grab();
    const other = foes[1];
    foe.hp = 1000;
    Object.assign(other.body, { x: 0, z: -10, yaw: Math.PI, pitch: -0.01, spread: 0 });
    for (let i = 0; i < 40; i++) {
      w.setAiInputs(1, [{ id: other.id, input: { seq: 0, mx: 0, mz: 0, yaw: Math.PI, pitch: -0.03, buttons: Button.Fire | Button.Aim, stance: Stance.Stand }, sees: null }]);
      w.step();
    }
    expect(foe.hp).toBeLessThan(1000);
    expect(me.hp).toBe(100);
  });

  it("keeps enemies in front from shooting, until they have worked their way round", () => {
    const side = standoff(12, 0, Math.PI / 2, 6);
    expect(side.first).not.toBeNull();
    const front = standoff(0, -12, Math.PI, 20);
    // The one with a clear shot needs a moment to take it in, too.
    expect(front.first ?? Infinity).toBeGreaterThan(side.first! + 0.3);
    // By then they are well off to one side of the way the prisoner faces.
    const { x, z } = front.foes[1].body;
    expect(front.first).not.toBeNull();
    expect(Math.abs(Math.atan2(x - front.me.body.x, -(z - front.me.body.z)))).toBeGreaterThan(0.7);
    expect(front.foe.hp).toBe(100);
  });
});

describe("ordering a teammate to grab an enemy", () => {
  const order = (w: World, foe: Soldier, to: number | null = null) => w.placeMark(1, foe.body, to, null, { kind: "grab", on: foe.id });

  /** The squad starts 25 m in front of an enemy who looks their way, or behind one. */
  function sneak(yaw: number) {
    const t = setup({ mates: true });
    Object.assign(t.me.body, { x: 0, z: -40 });
    for (const s of t.w.soldiers.filter((o) => o.team === 0 && o !== t.me)) Object.assign(s.body, { x: s.id * 2, z: -36 });
    Object.assign(t.foe.body, { yaw });
    t.think(0);
    t.act(0.5, { stance: Stance.Crouch });
    order(t.w, t.foe);
    return t;
  }

  it.each([["behind", Math.PI], ["in front", 0]])("sends one who starts %s them round to their back", (_, yaw) => {
    const { w, foe, act } = sneak(yaw);
    expect(w.soldiers.filter((s) => s.order.kind === "grab")).toHaveLength(1);
    expect(w.marksFor(1)).toMatchObject([{ station: { kind: "grab", on: foe.id } }]);
    for (let i = 0; i < 60 && !w.holds.byPrisoner(foe.id); i++) act(1, { stance: Stance.Crouch });
    const pair = w.holds.byPrisoner(foe.id);
    expect(pair?.holder.team).toBe(0);
    expect(foe.hp).toBe(100);
    // They keep hold, follow when told to, and kill when told again.
    const { holder } = pair!;
    act(2);
    expect(holds(w, holder, foe)).toBe(true);
    expect(holder.order.kind).toBe("hold");
    const far = distance2d(holder.body, w.soldiers[0].body);
    w.setOrder(1, "follow", holder.id);
    act(8);
    expect(holds(w, holder, foe)).toBe(true);
    expect(distance2d(holder.body, w.soldiers[0].body)).toBeLessThan(far - 5);
    order(w, foe);
    act(HOLD.choke + 0.5);
    expect(foe.life).toBe(Life.Dead);
  });

  it("is off once the enemy has noticed", () => {
    const { w, me, foe, act } = sneak(Math.PI);
    w.awareness.saw(foe, me);
    act();
    expect(w.soldiers.every((s) => s.order.kind !== "grab")).toBe(true);
    order(w, foe);
    expect(w.soldiers.every((s) => s.order.kind !== "grab")).toBe(true);
  });

  it("takes only enemies, and travels as a marker", () => {
    const { w } = sneak(Math.PI);
    w.placeMark(1, w.soldiers[2].body, null, null, { kind: "grab", on: 2 });
    w.placeMark(1, w.soldiers[2].body, null, null, { kind: "grab", on: 999 });
    expect(w.soldiers.some((s) => s.order.on === 2 || s.order.on === 999)).toBe(false);
    const mark = { t: "mark", x: 1, y: 0, z: 1, to: null, yaw: null, station: { kind: "grab", on: 5 }, fast: false };
    expect(parseClientMessage(JSON.stringify(mark))).toEqual(mark);
    expect(parseClientMessage(JSON.stringify({ ...mark, station: { kind: "grab", on: "5" } }))).toBeNull();
  });
});
