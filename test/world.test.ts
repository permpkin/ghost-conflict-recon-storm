import { describe, expect, it } from "vitest";
import { AiDirector } from "../shared/ai";
import { createDesertMap, terrainHeight } from "../shared/map";
import { aimAngles, seededRandom } from "../shared/math";
import { NavGrid } from "../shared/nav";
import { type GameEvent, packInput, parseClientMessage } from "../shared/protocol";
import { Button, DT, type Input, Life, raySoldier, sightOrigin, Stance, WEAPONS } from "../shared/soldier";
import { World } from "../shared/world";

const map = createDesertMap();
const still = (seq: number, more: Partial<Input> = {}): Input => ({
  seq, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0, stance: Stance.Stand, ...more,
});
const world = (mode: "coop" | "versus" = "coop") => new World(mode, seededRandom(5), map);

/** Put an enemy on open, level ground in front of player 1's soldier. */
function duel(w: World, distance: number) {
  const me = w.soldiers[w.players.get(1)!.soldier!];
  const foe = w.soldiers.find((s) => s.team === 1)!;
  me.body.x = 0;
  me.body.z = 64;
  foe.body.x = 0;
  foe.body.z = 64 - distance;
  for (const s of [me, foe]) s.body.y = terrainHeight(map, s.body.x, s.body.z);
  return { me, foe };
}

function aimAt(w: World, me: World["soldiers"][number], foe: World["soldiers"][number]) {
  const chest = { x: foe.body.x, y: foe.body.y + 1.2, z: foe.body.z };
  let a = aimAngles(me.body, chest);
  for (let i = 0; i < 4; i++) a = aimAngles(sightOrigin(w.map, { ...me.body, ...a }), chest);
  return a;
}

describe("movement", () => {
  it("moves at running speed and no faster when a client floods inputs", () => {
    const w = world();
    w.addPlayer(1, "A");
    const me = w.soldiers[w.players.get(1)!.soldier!];
    me.body.x = 0;
    me.body.z = 56;
    let seq = 0;
    for (let i = 0; i < 60; i++) {
      for (let k = 0; k < 3; k++) w.queueInput(1, still(++seq, { mx: 1 }), w.tick);
      w.step();
    }
    expect(me.body.x).toBeGreaterThan(7);
    expect(me.body.x).toBeLessThan((60 + 8) * DT * 4.2 + 0.1);
  });

  it("keeps soldiers out of walls", () => {
    const w = world();
    w.addPlayer(1, "A");
    const me = w.soldiers[w.players.get(1)!.soldier!];
    me.body.x = -11;
    me.body.z = 1;
    for (let i = 1; i < 90; i++) {
      w.queueInput(1, still(i, { mz: 1, buttons: Button.Sprint }), w.tick);
      w.step();
    }
    expect(me.body.z).toBeGreaterThan(-1.8 + 0.34);
  });
});

describe("combat", () => {
  it("hits what the reticle covers, downs enemies and ends the round", () => {
    const w = world();
    w.addPlayer(1, "A");
    const { me, foe } = duel(w, 12);
    for (const s of w.soldiers) if (s.team === 1 && s !== foe) s.life = Life.Dead;
    const events: GameEvent[] = [];
    for (let i = 1; i < 60 && foe.life === Life.Active; i++) {
      w.queueInput(1, still(i, { ...aimAt(w, me, foe), buttons: Button.Fire | Button.Aim }), w.tick);
      w.step();
      events.push(...w.takeEvents());
    }
    expect(foe.life).toBe(Life.Dead);
    expect(events.some((e) => e.k === "hit" && e.id === foe.id)).toBe(true);
    expect(w.phase).toBe("won0");
    for (let i = 0; i < 300; i++) w.step();
    expect(w.phase).toBe("playing");
    expect(w.round).toBe(2);
  });

  it("fires at the weapon's rate and reloads", () => {
    const w = world();
    w.addPlayer(1, "A");
    const me = w.soldiers[w.players.get(1)!.soldier!];
    const used = () => WEAPONS.assault.magazine + WEAPONS.assault.reserve - me.body.ammo - me.body.reserve;
    for (let i = 1; i <= 60; i++) {
      w.queueInput(1, still(i, { pitch: 1, buttons: Button.Fire }), w.tick);
      w.step();
    }
    expect(used()).toBeGreaterThanOrEqual(20);
    expect(used()).toBeLessThanOrEqual(23);
    for (let i = 61; i <= 140; i++) {
      w.queueInput(1, still(i, { buttons: i === 61 ? Button.Reload : 0 }), w.tick);
      w.step();
    }
    expect(me.body.ammo).toBe(30);
  });

  it("rewinds targets to what the shooter saw", () => {
    const w = world();
    w.addPlayer(1, "A");
    const { me, foe } = duel(w, 15);
    w.step();
    const seen = w.tick;
    const aim = aimAt(w, me, foe);
    foe.body.x += 1.5;
    w.step();
    w.queueInput(1, still(1, { ...aim, buttons: Button.Fire | Button.Aim }), seen);
    w.step();
    expect(w.takeEvents().some((e) => e.k === "hit" && e.id === foe.id)).toBe(true);
  });

  it("scores head hits separately", () => {
    const t = { x: 0, y: 0, z: 0, yaw: 0, stance: Stance.Stand, life: Life.Active };
    const from = (y: number) => raySoldier({ x: 0, y, z: 5 }, { x: 0, y: 0, z: -1 }, t)?.zone;
    expect([from(1.7), from(1.2), from(0.4), from(2)]).toEqual(["head", "body", "legs", undefined]);
  });
});

describe("squads", () => {
  it("switches to a free teammate but not to a taken or enemy one", () => {
    const w = world();
    w.addPlayer(1, "A");
    w.addPlayer(2, "B");
    expect(w.switchSoldier(1, 3)).toBe(true);
    expect(w.soldiers[0].controller).toBe(0);
    expect(w.switchSoldier(1, w.players.get(2)!.soldier!)).toBe(false);
    expect(w.switchSoldier(1, 5)).toBe(false);
  });

  it("downs squad members, moves the player on, and lets the medic revive", () => {
    const w = world();
    w.addPlayer(1, "A");
    const hurt = w.soldiers[0];
    hurt.life = Life.Downed;
    hurt.bleedOut = 9999;
    w.step();
    expect(w.players.get(1)!.soldier).not.toBe(0);
    w.switchSoldier(1, 3);
    w.soldiers[3].body.x = hurt.body.x + 1;
    w.soldiers[3].body.z = hurt.body.z;
    for (let i = 1; i < 90; i++) {
      w.queueInput(1, still(i, { buttons: Button.Use }), w.tick);
      w.step();
    }
    expect(hurt.life).toBe(Life.Active);
  });

  it("balances versus teams, caps players, and hands the AI to another player", () => {
    const w = world("versus");
    for (let i = 1; i <= 8; i++) expect(w.addPlayer(i, `P${i}`)).toBe(true);
    expect(w.addPlayer(9, "late")).toBe(false);
    expect(w.playerList().filter((p) => p.team === 1)).toHaveLength(4);
    expect(new Set(w.soldiers.map((s) => s.controller)).size).toBe(8);
    expect(w.host).toBe(1);
    w.removePlayer(1);
    expect(w.host).toBe(2);
  });

  it("replaces a host that goes silent and ignores AI input from anyone else", () => {
    const w = world();
    w.addPlayer(1, "A");
    w.addPlayer(2, "B");
    w.setAiInputs(2, [{ id: 4, input: still(0, { mz: 1 }) }]);
    expect(w.soldiers[4].aiInput).toBeNull();
    for (let i = 1; i < 60; i++) {
      w.queueInput(2, still(i), w.tick);
      w.step();
    }
    expect(w.host).toBe(2);
  });
});

describe("messages", () => {
  it("accepts packed inputs and rejects malformed ones", () => {
    const good = { t: "in", i: packInput(still(3, { mz: 1 })), v: 9 };
    expect(parseClientMessage(JSON.stringify(good))).toMatchObject({ t: "in", view: 9 });
    const bad = [
      "nope", "[]", "null", '{"t":"in"}',
      '{"t":"in","v":1,"i":[1,5,0,0,0,0,0]}',
      '{"t":"in","v":1,"i":[1,null,0,0,0,0,0]}',
      '{"t":"in","v":1,"i":[1,0,0,0,0,999,0]}',
      '{"t":"in","v":1,"i":[1,0,0,0,0,0,7]}',
      '{"t":"ai","i":[[1]]}', '{"t":"switch","id":-1}', '{"t":"order","order":"x"}',
    ];
    for (const m of bad) expect(parseClientMessage(m), m).toBeNull();
  });
});

describe("AI", () => {
  it("can reach every zone and spawn", () => {
    const nav = new NavGrid(map);
    for (const p of [...map.zones, map.spawns[1]]) {
      expect(nav.findPath(map.spawns[0], p), `${p.x},${p.z}`).not.toBeNull();
    }
    expect(nav.findPath(map.spawns[0], { x: -10, z: -26 }), "inside the main building").not.toBeNull();
  });

  /** Plays a match with only AI, the way the host browser drives it. */
  function autoplay(w: World, seconds: number) {
    const ai = new AiDirector(map, seededRandom(9));
    const seen: GameEvent[] = [];
    for (let i = 0; i < seconds * 30 && w.phase === "playing"; i++) {
      if (i % 3 === 0) w.setAiInputs(w.host, ai.think(0.1, w.roster(), w.rows(), w.orders, w.fleet.rows()));
      w.step();
      const e = w.takeEvents();
      ai.hear(e);
      seen.push(...e);
    }
    return seen;
  }

  it("follows the leader", () => {
    const w = world();
    w.addPlayer(1, "A");
    const leader = w.soldiers[0].body;
    leader.x = 30;
    leader.z = 50;
    leader.y = terrainHeight(map, 30, 50);
    autoplay(w, 12);
    for (const s of w.soldiers.slice(1, 4)) {
      expect(Math.hypot(s.body.x - 30, s.body.z - 50)).toBeLessThan(9);
    }
  });

  it("fights an AI-only versus round to a finish", () => {
    const w = world("versus");
    w.addPlayer(1, "A");
    // The player never acts, so take their soldier out of the fight.
    w.soldiers[0].life = Life.Dead;
    w.soldiers[0].controller = 0;
    w.players.get(1)!.soldier = null;
    w.players.get(1)!.team = 0;
    w.switchSoldier = () => false;
    const e = autoplay(w, 300);
    expect(w.phase).not.toBe("playing");
    expect(e.some((x) => x.k === "shot")).toBe(true);
  });
});
