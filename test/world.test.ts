import { describe, expect, it } from "vitest";
import { AiDirector } from "../shared/ai";
import { applyImpact, stepImpact } from "../shared/impact";
import { terrainHeight } from "../shared/map";
import { createDesertMap } from "../shared/maps";
import { aimAngles, seededRandom } from "../shared/math";
import { NavGrid } from "../shared/nav";
import { type GameEvent, packInput, parseClientMessage } from "../shared/protocol";
import {
  Button,
  createBody,
  DT,
  eyePosition,
  gunDirection,
  type Input,
  Life,
  raySoldier,
  sightOrigin,
  Stance,
  stepBody,
  WEAPONS,
} from "../shared/soldier";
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

describe("cover", () => {
  /** Crouch near the north face of the sandbags at (-4, 58), looking along them. */
  function atSandbags(gap: number) {
    const b = createBody("assault", -4, 0, 58 - 0.45 - gap, Math.PI / 2);
    b.y = terrainHeight(map, b.x, b.z);
    return b;
  }
  const crouch = (more: Partial<Input> = {}) => still(0, { stance: Stance.Crouch, yaw: Math.PI / 2, ...more });

  it("draws a crouched soldier in without turning them, and lets go when they move off or stand", () => {
    const b = atSandbags(0.7);
    const start = b.z;
    for (let i = 0; i < 30; i++) stepBody(map, b, "assault", crouch());
    expect(b.z - start).toBeGreaterThan(0.4);
    expect(b.yaw).toBe(Math.PI / 2);
    expect(b.coverZ).toBeGreaterThan(0.9);
    const z = b.z;
    for (let i = 0; i < 15; i++) stepBody(map, b, "assault", crouch({ mx: 1 }));
    expect(z - b.z).toBeGreaterThan(0.6);
    expect(b.coverZ).toBeLessThan(0.1);
  });

  it("ignores standing soldiers and distant cover", () => {
    const b = atSandbags(0.7);
    const z = b.z;
    for (let i = 0; i < 30; i++) stepBody(map, b, "assault", { ...crouch(), stance: Stance.Stand });
    expect(b.z).toBe(z);
    const far = atSandbags(1.4);
    for (let i = 0; i < 30; i++) stepBody(map, far, "assault", crouch());
    expect(far.coverZ).toBe(0);
  });
});

describe("leaning", () => {
  it("moves the eye and the head hitbox sideways, but not through walls", () => {
    const b = createBody("assault", 0, 0, 64, 0);
    for (let i = 0; i < 30; i++) stepBody(map, b, "assault", still(0, { buttons: Button.Lean | Button.LeftShoulder }));
    expect(b.lean).toBeLessThan(-0.95);
    expect(eyePosition(b).x).toBeLessThan(-0.4);
    const from = { x: b.x - 0.43, y: b.y + 1.6, z: 70 };
    const target = { ...b, life: Life.Active };
    expect(raySoldier(from, { x: 0, y: 0, z: -1 }, target)?.zone).toBe("head");
    expect(raySoldier(from, { x: 0, y: 0, z: -1 }, { ...target, lean: 0 })).toBeNull();
    // Compound wall face at x = -17.8.
    const wall = createBody("assault", -17.4, 0, -19, 0);
    wall.y = terrainHeight(map, wall.x, wall.z);
    for (let i = 0; i < 30; i++) stepBody(map, wall, "assault", still(0, { buttons: Button.Lean | Button.LeftShoulder }));
    expect(eyePosition(wall).x).toBeGreaterThan(-17.8);
  });
});

describe("hit reactions", () => {
  const bullet = { x: 0, y: 0, z: 1 };
  /** Facing -Z, so a bullet travelling +Z hits the chest from the front. */
  const hit = (x: number, force: number, zone: "body" | "legs" = "body") => {
    const b = createBody("assault", 0, 0, 0, 0);
    applyImpact(b, zone, { at: { x, y: 1.3, z: -0.2 }, dir: bullet, force }, 0.07);
    const peak = { ...b };
    for (let i = 0; i < 5; i++) {
      stepImpact(b);
      if (Math.abs(b.twist) > Math.abs(peak.twist)) Object.assign(peak, b);
    }
    return peak;
  };

  it("twists toward the side that was hit, more for heavier rounds", () => {
    // A hit on the right shoulder drives that shoulder back, turning the body right (negative yaw).
    expect(hit(0.2, 1).twist).toBeLessThan(-0.25);
    expect(hit(-0.2, 1).twist).toBeGreaterThan(0.25);
    expect(Math.abs(hit(0, 1).twist)).toBeLessThan(0.01);
    expect(hit(0.2, 2.8).twist).toBeLessThan(hit(0.2, 1).twist - 0.3);
  });

  it("sends shots where the twisted gun points, then recovers", () => {
    const b = createBody("assault", 0, 0, 64, 0);
    applyImpact(b, "body", { at: { x: 0.2, y: 1.3, z: 63.8 }, dir: bullet, force: 1 }, 0.07);
    for (let i = 0; i < 4; i++) stepBody(map, b, "assault", still(0));
    expect(gunDirection(b).x).toBeGreaterThan(0.2);
    for (let i = 0; i < 60; i++) stepBody(map, b, "assault", still(0));
    expect(Math.abs(gunDirection(b).x)).toBeLessThan(0.01);
  });

  it("knocks a soldier down with a sniper round, blocks firing, then stands them up", () => {
    const b = createBody("assault", 0, 0, 64, 0);
    applyImpact(b, "body", { at: { x: 0, y: 1.3, z: 63.8 }, dir: bullet, force: WEAPONS.sniper.impact }, 0.07);
    expect(b.knock).toBeGreaterThan(2);
    let shots = 0;
    for (let i = 0; i < 80; i++) if (stepBody(map, b, "assault", still(0, { buttons: Button.Fire })).fired) shots++;
    expect(shots).toBe(0);
    for (let i = 0; i < 20; i++) if (stepBody(map, b, "assault", still(0, { buttons: Button.Fire })).fired) shots++;
    expect(b.knock).toBe(0);
    expect(shots).toBeGreaterThan(0);
  });

  it("only staggers from one rifle round, but quick follow-ups put a soldier down", () => {
    const b = createBody("assault", 0, 0, 0, 0);
    const shoot = () => applyImpact(b, "legs", { at: { x: 0, y: 0.5, z: -0.2 }, dir: bullet, force: 1 }, 0.07);
    shoot();
    expect(b.knock).toBe(0);
    expect(b.stagger).toBeGreaterThan(0);
    shoot();
    expect(b.knock).toBeGreaterThan(0);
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
    const t = { x: 0, y: 0, z: 0, yaw: 0, stance: Stance.Stand, life: Life.Active, lean: 0, knock: 0, fall: 0 };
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

  it("orders AI teammates one by one or together, and never moves people", () => {
    const w = world();
    w.addPlayer(1, "A");
    w.addPlayer(2, "B");
    w.setOrder(1, "hold", 2);
    expect(w.soldiers.slice(0, 4).map((s) => s.order.kind)).toEqual(["follow", "follow", "hold", "follow"]);
    w.placeMark(1, { x: 10, y: 5, z: 50 }, null);
    expect(w.soldiers.slice(0, 4).map((s) => s.order.kind)).toEqual(["follow", "follow", "go", "go"]);
    expect(w.marksFor(2)).toHaveLength(1);
    // A marker for one AI soldier is nobody else's business.
    w.placeMark(1, { x: 10, y: 5, z: 50 }, 3);
    expect(w.marksFor(1)).toHaveLength(1);
    expect(w.marksFor(2)).toHaveLength(0);
    // A marker for a person reaches that person only.
    w.placeMark(1, { x: 10, y: 5, z: 50 }, 1);
    expect(w.marksFor(2)).toHaveLength(1);
    // Can't order the other side about.
    w.placeMark(1, { x: 0, y: 0, z: 0 }, 6);
    expect(w.soldiers[6].order.kind).toBe("follow");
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
      '{"t":"in","v":1,"i":[1,0,0,0,0,1024,0]}',
      '{"t":"in","v":1,"i":[1,0,0,0,0,0,7]}',
      '{"t":"ai","i":[[1]]}', '{"t":"switch","id":-1}', '{"t":"order","order":"x","to":null}',
      '{"t":"order","order":"hold"}', '{"t":"mark","x":1,"y":0,"z":null,"to":null}', '{"t":"mark","x":1,"y":0,"z":2,"to":"all"}',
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
      if (i % 3 === 0) w.setAiInputs(w.host, ai.think(0.1, w.roster(), w.rows(), w.orderRows(w.host), w.fleet.rows()));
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

  it("goes to a marker and waits there", () => {
    const w = world();
    w.addPlayer(1, "A");
    w.placeMark(1, { x: 20, y: 5, z: 58 }, null);
    autoplay(w, 12);
    for (const s of w.soldiers.slice(1, 4)) {
      expect(Math.hypot(s.body.x - 20, s.body.z - 58)).toBeLessThan(3.5);
    }
  });

  it("leans out from behind something tall to shoot, and ducks back", () => {
    const pillar = { x: 0, y: 2, z: 0, hx: 0.6, hy: 2, hz: 0.6, kind: "wall" as const };
    const open = { ...map, heights: new Float32Array(map.heights.length), boxes: [pillar] };
    const w = new World("versus", seededRandom(3), open);
    w.addPlayer(1, "A");
    const [me, bot] = [w.soldiers[0], w.soldiers[4]];
    for (const s of w.soldiers) if (s !== me && s !== bot) s.life = Life.Dead;
    Object.assign(me.body, { x: 0, y: 0, z: 25 });
    Object.assign(bot.body, { x: 1.6, y: 0, z: -1.5, yaw: Math.PI });
    const ai = new AiDirector(open, seededRandom(4));
    let leaned = 0;
    let ducked = 0;
    for (let i = 0; i < 900; i++) {
      me.hp = 100;
      if (i % 3 === 0) w.setAiInputs(1, ai.think(0.1, w.roster(), w.rows(), w.orderRows(1)));
      w.step();
      const fired = w.takeEvents().some((e) => e.k === "shot" && e.id === bot.id);
      if (fired && Math.abs(bot.body.lean) > 0.7) leaned++;
      if (bot.body.stance === Stance.Crouch && Math.abs(bot.body.lean) < 0.1) ducked++;
    }
    expect(leaned).toBeGreaterThan(5);
    expect(ducked).toBeGreaterThan(30);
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
