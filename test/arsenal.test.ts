import { describe, expect, it } from "vitest";
import { AiDirector } from "../shared/ai";
import { usualItem } from "../shared/items";
import { gunMuzzle, KIT_KINDS, KITS, type KitKind, lob, lobAim, lobTarget, stepShell } from "../shared/kits";
import { terrainHeight } from "../shared/map";
import { buildMap, mapProblems } from "../shared/map-build";
import { parseMapFile } from "../shared/map-file";
import { BUILT_IN, BUILT_IN_IDS } from "../shared/maps";
import { sketch } from "../shared/maps/sketch";
import { aimAngles, distance2d, seededRandom } from "../shared/math";
import type { GameEvent } from "../shared/protocol";
import { Button, type Input, Life, RIDER_CAMERA_RISE, sightOrigin, Stance } from "../shared/soldier";
import { World } from "../shared/world";

const file = (kit: KitKind = "turret") => ({
  ...sketch({
    name: "Test", biome: "desert", hour: 12, size: 180, relief: 20, water: null, height: () => 5,
    zones: [{ x: 0, z: -60, radius: 3, count: 1 }],
    spawns: [{ x: 0, z: 40, yaw: 0 }, { x: 0, z: -80, yaw: 3.1 }],
    vehicles: [{ kind: "jeep", x: 30, z: 40, yaw: 0, team: 0 }],
  }),
  items: [{ ...usualItem("supply", 0, 10), kit }],
});

/** One player standing south of the crate, facing north, with everyone else out of the way. */
function setup(kit: KitKind = "turret", mode: "coop" | "versus" = "coop") {
  const w = new World(mode, seededRandom(5), buildMap(file(kit)));
  w.addPlayer(1, "A");
  const me = w.soldiers[w.players.get(1)!.soldier!];
  for (const s of w.soldiers) if (s !== me && s.team === 0) Object.assign(s.body, { x: -60 + s.id * 2, z: 60 });
  Object.assign(me.body, { x: 0, z: 11.2 });
  let seq = 0;
  const events: GameEvent[] = [];
  const act = (more: Partial<Input> = {}, ticks = 1) => {
    for (let i = 0; i < ticks; i++) {
      w.queueInput(1, { seq: ++seq, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0, stance: Stance.Stand, ...more }, w.tick);
      w.step();
      events.push(...w.takeEvents());
    }
  };
  const press = (more: Partial<Input> = {}) => {
    act({ ...more, buttons: Button.Ride | Button.Use });
    act(more);
  };
  /** Take a kit, walk to open ground and set it up, which also mans it. */
  const mount = () => {
    press();
    Object.assign(me.body, { x: 5, z: 0 });
    press();
    return w.arsenal.gunOf(me.id)!;
  };
  return { w, me, act, press, mount, events };
}

describe("supply crates", () => {
  it("hands out kits until it is empty, and a restock fills it", () => {
    const { w, me, press } = setup();
    press();
    expect(w.arms()).toMatchObject({ stock: [1], loads: [[me.id, 0, KITS.turret.rounds]] });
    expect(me.body.load).toBe(1);
    // The crate itself is in the way, so there is no room to set up here.
    press();
    expect(w.arms().guns).toEqual([]);
    expect(w.arms().stock).toEqual([1]);
    w.arsenal.restock();
    expect(w.arms().stock).toEqual([2]);
  });

  it("slows carriers to a run, and gets the kit back when they die", () => {
    const { w, me, act, press } = setup();
    press();
    Object.assign(me.body, { x: 20, z: 30 });
    act({ mz: 1, buttons: Button.Sprint }, 60);
    expect(30 - me.body.z).toBeLessThan(2 * 4.3);
    me.life = Life.Dead;
    act();
    expect(w.arms()).toMatchObject({ stock: [2], loads: [] });
  });

  it("is checked in map files, and older maps without crates still load", () => {
    const result = (v: unknown) => parseMapFile(JSON.parse(JSON.stringify(v)));
    expect(result(file("mortar"))).toEqual({ file: file("mortar") });
    expect(mapProblems(file())).toEqual([]);
    for (const kit of [undefined, "nuke", "__proto__"]) {
      expect(result({ ...file(), items: [{ ...usualItem("supply", 0, 10), kit }] })).toEqual({ error: "Bad supply crate" });
    }
    const many = { ...file(), items: Array.from({ length: 9 }, (_, i) => usualItem("supply", i * 4 - 16, 0)) };
    expect(mapProblems(many)).toEqual(["There are 9 supply crates. The limit is 8"]);
    expect(result({ ...file(), items: [] })).toHaveProperty("file");
  });

  it.each(BUILT_IN_IDS)("stands in enemy areas on %s, clear of other objects", (id) => {
    const map = buildMap(BUILT_IN[id]());
    expect(map.crates.length).toBeGreaterThanOrEqual(3);
    for (const c of map.crates) {
      // The debug map also has one of each by the start, to try them in peace.
      if (id !== "debug") expect(map.zones.some((z) => distance2d(z, c) < z.radius + 4), JSON.stringify(c)).toBe(true);
      const touching = map.boxes.filter((b) => b.kind !== "supply" && Math.abs(b.x - c.x) < b.hx + 1.2 && Math.abs(b.z - c.z) < b.hz + 1.2);
      expect(touching, JSON.stringify(c)).toEqual([]);
    }
  });
});

describe("mounted guns", () => {
  it("fires from the gun within its arc, then packs up with the rounds that are left", () => {
    const { w, me, act, mount, events } = setup();
    const gun = mount();
    expect(gun).toMatchObject({ kind: "turret", gunner: me.id, team: 0 });
    act({ yaw: 3, buttons: Button.Fire }, 60);
    expect(me.body.yaw).toBeCloseTo(KITS.turret.arc);
    expect(distance2d(me.body, gun)).toBeCloseTo(KITS.turret.stand);
    const shots = events.filter((e) => e.k === "shot");
    expect(shots.length).toBeGreaterThan(8);
    expect(shots.every((e) => e.mounted)).toBe(true);
    expect(gun.rounds).toBe(KITS.turret.rounds - shots.length);
    const ammo = me.body.ammo;
    act({ buttons: Button.Reload }, 60);
    expect(w.arms()).toMatchObject({ guns: [], loads: [[me.id, 0, gun.rounds]] });
    expect(me.body.ammo).toBe(ammo);
  });

  it("hits what the reticle covers", () => {
    const { w, me, act, mount } = setup();
    const foe = w.soldiers.find((s) => s.team === 1)!;
    const gun = mount();
    Object.assign(foe.body, { x: gun.x, z: gun.z - 40 });
    // Aiming moves the gunner around the gun, so settle on it step by step.
    const aim = () => aimAngles(sightOrigin(w.map, me.body, 1, RIDER_CAMERA_RISE), { ...foe.body, y: foe.body.y + 1.2 });
    for (let i = 0; i < 30; i++) act(aim());
    act({ ...aim(), buttons: Button.Fire }, 20);
    expect(foe.hp).toBeLessThan(60);
  });

  it("shields the gunner from the front until it is shot to pieces", () => {
    const { w, me, mount } = setup();
    const gun = mount();
    const from = { x: gun.x, y: gun.y + 1.3, z: gun.z - 10 };
    const ahead = { x: 0, y: 0, z: 1 };
    expect(w.arsenal.raycast(from, ahead, 100, 1)?.t).toBeCloseTo(9.8, 1);
    expect(w.arsenal.raycast(from, ahead, 100, 0)).toBeNull();
    expect(w.arsenal.raycast({ ...from, y: gun.y + 1.66 }, ahead, 100, 1)).toBeNull();
    w.arsenal.hurt(gun, 1000);
    expect(w.arsenal.gunOf(me.id)).toBeNull();
    expect(w.arms().guns).toEqual([]);
  });

  it("lets go when the gunner leaves, falls or goes down, and the other side can take it", () => {
    const { w, me, act, press, mount } = setup();
    const gun = mount();
    press();
    expect(gun.gunner).toBeNull();
    const foe = w.soldiers.find((s) => s.team === 1)!;
    Object.assign(foe.body, { x: gun.x, y: gun.y, z: gun.z + 1 });
    w.arsenal.use(foe);
    expect(gun).toMatchObject({ gunner: foe.id, team: 1 });
    press();
    expect(gun.gunner).toBe(foe.id);
    foe.body.knock = 2;
    act();
    expect(gun.gunner).toBeNull();
    press();
    expect(gun.gunner).toBe(me.id);
  });

  it("doesn't tell the other side who mans a gun they can't see", () => {
    const { w, me, mount } = setup("turret", "versus");
    mount();
    w.soldiers.filter((s) => s.team === 1).forEach((s) => (s.life = Life.Dead));
    expect(w.arms(0).guns[0][10]).toBe(me.id);
    expect(w.arms(1).guns[0][10]).toBeNull();
  });

  it("is destroyed by explosions and by vehicles driving into it", () => {
    const { w, me, act, mount, press } = setup();
    const gun = mount();
    press();
    Object.assign(me.body, { x: -30, z: 0 });
    w.explode({ x: gun.x + 1, y: gun.y, z: gun.z }, me);
    expect(w.arsenal.guns).toEqual([]);
    Object.assign(me.body, { x: 0, z: 11.2 });
    const again = mount();
    press();
    Object.assign(me.body, { x: -30, z: 0 });
    Object.assign(w.fleet.vehicles[0].state, { x: again.x, z: again.z + 6, v: { x: 0, y: 0, z: -9 } });
    w.fleet.vehicles[0].rest = 0;
    act({}, 30);
    expect(w.arsenal.guns).toEqual([]);
  });
});

describe("mortar", () => {
  it("drops shells where it is aimed, over walls, at any distance", () => {
    const map = buildMap({ ...file(), items: [{ ...usualItem("wall", 0, -4), h: 4 }] });
    const e = { kind: "mortar" as const, x: 0, y: 5, z: 0, yaw: 0 };
    for (const range of [20, 50, 80]) {
      const want = { x: 6, z: -range };
      const aim = lobAim(e, want)!;
      const to = lobTarget(map, e, aim.yaw, aim.pitch);
      expect(distance2d(to, want)).toBeLessThan(0.1);
      const shell = lob(gunMuzzle(e, aim.yaw, aim.pitch), to);
      let at = null;
      for (let i = 0; i < 400 && !at; i++) at = stepShell(map, shell);
      expect(distance2d(at!, want)).toBeLessThan(1);
    }
    expect(lobAim(e, { x: 0, z: -5 })).toBeNull();
    expect(lobAim(e, { x: 0, z: 50 })).toBeNull();
  });

  it("explodes with a crater and can't fire faster by climbing off and on", () => {
    const { w, act, press, mount, events } = setup("mortar");
    const gun = mount();
    act({ buttons: Button.Fire }, 40);
    press();
    press();
    act({ buttons: Button.Fire }, 20);
    expect(gun.rounds).toBe(KITS.mortar.rounds - 1);
    act({}, 240);
    const blast = events.find((e) => e.k === "blast")!;
    const range = (KITS.mortar.fires.lob!.range[0] + KITS.mortar.fires.lob!.range[1]) / 2;
    expect(distance2d(blast.at, { x: gun.x, z: gun.z - range })).toBeLessThan(3);
    expect(terrainHeight(w.map, blast.at.x, blast.at.z)).toBeLessThan(4.9);
  });
});

describe("AI", () => {
  /** Leave a gun behind the player, with one enemy ahead and one AI teammate beside it. */
  function battle(kit: KitKind, distance: number, order: "follow" | "hold") {
    const t = setup(kit);
    const { w, me, press, mount } = t;
    const gun = mount();
    press();
    const mate = w.soldiers.find((s) => s.team === 0 && s !== me)!;
    const foe = w.soldiers.find((s) => s.team === 1)!;
    foe.zone = { x: gun.x, z: gun.z - distance, radius: 2 };
    Object.assign(mate.body, { x: gun.x + 3, z: gun.z + 3, yaw: 0 });
    Object.assign(me.body, { x: gun.x + 5, z: gun.z + 5 });
    Object.assign(foe.body, { x: gun.x, z: gun.z - distance, yaw: Math.PI });
    w.setOrder(1, order, null);
    const ai = new AiDirector(w.map, seededRandom(2));
    const run = (seconds: number, until: () => boolean) => {
      for (let i = 0; i < seconds * 30 && !until(); i++) {
        if (i % 3 === 0) {
          w.setAiInputs(1, ai.think(0.1, w.roster(), w.rows(), w.orderRows(1), w.fleet.rows(), [], [0], w.awareness.rows(), w.arms().guns, [], [], w.jobRows()));
        }
        t.act();
      }
      return until();
    };
    return { ...t, gun, mate, foe, run };
  }

  it.each(KIT_KINDS)("teammates run to a %s and use it on the enemy", (kit) => {
    const { gun, foe, run, events } = battle(kit, 45, "follow");
    foe.hp = 1e6;
    const used = () => events.some((e) => (e.k === "shot" && e.mounted) || e.k === "launch");
    expect(run(12, used)).toBe(true);
    expect(gun.gunner).not.toBeNull();
  });

  it("keeps a gun manned on hold, and gives it up to a player or when told to follow", () => {
    const { w, me, gun, foe, run, press } = battle("turret", 45, "hold");
    foe.life = Life.Dead;
    w.phase = "playing";
    w.soldiers.push({ ...foe, id: w.soldiers.length, life: Life.Active, body: { ...foe.body, x: 80, z: 80 } });
    expect(run(8, () => gun.gunner !== null)).toBe(true);
    expect(run(8, () => gun.gunner === null)).toBe(false);
    Object.assign(me.body, { x: gun.x + 1, z: gun.z + 1 });
    press();
    expect(gun.gunner).toBe(me.id);
    press();
    expect(run(8, () => gun.gunner !== null)).toBe(true);
    w.setOrder(1, "follow", null);
    expect(run(8, () => gun.gunner === null)).toBe(true);
  });
});
