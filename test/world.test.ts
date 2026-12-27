import { PRIMARIES, type PrimaryId, SECONDARIES, STANDARD } from "../shared/loadout";
import { Dive } from "../shared/dive";
import { describe, expect, it, vi } from "vitest";
import { AiDirector } from "../shared/ai";
import { forceAt } from "../shared/ballistics";
import { applyImpact, injure, injuries, stepImpact } from "../shared/impact";
import { terrainHeight } from "../shared/map";
import { createDesertMap } from "../shared/maps";
import { aimAngles, aimDirection, seededRandom } from "../shared/math";
import { NavGrid } from "../shared/nav";
import { type GameEvent, MAX_ROUNDS, packInput, parseClientMessage, ROUND_SECONDS } from "../shared/protocol";
import {
  applyKick,
  Button,
  bodyPoints,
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

describe("leaning", () => {
  it("moves the eye and the head hitbox sideways, but not through walls", () => {
    const b = createBody(STANDARD.assault, 0, 0, 64, 0);
    for (let i = 0; i < 30; i++) stepBody(map, b, STANDARD.assault, still(0, { buttons: Button.Lean | Button.LeftShoulder }));
    expect(b.lean).toBeLessThan(-0.95);
    expect(eyePosition(b).x).toBeLessThan(-0.4);
    const from = { x: b.x - 0.43, y: b.y + 1.6, z: 70 };
    const target = { ...b, life: Life.Active };
    expect(raySoldier(from, { x: 0, y: 0, z: -1 }, target)?.zone).toBe("head");
    expect(raySoldier(from, { x: 0, y: 0, z: -1 }, { ...target, lean: 0 })).toBeNull();
    // Compound wall face at x = -17.8.
    const wall = createBody(STANDARD.assault, -17.4, 0, -19, 0);
    wall.y = terrainHeight(map, wall.x, wall.z);
    for (let i = 0; i < 30; i++) stepBody(map, wall, STANDARD.assault, still(0, { buttons: Button.Lean | Button.LeftShoulder }));
    expect(eyePosition(wall).x).toBeGreaterThan(-17.8);
  });
});

describe("hit reactions", () => {
  const bullet = { x: 0, y: 0, z: 1 };
  /** Facing -Z, so a bullet travelling +Z hits the chest from the front. */
  const hit = (x: number, force: number, zone: "body" | "legs" = "body") => {
    const b = createBody(STANDARD.assault, 0, 0, 0, 0);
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
    const b = createBody(STANDARD.assault, 0, 0, 64, 0);
    applyImpact(b, "body", { at: { x: 0.2, y: 1.3, z: 63.8 }, dir: bullet, force: 1 }, 0.07);
    for (let i = 0; i < 4; i++) stepBody(map, b, STANDARD.assault, still(0));
    expect(gunDirection(b).x).toBeGreaterThan(0.2);
    for (let i = 0; i < 60; i++) stepBody(map, b, STANDARD.assault, still(0));
    expect(Math.abs(gunDirection(b).x)).toBeLessThan(0.01);
  });

  it("knocks a soldier down with a sniper round, blocks firing, then stands them up", () => {
    const b = createBody(STANDARD.assault, 0, 0, 64, 0);
    applyImpact(b, "body", { at: { x: 0, y: 1.3, z: 63.8 }, dir: bullet, force: forceAt(PRIMARIES.sniper.calibre, 100) }, 0.07);
    expect(b.knock).toBeGreaterThan(2);
    let shots = 0;
    for (let i = 0; i < 80; i++) if (stepBody(map, b, STANDARD.assault, still(0, { buttons: Button.Fire })).fired) shots++;
    expect(shots).toBe(0);
    for (let i = 0; i < 20; i++) if (stepBody(map, b, STANDARD.assault, still(0, { buttons: Button.Fire })).fired) shots++;
    expect(b.knock).toBe(0);
    expect(shots).toBeGreaterThan(0);
  });

  it("only staggers from one rifle round, but quick follow-ups put a soldier down", () => {
    const b = createBody(STANDARD.assault, 0, 0, 0, 0);
    const shoot = () => applyImpact(b, "body", { at: { x: 0, y: 1.3, z: -0.2 }, dir: bullet, force: 1 }, 0.07);
    shoot();
    expect(b.knock).toBe(0);
    expect(b.stagger).toBeGreaterThan(0);
    shoot();
    expect(b.knock).toBeGreaterThan(0);
  });
});

describe("powerful hits", () => {
  const shot = (zone: "body" | "legs", force: number, more: Partial<ReturnType<typeof createBody>> = {}) => {
    const b = Object.assign(createBody(STANDARD.assault, 0, 0, 0, 0), more);
    applyImpact(b, zone, { at: { x: 0, y: zone === "legs" ? 0.4 : 1.3, z: -0.2 }, dir: { x: 0, y: 0, z: 1 }, force }, 0.07);
    return b;
  };

  it("take the legs from under anyone who isn't lying down", () => {
    for (const force of [forceAt("9mm", 25), 1, 2.8]) expect(shot("legs", force).knock).toBeGreaterThan(0);
    // A spent pistol round only makes them stumble.
    expect(shot("legs", forceAt("9mm", 60)).knock).toBe(0);
    expect(shot("legs", 1, { stance: Stance.Prone }).knock).toBe(0);
    // Toward the shooter from a standstill, and on ahead at a run.
    expect(aimDirection(shot("legs", 1).fall, 0).z).toBeCloseTo(-1);
    expect(aimDirection(shot("legs", 1, { vx: 5 }).fall, 0).x).toBeCloseTo(1);
  });

  it("throw people back from the chest, but never without limit", () => {
    expect(shot("body", 1).vz).toBeGreaterThan(2);
    expect(shot("body", 2.8).vz).toBeGreaterThan(5);
    expect(shot("body", 1, { vz: 7.5 }).vz).toBeLessThanOrEqual(8);
  });

  /** One shot at a standing soldier, at the shins unless told otherwise, in matches that differ only by chance. */
  const shoot = (mode: "coop" | "versus", gun: PrimaryId, hp = 100, lower = 0.75, silencer: "on" | "off" = "off") => {
    const ends = [];
    for (let seed = 0; seed < 20; seed++) {
      const w = new World(mode, seededRandom(seed), map);
      w.addPlayer(1, "A");
      const { me, foe } = duel(w, 12);
      if (me.team === foe.team) continue;
      const outfit = { ...STANDARD.sniper, primary: gun, silencer };
      me.outfit = outfit;
      me.body = Object.assign(createBody(outfit, 0, 0, 64, 0), { y: me.body.y });
      foe.hp = hp;
      for (const s of w.soldiers) if (s !== me && s !== foe) s.life = Life.Dead;
      const low = { ...foe, body: { ...foe.body, y: foe.body.y - lower } };
      for (let i = 1; i < 45; i++) {
        w.queueInput(1, still(i, { ...aimAt(w, me, low), buttons: Button.Aim | (i > 40 ? Button.Fire : 0) }), w.tick);
        w.step();
        const hit = w.takeEvents().find((e) => e.k === "hit" && e.id === foe.id);
        if (hit?.k !== "hit") continue;
        // Aimed high, some shots stray into a shoulder.
        if (lower < 0 && hit.zone !== "head") break;
        expect(hit.zone).toBe(lower > 0.5 ? "legs" : lower < 0 ? "head" : "body");
        ends.push({ dmg: hit.dmg, force: hit.force, torn: hit.torn, life: foe.life, injured: w.rows()[foe.id][26] });
        break;
      }
    }
    expect(ends.length).toBeGreaterThan(5);
    return ends;
  };

  it.each([
    ["sniper", 100, "leg", Life.Dead],
    ["marksman", 100, undefined, Life.Active],
    ["marksman", 5, "leg", Life.Dead],
    ["rifle", 100, undefined, Life.Active],
    ["rifle", 5, undefined, Life.Dead],
    ["smg", 5, undefined, Life.Dead],
  ] as const)("with a %s at 12 m on %i health always end the same way", (gun, hp, torn, life) => {
    for (const end of shoot("coop", gun, hp)) expect(end).toMatchObject({ torn, life });
  });

  it("kill with a .50 cal to the chest, but not those who can be revived", () => {
    for (const { life } of shoot("coop", "sniper", 100, 0)) expect(life).toBe(Life.Dead);
    for (const { life } of shoot("versus", "sniper", 100, 0)) expect(life).toBe(Life.Active);
  });

  it.each(["coop", "versus"] as const)("kill anyone shot in the head in %s, whatever the gun and with a silencer too", (mode) => {
    for (const gun of ["smg", "rifle", "sniper"] as const) {
      for (const silencer of ["on", "off"] as const) for (const { life } of shoot(mode, gun, 100, -0.45, silencer)) expect(life).toBe(Life.Dead);
    }
  });

  it("do half as much through a silencer, without killing outright or tearing anything off", () => {
    for (const { life, dmg } of shoot("coop", "sniper", 100, 0, "on")) {
      expect(life).toBe(Life.Active);
      expect(dmg).toBeGreaterThan(40);
      expect(dmg).toBeLessThanOrEqual(48);
    }
    const [[loud], [quiet]] = [shoot("coop", "sniper", 5), shoot("coop", "sniper", 5, 0.75, "on")];
    expect(quiet).toMatchObject({ life: Life.Dead, torn: undefined });
    expect(quiet.force).toBeCloseTo(loud.force / 2, 1);
  });

  it("leave those who can be revived whole, but limping", () => {
    for (const { torn, life, injured } of shoot("versus", "sniper")) {
      expect({ torn, life }).toEqual({ torn: undefined, life: Life.Active });
      expect(injured).toBeGreaterThan(1);
    }
  });
});

describe("injured limbs", () => {
  const hit = (limb: "arm" | "leg", x = 0) => {
    const b = createBody(STANDARD.assault, 0, 0, 64, 0);
    injure(b, limb, { at: { x, y: 1, z: 64 }, dir: { x: 0, y: 0, z: 1 }, force: 1 });
    return b;
  };
  const run = (b: ReturnType<typeof createBody>, ticks: number, input: Partial<Input> = {}) => {
    for (let i = 0; i < ticks; i++) stepBody(map, b, STANDARD.assault, still(i, input));
    return b;
  };

  it("slow a soldier down and stop them sprinting, for fifteen seconds after a rifle round", () => {
    const go = { mz: 1, buttons: Button.Sprint };
    const pace = (b: ReturnType<typeof createBody>) => Math.hypot(b.vx, b.vz);
    const b = run(hit("leg"), 30, go);
    expect(pace(b)).toBeGreaterThan(1.8);
    expect(pace(b)).toBeLessThan(2.3);
    expect(pace(run(b, 440, go))).toBeGreaterThan(5);
  });

  it("start to heal once back on their feet", () => {
    const b = hit("leg");
    b.knock = 2;
    run(b, 55);
    expect(b.badLeg).toBe(15);
  });

  it("make a gun in one hand wide, jumpy and slow to load, until the arm is back", () => {
    const aim = { buttons: Button.Aim };
    const [bad, well] = [run(hit("arm"), 60, aim), run(createBody(STANDARD.assault, 0, 0, 64, 0), 60, aim)];
    const steady = well.spread;
    expect(bad.spread).toBeGreaterThan(steady * 5);
    const kick = (b: typeof bad) => {
      const before = b.spread;
      applyKick(b, STANDARD.assault);
      return b.spread - before;
    };
    expect(kick(bad)).toBeGreaterThan(kick(well) * 1.5);
    for (const b of [bad, well]) Object.assign(b, { reloading: 1 });
    for (const b of [bad, well]) run(b, 31);
    expect([bad.reloading > 0, well.reloading]).toEqual([true, 0]);
    expect(run(bad, 440, aim).spread).toBeCloseTo(steady, 3);
  });

  it("last longer the harder the hit, but never over 30 seconds", () => {
    const lasts = (force: number) => {
      const b = createBody(STANDARD.assault, 0, 0, 64, 0);
      injure(b, "arm", { at: { x: 0, y: 1, z: 64 }, dir: { x: 0, y: 0, z: 1 }, force });
      return b.badArm;
    };
    expect(lasts(forceAt("9mm", 10))).toBeLessThan(9);
    expect(lasts(forceAt("7.62x51", 10))).toBeGreaterThan(18);
    expect(lasts(forceAt("50", 0))).toBe(30);
  });

  it("tell others which leg it is", () => {
    expect([injuries(hit("arm")), injuries(hit("leg", 0.1)), injuries(hit("leg", -0.1))]).toEqual([1, 2, 4]);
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
    const used = () => PRIMARIES.rifle.magazine + PRIMARIES.rifle.reserve - me.body.ammo - me.body.reserve;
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
    const w = new World("coop", seededRandom(3), map);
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

  const open = { ...map, heights: new Float32Array(map.heights.length), boxes: [] as typeof map.boxes };
  const sprint = (b: ReturnType<typeof createBody>, on = open) => {
    for (let i = 0; i < 30; i++) stepBody(on, b, STANDARD.assault, still(i, { mz: 1, buttons: Button.Sprint }));
  };

  it.each([[Stance.Prone, Dive.Slide, 2.5, 4.5], [Stance.Crouch, Dive.Roll, 2.2, 4]] as const)(
    "dives when going down to stance %i at a sprint, and only then",
    (stance, kind, least, most) => {
      const b = createBody(STANDARD.assault, 0, 0, 40, 0);
      sprint(b);
      const from = b.z;
      const down = (more: Partial<Input> = {}) => stepBody(open, b, STANDARD.assault, still(99, { stance, ...more }));
      down();
      expect(b.dive).toBe(kind);
      // Hands are busy, and changing your mind doesn't stop it.
      expect(down({ stance: Stance.Stand, buttons: Button.Fire }).fired).toBe(false);
      for (let i = 0; i < 40; i++) down();
      expect(b).toMatchObject({ dive: Dive.None, stance });
      expect(from - b.z).toBeGreaterThan(least);
      expect(from - b.z).toBeLessThan(most);

      const walker = createBody(STANDARD.assault, 0, 0, 40, 0);
      for (let i = 0; i < 30; i++) stepBody(open, walker, STANDARD.assault, still(i, { mz: 1 }));
      stepBody(open, walker, STANDARD.assault, still(31, { mz: 1, stance }));
      expect(walker.dive).toBe(Dive.None);
    },
  );

  it("rolls into cover and locks on to it", () => {
    const wall = { x: 0, y: 1, z: 30, hx: 3, hy: 1, hz: 0.3, kind: "wall" as const };
    const near = { ...open, boxes: [wall] };
    const b = createBody(STANDARD.assault, 0, 0, 40, 0);
    sprint(b, near);
    while (b.z > 32.6) stepBody(near, b, STANDARD.assault, still(1, { mz: 1, buttons: Button.Sprint }));
    for (let i = 0; i < 45; i++) stepBody(near, b, STANDARD.assault, still(2, { stance: Stance.Crouch, buttons: Button.Cover }));
    expect(b.z).toBeGreaterThan(30.5);
    expect(b.z).toBeLessThan(30.6);
    expect(b.coverZ).toBeLessThan(-0.9);
  });

  it("moves the hit areas with a dive, and a hard hit ends it", () => {
    const b = createBody(STANDARD.assault, 0, 0, 40, 0);
    sprint(b);
    const top = () => Math.max(...Object.values(bodyPoints(b)).map((p) => p.y));
    const roll = () => stepBody(open, b, STANDARD.assault, still(1, { stance: Stance.Crouch }));
    for (let i = 0; i < 11; i++) roll();
    expect(top()).toBeLessThan(0.95);
    // Halfway round, the head is lower than the hips.
    const { head, hips } = bodyPoints(b);
    expect(head.y).toBeLessThan(hips.y);
    applyImpact(b, "body", { at: { x: b.x, y: 0.5, z: b.z }, dir: { x: 0, y: 0, z: 1 }, force: 4 }, 0.07);
    expect(b.dive).toBe(Dive.None);
    expect(b.knock).toBeGreaterThan(0);
  });

  it("scores head hits separately", () => {
    const t = { x: 0, y: 0, z: 0, yaw: 0, stance: Stance.Stand, life: Life.Active, lean: 0, rise: 0, knock: 0, fall: 0, dive: Dive.None, diveTime: 0 };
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
    w.placeMark(1, { x: 14, y: 5, z: 50 }, 3);
    expect(w.marksFor(1).map((m) => m.to)).toEqual([[2], [3]]);
    expect(w.marksFor(2).map((m) => m.to)).toEqual([[2]]);
    // A marker for a person reaches that person only, and replaces the last one they were shown.
    w.placeMark(1, { x: 10, y: 5, z: 50 }, 1);
    w.placeMark(1, { x: 12, y: 5, z: 50 }, 1);
    expect(w.marksFor(1).map((m) => m.to)).toEqual([[2], [3], [1]]);
    expect(w.marksFor(2)).toHaveLength(2);
    // Can't order the other side about.
    w.placeMark(1, { x: 0, y: 0, z: 0 }, 6);
    expect(w.soldiers[6].order.kind).toBe("follow");
  });

  it("keeps a marker for each AI teammate until their order changes", () => {
    const w = world();
    w.addPlayer(1, "A");
    const marks = () => w.marksFor(1).map((m) => [m.x, m.to]);
    w.placeMark(1, { x: 10, y: 5, z: 50 }, 1);
    w.placeMark(1, { x: 14, y: 5, z: 50 }, 2);
    w.placeMark(1, { x: 18, y: 5, z: 50 }, 3);
    expect(marks()).toEqual([[10, [1]], [14, [2]], [18, [3]]]);
    w.placeMark(1, { x: 22, y: 5, z: 50 }, 2);
    expect(marks()).toEqual([[10, [1]], [18, [3]], [22, [2]]]);
    // They last as long as the order does.
    for (let i = 0; i < 30 * 21; i++) w.step();
    expect(marks()).toHaveLength(3);
    w.setOrder(1, "follow", 1);
    w.switchSoldier(1, 3);
    w.step();
    // Soldier 3 was still on the way, so the player taking over doesn't end that.
    expect(marks()).toEqual([[18, [3]], [22, [2]]]);
    // One marker for everyone, which those with newer orders drop out of.
    w.placeMark(1, { x: 5, y: 5, z: 50 }, null);
    expect(marks()).toEqual([[5, [0, 1, 2]]]);
    w.placeMark(1, { x: 8, y: 5, z: 50 }, 1);
    expect(marks()).toEqual([[5, [0, 2]], [8, [1]]]);
    w.soldiers[0].life = Life.Dead;
    w.step();
    expect(marks()).toEqual([[5, [2]], [8, [1]]]);
    w.setOrder(1, "follow", null);
    expect(marks()).toEqual([]);
  });

  it("swaps between the main weapon and the pistol, each with its own ammunition", () => {
    const w = world();
    w.addPlayer(1, "A");
    const { body } = w.soldiers[0];
    let seq = 0;
    const hold = (buttons: number, ticks: number) => {
      for (let i = 0; i < ticks; i++) {
        w.queueInput(1, still(++seq, { buttons, pitch: 1 }), w.tick);
        w.step();
      }
    };
    hold(Button.Fire, 10);
    const left = body.ammo;
    expect(left).toBeLessThan(PRIMARIES.rifle.magazine);
    w.takeEvents();
    // Not ready the moment it is drawn.
    hold(Button.Fire | Button.Sidearm, 8);
    expect(body).toMatchObject({ slot: 1, ammo: SECONDARIES.pistol.magazine, stowedAmmo: left });
    expect(w.takeEvents().some((e) => e.k === "shot")).toBe(false);
    hold(Button.Fire | Button.Sidearm, 30);
    expect(body.ammo).toBeLessThan(SECONDARIES.pistol.magazine);
    // Swapping gives up on a reload.
    hold(Button.Reload | Button.Sidearm, 5);
    expect(body.reloading).toBeGreaterThan(0);
    const pistol = body.ammo;
    hold(0, 60);
    expect(body).toMatchObject({ slot: 0, ammo: left, stowedAmmo: pistol, reloading: 0 });
  });

  it("downs squad members, lets the player switch, and lets the medic revive", () => {
    const w = world();
    w.addPlayer(1, "A");
    const hurt = w.soldiers[0];
    hurt.life = Life.Downed;
    hurt.bleedOut = 9999;
    w.step();
    expect(w.players.get(1)!.soldier).toBe(0);
    expect(w.switchSoldier(1, 3)).toBe(true);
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
    const teamOf = (id: number) => w.playerList().find((p) => p.id === id)?.team;
    expect(w.hosts.map(teamOf)).toEqual([0, 1]);
    const [first, second] = w.hosts;
    w.removePlayer(first);
    expect(teamOf(w.hosts[0])).toBe(0);
    expect(w.hosts[1]).toBe(second);
  });

  it("replaces a host that goes silent and ignores AI input from anyone else", () => {
    const w = world();
    w.addPlayer(1, "A");
    w.addPlayer(2, "B");
    w.setAiInputs(2, [{ id: 4, input: still(0, { mz: 1 }), sees: null }]);
    expect(w.soldiers[4].aiInput).toBeNull();
    for (let i = 1; i < 60; i++) {
      w.queueInput(2, still(i), w.tick);
      w.step();
    }
    expect(w.hosts[0]).toBe(2);
  });
});

describe("versus matches", () => {
  const wipe = (w: World, team: 0 | 1) => {
    for (const s of w.soldiers) if (s.team === team) s.life = Life.Dead;
    w.step();
  };
  const nextRound = (w: World) => {
    const { round } = w;
    for (let i = 0; i < 300 && w.round === round; i++) w.step();
  };

  it("plays first to three rounds, swaps ends, then starts again from nil", () => {
    const w = world("versus");
    w.addPlayer(1, "A");
    const home = w.soldiers[0].body.z;
    wipe(w, 1);
    expect([w.phase, w.score, w.over]).toEqual(["won0", [1, 0], false]);
    expect(w.result()).toBeNull();
    nextRound(w);
    expect(Math.sign(w.soldiers[0].body.z)).toBe(-Math.sign(home));
    wipe(w, 1);
    nextRound(w);
    wipe(w, 1);
    expect(w.over).toBe(true);
    expect(w.result()).toMatchObject({ winner: 0, score: [3, 0] });
    nextRound(w);
    expect([w.phase, w.score, w.over]).toEqual(["playing", [0, 0], false]);
    expect(Math.sign(w.soldiers[0].body.z)).toBe(Math.sign(home));
  });

  it("starts a round facing the right way, whatever was still on its way from the last one", () => {
    const w = world("versus");
    w.addPlayer(1, "A");
    wipe(w, 1);
    const before = w.tick;
    nextRound(w);
    const { body } = w.soldiers[w.players.get(1)!.soldier!];
    const { yaw } = body;
    w.queueInput(1, still(1, { yaw: yaw + 2 }), before);
    w.step();
    expect(body.yaw).toBeCloseTo(yaw);
    w.queueInput(1, still(2, { yaw: yaw + 2 }), w.tick);
    w.step();
    expect(body.yaw).toBeCloseTo(yaw + 2);
  });

  it("ends a round on time for the side with more soldiers, and ends drawn matches", () => {
    const w = world("versus");
    w.addPlayer(1, "A");
    w.soldiers[7].life = Life.Dead;
    for (let i = 0; i < 30; i++) w.step();
    w.tick = ROUND_SECONDS * 30 - 2;
    w.step();
    expect(w.phase).toBe("playing");
    for (let i = 0; i < 3; i++) w.step();
    expect(w.phase).toBe("won0");
    for (let i = 1; i < MAX_ROUNDS; i++) {
      nextRound(w);
      for (const s of w.soldiers) s.life = Life.Dead;
      w.step();
      expect(w.phase).toBe("draw");
    }
    expect(w.result()).toMatchObject({ winner: 0, score: [1, 0] });
  });

  it("lets people pick a side, moves them safely, and keeps public sides even", () => {
    const w = world("versus");
    w.addPlayer(1, "A", 1);
    w.addPlayer(2, "B", 1);
    const teams = () => w.playerList().map((p) => p.team);
    expect(teams()).toEqual([1, 1]);
    // Nobody is over there to spy on, so this happens at once.
    expect(w.chooseTeam(1, 0)).toBe(true);
    expect(teams()).toEqual([0, 1]);
    expect(w.soldiers[w.players.get(1)!.soldier!].team).toBe(0);
    // Now it waits for the next round.
    expect(w.chooseTeam(2, 0)).toBe(true);
    expect(teams()).toEqual([0, 1]);
    wipe(w, 0);
    nextRound(w);
    expect(teams()).toEqual([0, 0]);

    const fair = new World("versus", seededRandom(5), map, true);
    fair.addPlayer(1, "A", 0);
    fair.addPlayer(2, "B", 0);
    expect(fair.playerList().map((p) => p.team)).toEqual([0, 1]);
    expect(fair.chooseTeam(2, 0)).toBe(false);
  });

  it("only takes AI input for a side from that side's host", () => {
    const w = world("versus");
    w.addPlayer(1, "A");
    const bot = w.soldiers.find((s) => s.team === 1)!;
    const orders = [{ id: bot.id, input: still(0, { mz: 1 }), sees: null }];
    w.setAiInputs(1, orders);
    expect(bot.aiInput, "nobody plays there yet").not.toBeNull();
    w.addPlayer(2, "B");
    const other = w.soldiers.find((s) => s.team === 1 && s.controller === 0)!;
    w.setAiInputs(1, [{ id: other.id, input: still(0, { mz: 1 }), sees: null }]);
    expect(other.aiInput).toBeNull();
    w.setAiInputs(2, [{ id: other.id, input: still(0, { mz: 1 }), sees: null }]);
    expect(other.aiInput).not.toBeNull();
  });

  it("hides enemies behind cover from a side's snapshots, and shows them in the open", () => {
    const wall = { x: 0, y: 3, z: 0, hx: 30, hy: 3, hz: 0.5, kind: "wall" as const };
    const flat = { ...map, heights: new Float32Array(map.heights.length), boxes: [wall] };
    const w = new World("versus", seededRandom(3), flat);
    w.addPlayer(1, "A");
    expect(w.viewOf(1), "runs both sides' AI").toBeNull();
    w.addPlayer(2, "B");
    expect(w.viewOf(1)).toBe(0);
    w.soldiers.forEach((s, i) => Object.assign(s.body, { x: i % 4, y: 0, z: s.team === 0 ? 12 : -12 }));
    for (let i = 0; i < 60; i++) w.step();
    const foes = () => w.rows(0).filter((r) => w.soldiers[r[0]].team === 1);
    expect(foes().every((r) => r[21] === 0 && r[1] === 0 && r[3] === 0)).toBe(true);
    expect(w.rows(0).filter((r) => r[21] === 1)).toHaveLength(4);
    expect(w.heardBy(1).length).toBeGreaterThan(0);
    w.soldiers[4].body.x = 45;
    w.soldiers[0].body.x = 45;
    for (let i = 0; i < 12; i++) w.step();
    expect(foes().filter((r) => r[21] === 1).map((r) => r[0])).toEqual([4]);
  });

  it("removes a player once most of the others vote for it", () => {
    const w = world("versus");
    for (let i = 1; i <= 5; i++) w.addPlayer(i, `P${i}`);
    expect(w.voteRemove(1, 5)).toBe(false);
    expect(w.voteRemove(1, 5), "a second vote from the same player").toBe(false);
    expect(w.voteRemove(5, 5)).toBe(false);
    expect(w.voteRemove(2, 5)).toBe(false);
    expect(w.playerList().find((p) => p.id === 5)?.votes).toBe(2);
    expect(w.voteRemove(3, 5)).toBe(true);
  });

  it("counts what players did", () => {
    const w = world("versus");
    w.addPlayer(1, "A");
    const { me, foe } = duel(w, 15);
    foe.hp = 1;
    for (let i = 1; i < 90 && foe.life === Life.Active; i++) {
      w.queueInput(1, still(i, { ...aimAt(w, me, foe), buttons: Button.Fire | Button.Aim }), w.tick);
      w.step();
    }
    expect(w.playerList()[0]).toMatchObject({ kills: 1, downs: 0 });
  });
});

describe("messages", () => {
  it("accepts packed inputs and rejects malformed ones", () => {
    const good = { t: "in", i: [packInput(still(3, { mz: 1 }))], v: 9 };
    expect(parseClientMessage(JSON.stringify(good))).toMatchObject({ t: "in", view: 9 });
    const bad = [
      "nope", "[]", "null", '{"t":"in"}',
      '{"t":"in","v":1,"i":[[1,5,0,0,0,0,0]]}',
      '{"t":"in","v":1,"i":[[1,null,0,0,0,0,0]]}',
      '{"t":"in","v":1,"i":[[1,0,0,0,0,131072,0]]}',
      '{"t":"in","v":1,"i":[[1,0,0,0,0,0,7]]}',
      '{"t":"ai","i":[[1]]}', '{"t":"switch","id":-1}', '{"t":"order","order":"x","to":null}',
      '{"t":"order","order":"hold"}', '{"t":"team","team":2}', '{"t":"remove"}', '{"t":"report","id":"1"}', '{"t":"mark","x":1,"y":0,"z":null,"to":null,"yaw":null}', '{"t":"mark","x":1,"y":0,"z":2,"to":null}', '{"t":"mark","x":1,"y":0,"z":2,"to":null,"yaw":1e9}', '{"t":"mark","x":1,"y":0,"z":2,"to":"all","yaw":null}',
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
      if (i % 3 === 0) w.setAiInputs(w.hosts[0], ai.think(0.1, w.roster(), w.rows(), w.orderRows(w.hosts[0]), w.fleet.rows(), [], undefined, w.awareness.rows(), [], [], [], w.jobRows()));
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

  it("draws the pistol when the main weapon runs dry close to an enemy", () => {
    const open = { ...map, heights: new Float32Array(map.heights.length), boxes: [] };
    const w = new World("versus", seededRandom(3), open);
    w.addPlayer(1, "A");
    const [me, bot] = [w.soldiers[0], w.soldiers[4]];
    for (const s of w.soldiers) if (s !== me && s !== bot) s.life = Life.Dead;
    Object.assign(me.body, { x: 0, y: 0, z: 8 });
    Object.assign(bot.body, { x: 0, y: 0, z: 0, yaw: Math.PI, ammo: 2 });
    const ai = new AiDirector(w.map, seededRandom(4));
    let pistolShots = 0;
    for (let i = 0; i < 30 * 6; i++) {
      me.hp = 100;
      if (i % 3 === 0) w.setAiInputs(1, ai.think(0.1, w.roster(), w.rows(), []));
      w.step();
      if (bot.body.slot === 1) pistolShots += w.takeEvents().filter((e) => e.k === "shot").length;
      else w.takeEvents();
    }
    expect(pistolShots).toBeGreaterThan(2);
  });

  it("watches the way it was told, and turns only for someone nearby who shoots at it", () => {
    const open = { ...map, heights: new Float32Array(map.heights.length), boxes: [] };
    const w = new World("versus", seededRandom(3), open);
    w.addPlayer(1, "A");
    const [, guard, , , foe] = w.soldiers;
    for (const s of w.soldiers) if (s.id > 1 && s !== foe) s.life = Life.Dead;
    const ai = new AiDirector(w.map, seededRandom(4));
    const east = -Math.PI / 2;
    const run = (seconds: number, each?: (tick: number) => void) => {
      for (let i = 0; i < seconds * 30; i++) {
        guard.hp = foe.hp = 100;
        guard.body.poise = 1;
        // Only the guard thinks. The enemy stands where it is put.
        if (i % 3 === 0) w.setAiInputs(1, ai.think(0.1, w.roster(), w.rows(), w.orderRows(1), [], [], [0]));
        each?.(i);
        w.step();
        ai.hear(w.takeEvents());
      }
    };
    Object.assign(guard.body, { x: 0, y: 0, z: 30 });
    Object.assign(foe.body, { x: 0, y: 0, z: 50 });
    w.placeMark(1, { x: 0, y: 0, z: 26 }, 1, east);
    run(4);
    expect(Math.hypot(guard.body.x, guard.body.z - 26)).toBeLessThan(0.6);
    expect(guard.body.yaw).toBeCloseTo(east, 1);
    // An enemy behind them who holds fire is left alone.
    run(3);
    expect(guard.body.yaw).toBeCloseTo(east, 1);
    const before = guard.body.ammo;
    const shoot = (i: number) => {
      foe.aiInput = still(0, { yaw: 0, buttons: i % 8 < 4 ? Button.Fire : 0 });
      foe.aiInputTick = w.tick;
    };
    run(3, shoot);
    expect(Math.abs(Math.sin(guard.body.yaw))).toBeLessThan(0.3);
    expect(guard.body.ammo).toBeLessThan(before);
    foe.life = Life.Dead;
    w.soldiers[5].life = Life.Active;
    run(7);
    expect(guard.body.yaw).toBeCloseTo(east, 1);
  });

  it("dives into cover that is some way off", () => {
    const wall = { x: 8, y: 0.6, z: 0, hx: 1.5, hy: 0.6, hz: 0.3, kind: "wall" as const };
    const open = { ...map, heights: new Float32Array(map.heights.length), boxes: [wall] };
    const w = new World("versus", seededRandom(3), open);
    w.addPlayer(1, "A");
    const [me, bot] = [w.soldiers[0], w.soldiers[4]];
    for (const s of w.soldiers) if (s !== me && s !== bot) s.life = Life.Dead;
    Object.assign(me.body, { x: 0, y: 0, z: 40 });
    Object.assign(bot.body, { x: 0, y: 0, z: 0, yaw: Math.PI });
    const ai = new AiDirector(w.map, seededRandom(4));
    const dives = new Set<number>();
    for (let i = 0; i < 30 * 8; i++) {
      me.hp = 100;
      if (i % 3 === 0) w.setAiInputs(1, ai.think(0.1, w.roster(), w.rows(), []));
      w.step();
      ai.hear(w.takeEvents());
      dives.add(bot.body.dive);
    }
    expect(dives.has(Dive.Roll)).toBe(true);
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
    vi.spyOn(w as unknown as { checkRoundEnd(): void }, "checkRoundEnd").mockReturnValue();
    let leaned = 0;
    let ducked = 0;
    for (let i = 0; i < 900; i++) {
      // Not even a hit to the head ends this.
      Object.assign(me, { hp: 1000, life: Life.Active });
      if (i % 3 === 0) w.setAiInputs(1, ai.think(0.1, w.roster(), w.rows(), w.orderRows(1)));
      w.step();
      const fired = w.takeEvents().some((e) => e.k === "shot" && e.id === bot.id);
      if (fired && Math.abs(bot.body.lean) > 0.7) leaned++;
      if (bot.body.cover !== 0 && Math.abs(bot.body.lean) < 0.1) ducked++;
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
