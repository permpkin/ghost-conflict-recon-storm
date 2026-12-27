import { describe, expect, it } from "vitest";
import { AiDirector } from "../shared/ai";
import { ALERT } from "../shared/awareness";
import type { Outfits } from "../shared/loadout";
import { SQUAD_ROLES, STANDARD } from "../shared/loadout";
import type { Box } from "../shared/map";
import { createDesertMap } from "../shared/maps";
import { angleDelta, headingTo, seededRandom } from "../shared/math";
import { type GameEvent, type Mode, parseClientMessage, TARGET_KINDS } from "../shared/protocol";
import { SILENCER, silencedReach } from "../shared/silencer";
import { Button, Life, Stance } from "../shared/soldier";
import { TARGET } from "../shared/targets";
import { World } from "../shared/world";

const desert = createDesertMap();
const SILENT = Object.fromEntries(SQUAD_ROLES.map((r) => [r, { ...STANDARD[r], silencer: "on" }])) as Outfits;

/** Flat, empty ground. The squad stands around (0, 0), and enemies look north, away from it, unless told otherwise. */
function setup({ foes = [] as { x: number; z: number; yaw?: number }[], silent = true, boxes = [] as Box[], mode = "coop" as Mode } = {}) {
  const map = {
    ...desert, sight: 1, heights: new Float32Array(desert.heights.length), boxes, zones: [], vehicles: [], foliage: [], routes: [], errands: [],
    guards: foes.map((f) => ({ yaw: 0, ...f })),
  };
  const w = new World(mode, seededRandom(3), map);
  w.addPlayer(1, "A", null, false, silent ? SILENT : STANDARD);
  const squad = w.soldiers.filter((s) => s.team === 0);
  squad.forEach((s, i) => Object.assign(s.body, { x: i * 2 - 3, y: 0, z: 0, yaw: 0, stance: Stance.Crouch }));
  const enemies = w.soldiers.filter((s) => s.team === 1);
  const ai = new AiDirector(w.map, seededRandom(7));
  const events: GameEvent[] = [];
  let seq = 0;
  const run = (seconds: number, more = {}, sides: (0 | 1)[] = [0]) => {
    for (let i = 0; i < seconds * 30; i++) {
      if (i % 3 === 0) w.setAiInputs(1, ai.think(0.1, w.roster(), w.rows(), w.orderRows(1), [], [], sides, w.awareness.rows(), [], w.playerList(), [], w.jobRows(), w.postureRows(), w.targetRows(1)));
      w.queueInput(1, { seq: ++seq, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0, stance: Stance.Crouch, ...more }, w.tick);
      w.step();
      const now = w.takeEvents();
      ai.hear(now);
      events.push(...now);
    }
  };
  const row = (id: number) => w.targetRows(1).find((r) => r[0] === id);
  const shots = () => events.filter((e) => e.k === "shot");
  return { w, squad, enemies, run, row, shots, events };
}
const kindOf = (row: readonly unknown[] | undefined) => row && TARGET_KINDS[row[1] as number];

describe("marking enemies", () => {
  it("has a teammate call out whoever they see, once and briefly", () => {
    const { enemies: [foe], run, row } = setup({ foes: [{ x: 0, z: -40 }] });
    run(1);
    expect(kindOf(row(foe.id))).toBe("spotted");
    expect(row(foe.id)![5]).toBeGreaterThan(0);
    run(TARGET.called + 1);
    expect(row(foe.id)).toBeUndefined();
    run(TARGET.again + 2);
    expect(row(foe.id)).toBeUndefined();
  });

  it("follows a monitored enemy in view, and stays where they were lost", () => {
    const wall = { kind: "wall", x: 20, y: 2, z: -20, hx: 12, hy: 4, hz: 0.3 } as Box;
    const { w, enemies: [foe], run, row } = setup({ foes: [{ x: 0, z: -40 }], boxes: [wall] });
    w.markTarget(1, foe.id, "monitor");
    foe.body.x = -4;
    run(1);
    expect(row(foe.id)).toMatchObject({ 6: -4, 9: 0 });
    foe.body.x = 30;
    run(4);
    expect(row(foe.id)![6]).toBe(-4);
    expect(row(foe.id)![9]).toBeGreaterThanOrEqual(3);
    w.markTarget(1, foe.id, null);
    expect(row(foe.id)).toBeUndefined();
  });

  it("forgets the dead, and refuses friends and whoever a versus side can't see", () => {
    const { w, squad, enemies: [foe], run, row } = setup({ foes: [{ x: 0, z: -40 }] });
    w.markTarget(1, squad[1].id, "kill");
    w.markTarget(1, 999, "kill");
    expect(w.targetRows(1)).toEqual([]);
    w.markTarget(1, foe.id, "monitor");
    foe.life = Life.Dead;
    run(0.1);
    expect(row(foe.id)).toBeUndefined();

    const versus = setup({ mode: "versus" });
    versus.w.addPlayer(2, "B", 1);
    const [far] = versus.w.soldiers.filter((s) => s.team === 1);
    versus.w.markTarget(1, far.id, "monitor");
    expect(versus.w.targetRows(1)).toEqual([]);
  });

  it("is only told to the squad it is for", () => {
    const { w, enemies: [foe] } = setup({ foes: [{ x: 0, z: -40 }] });
    w.addPlayer(2, "B");
    w.addPlayer(3, "C", null, true);
    w.markTarget(2, foe.id, "monitor");
    expect(w.targetRows(2)).toHaveLength(1);
    expect(w.targetRows(3)).toHaveLength(0);
  });

  it("reads its messages, and refuses broken ones", () => {
    const read = (m: object) => parseClientMessage(JSON.stringify(m));
    for (const m of [{ t: "target", on: 5, as: "kill", among: [1, 2] }, { t: "target", on: 5, as: null, among: null }, { t: "go" }]) expect(read(m)).toEqual(m);
    for (const m of [{ as: "eat" }, { on: -1 }, { among: [0.5] }, { among: 3 }, { among: Array(17).fill(1) }]) {
      expect(read({ t: "target", on: 5, as: "kill", among: null, ...m })).toBeNull();
    }
  });
});

describe("kill on command", () => {
  const three = [{ x: -10, z: -32 }, { x: 0, z: -36 }, { x: 10, z: -32 }];

  it("gives each target to a different teammate, who aims and waits for the go code", () => {
    const { w, enemies, run, row, shots } = setup({ foes: three });
    for (const foe of enemies) w.markTarget(1, foe.id, "kill");
    const shooters = enemies.map((foe) => row(foe.id)![11][0]);
    expect(new Set(shooters).size).toBe(3);
    run(5);
    expect(shots()).toEqual([]);
    enemies.forEach((foe, i) => {
      const { body } = w.soldiers[shooters[i]];
      expect(Math.abs(angleDelta(body.yaw, headingTo(body, foe.body)))).toBeLessThan(0.03);
      expect(body.buttons & Button.Aim).toBeTruthy();
    });
    w.giveGoCode(1);
    // Silenced, and still one shot to the head is enough.
    run(2.5);
    expect(enemies.map((e) => e.life)).toEqual([Life.Dead, Life.Dead, Life.Dead]);
    expect(w.targetRows(1)).toEqual([]);
  });

  it("goes round something in the way after the go code, but not before", () => {
    const wall = { kind: "wall", x: 0, y: 2, z: -12, hx: 8, hy: 3, hz: 0.3 } as Box;
    const { w, squad, enemies: [foe], run } = setup({ foes: [{ x: 0, z: -30 }], boxes: [wall] });
    w.markTarget(1, foe.id, "kill", [squad[2].id]);
    const start = { ...squad[2].body };
    run(4);
    expect(Math.hypot(squad[2].body.x - start.x, squad[2].body.z - start.z)).toBeLessThan(6);
    w.giveGoCode(1);
    run(14);
    expect(foe.life).toBe(Life.Dead);
  });

  it("keeps the others from shooting a marked enemy, until there is a fight", () => {
    const near = { x: 0, z: -20 };
    const stand = { stance: Stance.Stand };
    const open = setup({ foes: [near] });
    open.run(4, stand);
    expect(open.shots().length).toBeGreaterThan(0);

    const { w, enemies: [foe], run, shots } = setup({ foes: [near], silent: false });
    w.markTarget(1, foe.id, "monitor");
    run(4, stand);
    expect(shots()).toEqual([]);
    run(0.2, { ...stand, yaw: 1.5, buttons: Button.Fire });
    run(3, stand);
    expect(foe.life).toBe(Life.Dead);
  });

  it("hands one teammate several targets when nobody else is free", () => {
    const { w, squad, enemies, run, row } = setup({ foes: three });
    for (const foe of enemies) w.markTarget(1, foe.id, "kill", [squad[3].id]);
    for (const foe of enemies) expect(row(foe.id)![11]).toEqual([squad[3].id]);
    w.giveGoCode(1);
    run(8);
    expect(enemies.every((e) => e.life === Life.Dead)).toBe(true);
  });
});

describe("silencers", () => {
  /** One burst into the ground or a target, by the player, who looks north. */
  const fire = (silent: boolean, foes: { x: number; z: number }[]) => {
    const s = setup({ foes, silent });
    for (const mate of s.squad.slice(1)) mate.life = Life.Dead;
    Object.assign(s.squad[0].body, { x: 0, z: 0 });
    s.run(0.1, { buttons: Button.Fire | Button.Aim, yaw: Math.PI }, []);
    s.run(0.2, { yaw: Math.PI }, []);
    return s;
  };

  it("carry 15 to 30 m, further for bigger rounds", () => {
    expect([silencedReach("9mm"), silencedReach("50")]).toEqual([15, 30]);
    expect(silencedReach("9mm")).toBeLessThan(silencedReach("5.56"));
    expect(silencedReach("5.56")).toBeLessThan(silencedReach("50"));
    expect(silencedReach("50")).toBeLessThan(ALERT.hearing);
    const foes = [{ x: 0, z: -10 }, { x: 0, z: -30 }];
    const heard = (silent: boolean) => fire(silent, foes).w.awareness.rows().length;
    expect(heard(false)).toBe(2);
    expect(heard(true)).toBe(1);
  });

  it("don't give a hiding soldier away", () => {
    const [loud, quiet] = [fire(false, []), fire(true, [])];
    expect(loud.squad[0].flashedAt).toBeGreaterThan(0);
    expect(quiet.squad[0].flashedAt).toBe(-Infinity);
    expect(quiet.shots()[0]).toMatchObject({ quiet: silencedReach("5.56") });
  });

  it("send whoever is beside the impact to look there, not at the shooter", () => {
    const { w, enemies: [foe] } = setup({ foes: [{ x: 0, z: -60 }] });
    w.step();
    w.awareness.heardSilenced(0, { x: 0, y: 1, z: 0 }, 14, { x: 2, z: -60 }, null);
    const [row] = w.awareness.rows();
    expect(row[0]).toBe(foe.id);
    expect(Math.hypot(row[1] - 2, row[2] + 60)).toBeLessThan(1);
    expect(row[4]).toBe(0);
    w.awareness.heardSilenced(0, { x: 0, y: 1, z: 0 }, 14, { x: 0, z: -60 }, foe.id);
    // Hit out of nowhere, they are confused at first.
    expect(w.awareness.rows()[0][4]).toBe(3);
    expect(w.awareness.rows()[0][2]).toBeGreaterThan(-60 * SILENCER.error - 1);
  });

  it("go on and off during a fight, without filling the gun", () => {
    const { w, squad: [me] } = fire(false, []);
    const { ammo } = me.body;
    expect(ammo).toBeLessThan(30);
    w.takeRecruits();
    expect(w.chooseOutfits(1, SILENT)).toBe(true);
    expect(me.outfit.silencer).toBe("on");
    expect(me.body.ammo).toBe(ammo);
    expect(me.body.swap).toBeGreaterThan(0);
    expect(w.takeRecruits().map((r) => r.id)).toContain(me.id);
  });
});
