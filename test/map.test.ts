import { describe, expect, it } from "vitest";
import { STANDARD } from "../shared/loadout";
import { ITEM_KINDS, isBuilding, ITEMS, type MapItem, usualItem } from "../shared/items";
import { SITE_USES, terrainHeight, waterDepth } from "../shared/map";
import { buildMap, mapProblems } from "../shared/map-build";
import { type MapFile, MAX_ITEMS, parseMapFile, WHITE } from "../shared/map-file";
import { dab, reframe, reframeLevels } from "../client/editor/brush";
import { BUILT_IN, BUILT_IN_IDS } from "../shared/maps";
import { sketch } from "../shared/maps/sketch";
import { distance2d, seededRandom } from "../shared/math";
import { ALERT } from "../shared/awareness";
import { KIT_KINDS } from "../shared/kits";
import { STEALTH } from "../shared/stealth";
import { splitMix, SURFACES } from "../shared/surface";
import { VEHICLE_KINDS } from "../shared/vehicle";
import { AiDirector } from "../shared/ai";
import { Scenery } from "../shared/scenery";
import { createBody, type Input, Stance, stepBody } from "../shared/soldier";
import { World } from "../shared/world";

const plain = (more: Partial<MapFile> = {}): MapFile => ({
  ...sketch({
    name: "Test", biome: "forest", hour: 12, size: 120, relief: 20, water: null, height: () => 5,
    zones: [{ x: 0, z: 0, radius: 10, count: 3 }],
    spawns: [{ x: 0, z: 40, yaw: 0 }, { x: 0, z: -40, yaw: 3 }],
    vehicles: [],
  }),
  ...more,
});
const parsed = (v: unknown) => {
  const r = parseMapFile(v);
  if ("error" in r) throw new Error(r.error);
  return r.file;
};
/** Everything a fresh map should already be holding up. */
const loose = (s: Scenery) => s.pieces.flatMap((p) => s.unsupported(p.id));

describe("built-in maps", () => {
  it.each(BUILT_IN_IDS)("%s is a valid file with no problems", (id) => {
    const file = BUILT_IN[id]();
    expect(parsed(JSON.parse(JSON.stringify(file)))).toEqual(file);
    expect(mapProblems(file)).toEqual([]);
    const map = buildMap(file);
    expect(loose(new Scenery(map))).toEqual([]);
  });

  it.each(BUILT_IN_IDS)("AI fights across %s in co-op and versus", (id) => {
    for (const mode of ["coop", "versus"] as const) {
      const map = buildMap(BUILT_IN[id]());
      const w = new World(mode, seededRandom(3), map);
      w.addPlayer(1, "A");
      const ai = new AiDirector(w.map, seededRandom(4));
      w.scenery.listen((area) => ai.mapChanged(area));
      // Nobody steers the player's soldier, so walk them at the enemy and let the squad follow.
      const goal = mode === "coop" ? map.zones[0] : map.spawns[1];
      let hits = 0;
      const mine = w.players.get(1)!.soldier!;
      w.soldiers[mine].controller = 0;
      w.setOrder(1, "hold", null);
      w.placeMark(1, { x: goal.x, y: terrainHeight(map, goal.x, goal.z), z: goal.z }, null);
      for (let i = 0; i < 90 * 30 && hits < 5 && w.phase === "playing"; i++) {
        if (i % 3 === 0) w.setAiInputs(1, ai.think(0.1, w.roster(), w.rows(), w.orderRows(1), w.fleet.rows(), [], undefined, w.awareness.rows(), [], [], [], w.jobRows()));
        w.step();
        const e = w.takeEvents();
        ai.hear(e);
        hits += e.filter((x) => x.k === "hit").length;
      }
      expect(hits, mode).toBeGreaterThanOrEqual(5);
    }
  });
});

describe("the debug map", () => {
  const file = BUILT_IN.debug();
  it("has one of everything that can be placed", () => {
    expect(new Set(file.items.map((i) => i.kind))).toEqual(new Set(ITEM_KINDS));
    expect(new Set(file.items.flatMap((i) => i.kit ?? []))).toEqual(new Set(KIT_KINDS));
    expect(new Set(file.vehicles.map((v) => v.kind))).toEqual(new Set(VEHICLE_KINDS));
    expect(new Set(file.sites.map((s) => s.use))).toEqual(new Set(SITE_USES));
    const map = buildMap(file);
    const painted = new Set(Array.from(map.ground!, (v) => splitMix(v).over));
    expect(painted.size - 1).toBe(SURFACES.length);
  });

  it("keeps every enemy out of earshot of its stations", () => {
    const enemies = [...file.zones, ...file.guards, ...file.vehicles.filter((v) => v.crew), ...file.routes.flatMap((r) => r.points)];
    const near = (o: { x: number; z: number }) => Math.min(...enemies.map((e) => distance2d(e, o) - ("radius" in e ? e.radius : 0)));
    for (const drum of file.items.filter((i) => i.kind === "barrel" && i.z > 0)) expect(near(drum), JSON.stringify(drum)).toBeGreaterThan(STEALTH.explosion);
    // From behind the sandbags of the shooting range.
    expect(near({ x: 0, z: 97 })).toBeGreaterThan(ALERT.hearing);
  });
});

describe("map files", () => {
  it("rejects anything malformed", () => {
    const good = plain();
    const item = usualItem("crate", 5, 5);
    const bad: [string, unknown][] = [
      ["null", null],
      ["array", []],
      ["version", { ...good, v: 2 }],
      ["blank name", { ...good, name: " <> " }],
      ["biome", { ...good, biome: "__proto__" }],
      ["size", { ...good, size: 1e6 }],
      ["short heights", { ...good, heights: good.heights.slice(4) }],
      ["heights that aren't base64", { ...good, heights: "!".repeat(good.heights.length) }],
      ["hour", { ...good, hour: 25 }],
      ["water", { ...good, water: "3" }],
      ["one spawn", { ...good, spawns: [good.spawns[0]] }],
      ["item kind", { ...good, items: [{ ...item, kind: "constructor" }] }],
      ["item size", { ...good, items: [{ ...item, w: 400 }] }],
      ["item place", { ...good, items: [{ ...item, x: 61 }] }],
      ["half a storey", { ...good, items: [{ ...usualItem("block", 0, 0), h: 2.5 }] }],
      ["too many items", { ...good, items: Array(MAX_ITEMS[120] + 1).fill(item) }],
      ["zone count", { ...good, zones: [{ x: 0, z: 0, radius: 5, count: 1.5 }] }],
      ["vehicle", { ...good, vehicles: [{ kind: "tank", x: 0, z: 0, yaw: 0, team: 0 }] }],
    ];
    for (const [what, file] of bad) expect(parseMapFile(file), what).toHaveProperty("error");
  });

  it("drops unknown fields and markup in names", () => {
    const file = parsed({ ...plain(), name: "<b>My  map</b>", extra: 1, items: [{ ...usualItem("crate", 1, 1), evil: 1 }] });
    expect(file.name).toBe("bMy mapb");
    expect(file).not.toHaveProperty("extra");
    expect(file.items[0]).not.toHaveProperty("evil");
  });

  it("explains why a map can't be played", () => {
    const with_ = (more: Partial<MapFile>) => mapProblems(plain(more)).join("; ");
    expect(with_({})).toBe("");
    expect(with_({ zones: [] })).toMatch(/at least one enemy/);
    expect(with_({ zones: [{ x: 0, z: 0, radius: 9, count: 16 }, { x: 0, z: 9, radius: 9, count: 16 }] })).toMatch(/32 enemies/);
    expect(with_({ items: [usualItem("rock", 0.5, 40)] })).toMatch(/team 1 start is blocked/);
    expect(with_({ spawns: [{ x: 0, z: 58, yaw: 0 }, { x: 0, z: -40, yaw: 0 }] })).toMatch(/too close to the edge/);
    expect(with_({ water: 6 })).toMatch(/deep water/);
    const pond = sketch({ ...plain(), water: 5, height: (x) => (x > 20 ? 4 : 6) });
    expect(mapProblems({ ...pond, items: [{ ...usualItem("supply", 30, 0) }] })).toEqual(["Supply crate 1 is in deep water"]);
    const moat = sketch({ ...plain(), water: 5, height: (_x, z) => (Math.abs(z + 20) < 5 ? 2 : 6) });
    expect(mapProblems(moat).join()).toMatch(/team 2 start can't be reached/);
  });

  it("refuses walls piled up to stall the server, quickly", () => {
    const items: MapItem[] = Array.from({ length: MAX_ITEMS[120] }, () => ({ ...usualItem("block", 0, 0), w: 22, d: 18, h: 4 }));
    const walls: MapItem[] = Array.from({ length: MAX_ITEMS[120] }, () => ({ ...usualItem("wall", 0, 0), w: 40, h: 4 }));
    for (const pile of [items, walls]) {
      const start = performance.now();
      expect(mapProblems(plain({ items: pile }))[0]).toMatch(/too many/);
      expect(performance.now() - start).toBeLessThan(1500);
    }
  });
});

describe("buildings", () => {
  it("stand up at every size, on a slope", () => {
    const slope = sketch({ ...plain(), height: (x) => 8 + x * 0.12 });
    for (const kind of ITEM_KINDS.filter(isBuilding)) {
      const { w, d, h } = ITEMS[kind];
      for (const pw of w) for (const pd of d) for (const ph of h) for (const turn of [0, 1] as const) {
        const scenery = new Scenery(buildMap({ ...slope, items: [{ kind, x: 3, z: 4, turn, w: pw, d: pd, h: ph }] }));
        expect(loose(scenery), `${kind} ${pw}×${pd}×${ph} turn ${turn}`).toEqual([]);
      }
    }
  });

  it("have panes of glass and a roof, whatever their walls are made of", () => {
    for (const kind of ITEM_KINDS.filter(isBuilding)) {
      const { boxes } = buildMap(plain({ items: [usualItem(kind, 0, 0)] }));
      expect(boxes.filter((b) => b.kind === "glass").map((b) => b.look)).not.toHaveLength(0);
      expect(boxes.every((b) => b.kind !== "glass" || b.look === undefined)).toBe(true);
      expect(boxes.every((b) => b.kind !== "roof" || b.look !== "timber")).toBe(true);
    }
  });

  it("have a doorway on the side they are turned to", () => {
    for (const kind of ["house", "block"] as const) {
      for (const turn of [0, 1, 2, 3] as const) {
        const map = buildMap(plain({ items: [usualItem(kind, 0, 0, turn)] }));
        const [dx, dz] = [[0, 1], [1, 0], [0, -1], [-1, 0]][turn];
        const b = createBody(STANDARD.assault, dx * 14, 5, dz * 14, 0);
        const walk: Input = { seq: 0, mx: -dx, mz: dz, yaw: 0, pitch: 0, buttons: 0, stance: Stance.Stand };
        for (let i = 0; i < 100; i++) stepBody(map, b, STANDARD.assault, walk);
        expect(Math.hypot(b.x, b.z), `${kind} turn ${turn}`).toBeLessThan(3);
      }
    }
  });
});

describe("water", () => {
  const map = buildMap(sketch({ ...plain(), water: 5, height: (x) => 6 - Math.max(0, x) * 0.1 }));
  const walk = (stance: 0 | 1 | 2 = Stance.Stand): Input => ({ seq: 0, mx: 1, mz: 0, yaw: 0, pitch: 0, buttons: 0, stance });
  it("slows soldiers and stops them before it gets too deep", () => {
    const b = createBody(STANDARD.assault, 0, 6, 0, 0);
    for (let i = 0; i < 30 * 30; i++) stepBody(map, b, STANDARD.assault, walk());
    expect(waterDepth(map, b.x, b.z)).toBeGreaterThan(1);
    expect(waterDepth(map, b.x, b.z)).toBeLessThanOrEqual(1.2);
    stepBody(map, b, STANDARD.assault, walk(Stance.Prone));
    expect(b.stance).toBe(Stance.Crouch);
  });
});

it("makes AI see less at night", () => {
  const at = (hour: number) => buildMap(plain({ hour })).sight;
  expect(at(0)).toBeLessThan(at(12) * 0.6);
});

describe("terrain brushes", () => {
  const n = 21;
  const grey = () => new Uint16Array(n * n).fill(30000);
  const stroke = { x: 10, z: 10, radius: 5, amount: 0.1, target: 0 };
  it("change only what is under them and stay within black and white", () => {
    for (const [brush, goes] of [["raise", 1], ["lower", -1]] as const) {
      const map = grey();
      for (let i = 0; i < 30; i++) dab(map, n, { ...stroke, brush });
      expect(map[10 * n + 10]).toBe(goes > 0 ? WHITE : 0);
      expect(Math.sign(map[10 * n + 13] - 30000)).toBe(goes);
      expect(map[10 * n + 16]).toBe(30000);
    }
  });

  it("smooth out a spike and level to a target, also at the corner", () => {
    const map = grey();
    map[10 * n + 10] = WHITE;
    for (let i = 0; i < 20; i++) dab(map, n, { ...stroke, brush: "smooth" });
    expect(map[10 * n + 10]).toBeLessThan(33000);
    for (let i = 0; i < 40; i++) dab(map, n, { ...stroke, x: 0, z: 0, brush: "level", target: 500 });
    expect(map[0]).toBeLessThan(600);
  });

  it("keep the ground in place when the map is resized, and level out new land", () => {
    const ramp = Uint16Array.from({ length: 61 * 61 }, (_, i) => (i % 61) * 1000);
    const big = reframeLevels(ramp, 61, 121, 20);
    const row = 60 * 121;
    expect([30, 60, 90].map((x) => big[row + x])).toEqual([0, 30000, 60000]);
    expect([big[row], big[row + 120], big[0]]).toEqual([30000, 30000, 30000]);
    expect([...reframe(big, 121, 61)]).toEqual([...ramp]);
  });
});
