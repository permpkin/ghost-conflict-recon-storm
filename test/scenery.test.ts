import { describe, expect, it } from "vitest";
import { crossing } from "../client/leaves";
import { DirectionalLight, Vector3 } from "three";
import { moveSun } from "../client/scene";
import { BULLET } from "../client/scenery-view";
import { TreeSway } from "../client/sway";
import { STANDARD } from "../shared/loadout";
import { AiDirector } from "../shared/ai";
import { coverFor } from "../shared/cover";
import { MAX_DIG } from "../shared/ground";
import { type BoxKind, hasLineOfSight, MAX_WADE, panesBetween, raycastWorld, terrainHeight, waterDepth } from "../shared/map";
import { createDesertMap } from "../shared/maps";
import { aimAngles, seededRandom, type Vec3 } from "../shared/math";
import { NavGrid } from "../shared/nav";
import type { GameEvent } from "../shared/protocol";
import { type Break, cellBox, gapTo, type Piece, Scenery } from "../shared/scenery";
import { Button, createBody, type Input, Life, sightOrigin, Stance } from "../shared/soldier";
import { World } from "../shared/world";

const EAST: Vec3 = { x: 1, y: 0, z: 0 };
const NORTH: Vec3 = { x: 0, y: 0, z: -1 };
const fresh = () => new Scenery(createDesertMap());
const find = (s: Scenery, kind: BoxKind, x?: number, z?: number): Piece =>
  s.pieces.find((p) => p.whole.kind === kind && (x === undefined || (p.whole.x === x && p.whole.z === z)))!;
const left = (p: Piece) => p.broken.filter((b) => b === 0).length;

/** Fire rifle rounds along `dir` until `done`, following whatever is in the way. */
function fire(s: Scenery, from: Vec3, dir: Vec3, damage: number, rounds: number): Break[] {
  const out: Break[] = [];
  for (let i = 0; i < rounds; i++) {
    const hit = raycastWorld(s.map, from, dir, 6);
    if (!hit?.box) break;
    out.push(...s.hit(hit.box, { x: from.x + dir.x * hit.t, y: from.y + dir.y * hit.t, z: from.z + dir.z * hit.t }, dir, damage));
  }
  return out;
}

describe("breaking scenery", () => {
  it("starts with everything standing on its own", () => {
    const s = fresh();
    for (const p of s.pieces) expect(s.unsupported(p.id)).toEqual([]);
  });

  it("opens a hole in a brick wall that sight and bullets pass through", () => {
    const s = fresh();
    const wall = find(s, "brick", 10, 50).whole;
    const from = { x: 10.2, y: wall.y, z: 52 };
    const to = { ...from, z: 48 };
    expect(hasLineOfSight(s.map, from, to)).toBe(false);
    const breaks = fire(s, from, NORTH, 34, 30);
    expect(breaks[0].cells).toHaveLength(1);
    expect(hasLineOfSight(s.map, from, to)).toBe(true);
    expect(hasLineOfSight(s.map, { ...from, x: 12 }, { ...to, x: 12 })).toBe(false);
  });

  it("drops the part of a wall that nothing holds up", () => {
    const s = fresh();
    const p = find(s, "brick", -5, -9);
    const { x, z, hx, y, hy } = p.whole;
    let fell = 0;
    for (let at = x - hx + 0.1; at < x + hx; at += 0.25) {
      for (const b of fire(s, { x: at, y: y - hy + 0.38, z: z + 0.3 }, NORTH, 200, 1)) fell += b.fell.length;
    }
    expect(fell).toBeGreaterThan(10);
    expect(left(p)).toBe(0);
  });

  it("brings a roof down once its walls are gone", () => {
    const s = fresh();
    const roof = s.pieces.find((p) => p.whole.kind === "roof" && p.whole.x === 9 && p.whole.z === -11)!;
    const { x, y, z } = roof.whole;
    for (const dx of [-4, 0, 4]) for (const dz of [-3.5, 0, 3.5]) s.blast({ x: x + dx, y: y - 2, z: z + dz }, 6, 1500);
    expect(left(roof)).toBe(0);
  });

  it("cuts a tree where it was hit and leaves the stump", () => {
    const s = fresh();
    const tree = find(s, "trunk");
    const { x, y, z, hy } = tree.whole;
    const ground = y - hy;
    const [b] = fire(s, { x: x - 2, y: ground + 1.7, z }, EAST, 34, 40);
    expect(b.cells).toHaveLength(1);
    expect(b.fell).toHaveLength(tree.ny - 1 - b.cells[0]);
    expect(b.push.x).toBeGreaterThan(0);
    const stump = tree.boxes[0];
    expect(stump.y + stump.hy).toBeGreaterThan(ground + 1.2);
    expect(stump.y + stump.hy).toBeLessThan(ground + 1.8);
    const low = fresh();
    const other = find(low, "trunk");
    const cut = low.blast({ x: x + 1, y: ground + 0.5, z }, 6, 1000).find((k) => k.piece === other.id)!;
    expect(Math.min(...cut.cells)).toBeLessThan(b.cells[0]);
  });

  it("never breaks rock", () => {
    const s = fresh();
    const rock = find(s, "rock");
    s.blast(rock.whole, 6, 1e6);
    expect(left(rock)).toBe(1);
  });

  it("gives late joiners the same solids as players who saw it happen", () => {
    const server = fresh();
    const seen = fresh();
    const random = seededRandom(3);
    for (let i = 0; i < 25; i++) {
      const at = { x: random() * 40 - 20, y: 6 + random() * 3, z: -random() * 38 };
      for (const b of server.blast(at, 6, 1000)) seen.apply(JSON.parse(JSON.stringify(b)) as Break);
    }
    const late = fresh();
    late.load(JSON.parse(JSON.stringify(server.state())), []);
    expect(server.map.boxes.length).not.toBe(fresh().map.boxes.length);
    expect(seen.map.boxes).toEqual(server.map.boxes);
    expect(late.map.boxes).toEqual(server.map.boxes);
    late.reset();
    expect(late.map.boxes).toEqual(fresh().map.boxes);
  });

  it("stops counting as cover, and lets AI walk through the gap", () => {
    const s = fresh();
    const { x, y, z } = find(s, "brick", 10, 50).whole;
    const body = createBody(STANDARD.assault, x, terrainHeight(s.map, x, z), z + 0.5, 0);
    const nav = new NavGrid(s.map);
    s.listen((area) => nav.refresh(area));
    expect(coverFor(s.map, body, [])).not.toBeNull();
    expect(nav.isOpen(x, z)).toBe(false);
    s.blast({ x, y, z: z + 0.5 }, 6, 1000);
    expect(coverFor(s.map, body, [])).toBeNull();
    expect(nav.isOpen(x, z)).toBe(true);
    const rebuilt = new NavGrid(s.map);
    for (let i = -80; i < 80; i++) for (let k = -80; k < 80; k++) expect(nav.isOpen(i, k)).toBe(rebuilt.isOpen(i, k));
  });

  it("lets a fast truck through a brick wall but not a slow one", () => {
    const s = fresh();
    const p = find(s, "brick", 10, 50);
    const slow = s.ram(p.whole, p.whole, { x: 0, y: 0, z: -2 }, 3000);
    expect(slow).toMatchObject({ broke: false, breaks: [] });
    const predicted = s.wouldBreak(p.whole, 12, 3000);
    const fast = s.ram(p.whole, p.whole, { x: 0, y: 0, z: -12 }, 3000);
    expect(fast.broke).toBe(true);
    expect({ broke: fast.broke, loss: fast.loss }).toEqual(predicted);
    expect(fast.loss).toBeLessThan(2);
    expect(p.boxes.every((b) => Math.abs(b.x - p.whole.x) > 0.9)).toBe(true);
  });
});

describe("craters", () => {
  const OPEN = { x: 0, z: 30 };
  const onGround = (s: Scenery, { x, z } = OPEN) => ({ x, y: terrainHeight(s.map, x, z), z });

  it("sink the ground a little, and never past the limit", () => {
    const s = fresh();
    const before = s.map.heights.slice();
    const at = onGround(s);
    s.dig(at, 6);
    const first = at.y - onGround(s).y;
    expect(first).toBeGreaterThan(0.15);
    expect(first).toBeLessThan(MAX_DIG);
    for (let i = 0; i < 50; i++) s.dig(onGround(s), 6);
    const deepest = Math.max(...before.map((h, i) => h - s.map.heights[i]));
    expect(deepest).toBeGreaterThan(first);
    expect(deepest).toBeLessThanOrEqual(MAX_DIG + 1e-5);
  });

  it("need the blast to be near the ground", () => {
    const s = fresh();
    const at = onGround(s);
    expect(s.dig({ ...at, y: at.y + 4 }, 6)).toEqual([]);
  });

  it("are the same for witnesses and late joiners, and go away on reset", () => {
    const [server, seen, late] = [fresh(), fresh(), fresh()];
    const original = server.map.heights.slice();
    const random = seededRandom(4);
    for (let i = 0; i < 40; i++) {
      const at = onGround(server, { x: random() * 60 - 30, z: random() * 60 - 30 });
      for (const b of server.blast(at, 6, 1000)) seen.apply(b);
      seen.applyGround(JSON.parse(JSON.stringify(server.dig(at, 6))));
    }
    late.load(server.state(), JSON.parse(JSON.stringify(server.groundState())));
    expect(server.map.heights).not.toEqual(original);
    expect(seen.map.heights).toEqual(server.map.heights);
    expect(late.map.heights).toEqual(server.map.heights);
    expect(late.map.boxes).toEqual(server.map.boxes);
    server.reset();
    expect(server.map.heights).toEqual(original);
  });

  it("leave nothing hanging in the air", () => {
    const s = fresh();
    for (const p of s.pieces) for (const dx of [-1, 1]) s.dig(onGround(s, { x: p.whole.x + dx * (p.whole.hx + 0.5), z: p.whole.z }), 6);
    for (const p of s.pieces.filter((q) => q.grounded)) {
      expect(s.unsupported(p.id)).toEqual([]);
      const { x, z, hx, hz } = p.whole;
      const bottom = Math.min(...p.boxes.map((b) => b.y - b.hy));
      for (const [i, k] of [[0, 0], [-1, -1], [1, 1]]) expect(bottom).toBeLessThan(terrainHeight(s.map, x + i * hx, z + k * hz) + 0.31);
    }
  });

  it("stay shallow enough to wade out of", () => {
    const map = createDesertMap();
    map.water = terrainHeight(map, OPEN.x, OPEN.z) + 0.8;
    const s = new Scenery(map);
    for (let i = 0; i < 50; i++) s.dig(onGround(s), 6);
    expect(s.groundState().length).toBeGreaterThan(0);
    expect(waterDepth(s.map, OPEN.x, OPEN.z)).toBeLessThan(MAX_WADE);
  });
});

describe("windows", () => {
  /** A pane facing north or south, with a point 3 m away on either side of it. */
  function setup() {
    const s = fresh();
    const pane = s.pieces.find((p) => p.whole.kind === "glass" && p.whole.hx > p.whole.hz)!;
    const { x, y, z } = pane.whole;
    return { s, pane, south: { x, y, z: z + 2 }, north: { x, y, z: z - 2 } };
  }

  it("can be seen through, and break without bringing anything else down", () => {
    const { s, pane, south, north } = setup();
    expect(hasLineOfSight(s.map, south, north)).toBe(true);
    expect(panesBetween(s.map, south, north).map((b) => b.piece)).toEqual([pane.id]);
    const breaks = s.hit(pane.whole, pane.whole, NORTH, 20);
    expect(breaks).toMatchObject([{ piece: pane.id, cells: [0], fell: [] }]);
    expect(panesBetween(s.map, south, north)).toEqual([]);
  });

  it("drop out with the wall under them, and shatter in a blast", () => {
    const { s, pane } = setup();
    const { x, y, z } = pane.whole;
    const under = { x, y: y - 1, z };
    const sill = s.pieces.find((p) => p.whole.kind !== "glass" && gapTo(p.whole, under) === 0)!;
    const fell = Array.from(sill.broken, (_, i) => cellBox(sill, i)).flatMap((c) => s.hit(c, c, NORTH, 1e4));
    expect(fell.some((b) => b.piece === pane.id && b.fell.length === 1)).toBe(true);
    s.reset();
    expect(s.blast({ x, y, z: z + 4 }, 7, 700).some((b) => b.piece === pane.id)).toBe(true);
  });

  it("let grenades through, and tell everyone they broke", () => {
    const w = new World("coop", seededRandom(5), createDesertMap());
    const pane = w.scenery.pieces.find((p) => p.whole.kind === "glass" && p.whole.hx > p.whole.hz)!;
    const { x, y, z } = pane.whole;
    w["grenades"].push({ id: 1, by: w.soldiers[0], body: { p: { x, y, z: z + 1 }, v: { x: 0, y: 1, z: -12 }, fuse: 2 } });
    for (let i = 0; i < 5; i++) w.step();
    expect(w["grenades"][0].body.p.z).toBeLessThan(z - 0.5);
    expect(w.takeEvents().filter((e) => e.k === "break")).toMatchObject([{ piece: pane.id }]);
  });

  it("don't stop a bullet that breaks them", () => {
    const w = new World("coop", seededRandom(5), createDesertMap());
    w.addPlayer(1, "A");
    const me = w.soldiers[w.players.get(1)!.soldier!];
    const pane = w.scenery.pieces.find((p) => p.whole.kind === "glass" && p.whole.hx > p.whole.hz)!;
    const { x, y, z } = pane.whole;
    Object.assign(me.body, { x, y: terrainHeight(w.map, x, z + 4), z: z + 4 });
    const events: GameEvent[] = [];
    for (let i = 1; i < 20 && !events.some((e) => e.k === "shot"); i++) {
      let aim = aimAngles(me.body, { x, y, z });
      for (let k = 0; k < 4; k++) aim = aimAngles(sightOrigin(w.map, { ...me.body, ...aim }), { x, y, z });
      w.queueInput(1, { seq: i, mx: 0, mz: 0, ...aim, stance: Stance.Stand, buttons: Button.Aim | (i > 12 ? Button.Fire : 0) }, w.tick);
      w.step();
      events.push(...w.takeEvents());
    }
    const shot = events.find((e) => e.k === "shot")!;
    expect(shot.to[2]).toBeLessThan(z - 0.5);
    expect(events.some((e) => e.k === "break" && e.piece === pane.id)).toBe(true);
  });
});

describe("explosions in a match", () => {
  const still = (seq: number, more: Partial<Input>): Input => ({
    seq, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0, stance: Stance.Stand, ...more,
  });

  function setup() {
    const w = new World("coop", seededRandom(5), createDesertMap());
    w.addPlayer(1, "A");
    return { w, me: w.soldiers[w.players.get(1)!.soldier!] };
  }

  it("sets off a shot fuel drum, which hurts soldiers and breaks what is near it", () => {
    const { w, me } = setup();
    const drum = find(w.scenery, "barrel", 13.5, 48.6).whole;
    Object.assign(me.body, { x: drum.x, z: drum.z + 9 });
    me.body.y = terrainHeight(w.map, me.body.x, me.body.z);
    const foe = w.soldiers.find((s) => s.team === 1)!;
    Object.assign(foe.body, { x: drum.x + 1.5, y: terrainHeight(w.map, drum.x + 1.5, drum.z), z: drum.z });
    const events: GameEvent[] = [];
    for (let i = 1; i < 40; i++) {
      let aim = aimAngles(me.body, drum);
      for (let k = 0; k < 4; k++) aim = aimAngles(sightOrigin(w.map, { ...me.body, ...aim }), drum);
      const done = events.some((e) => e.k === "blast");
      w.queueInput(1, still(i, { ...aim, buttons: done ? 0 : Button.Fire | Button.Aim }), w.tick);
      w.step();
      events.push(...w.takeEvents());
    }
    expect(events.filter((e) => e.k === "blast")).toHaveLength(1);
    expect(foe.life).toBe(Life.Dead);
    expect(me.hp).toBe(100);
    expect(left(find(w.scenery, "brick", 10, 50))).toBeLessThan(find(w.scenery, "brick", 10, 50).broken.length);
  });

  it("chains between drums, takes less from soldiers in cover, and resets with the round", () => {
    const { w, me } = setup();
    const a = find(w.scenery, "barrel", 3.4, -24.6).whole;
    for (const s of w.soldiers) if (s !== me && s.team === 0) Object.assign(s.body, { x: 60, z: 60 });
    w.explode({ x: a.x, y: a.y, z: a.z + 1.5 }, me);
    const events = w.takeEvents();
    for (let i = 0; i < 10; i++) w.step();
    events.push(...w.takeEvents());
    expect(events.filter((e) => e.k === "blast").length).toBe(3);

    const wall = find(w.scenery, "wall", -11, -2).whole;
    const hurt = (x: number, z: number) => {
      Object.assign(me.body, { x, z, y: terrainHeight(w.map, x, z) });
      me.hp = 100;
      w.explode({ x: wall.x, y: me.body.y + 0.5, z: wall.z + 1.5 }, me);
      return 100 - me.hp;
    };
    const behind = hurt(wall.x, wall.z - 1.5);
    expect(behind).toBeGreaterThan(0);
    me.life = Life.Active;
    expect(hurt(wall.x, wall.z + 4.5)).toBeGreaterThan(behind * 3);

    for (const s of w.soldiers) if (s.team === 1) s.life = Life.Dead;
    for (let i = 0; i < 300 && w.round === 1; i++) w.step();
    expect(w.round).toBe(2);
    expect(w.scenery.state()).toEqual([]);
  });

  it("does not leak damage into another match on the same map", () => {
    const map = createDesertMap();
    const { boxes, heights } = map;
    const before = heights.slice();
    const a = new World("coop", seededRandom(1), map);
    a.explode({ x: 10, y: terrainHeight(map, 10, 50), z: 50 }, a.soldiers[0]);
    expect(a.scenery.groundState()).not.toEqual([]);
    expect(map.boxes).toBe(boxes);
    expect(map.heights).toBe(heights);
    expect(heights).toEqual(before);
    expect(new World("coop", seededRandom(1), map).scenery.state()).toEqual([]);
  });

  it("digs a crater that everyone is told about, and lowers the fallen into it", () => {
    const { w, me } = setup();
    const at = { x: 0, y: terrainHeight(w.map, 0, 30), z: 30 };
    const foe = w.soldiers.find((s) => s.team === 1)!;
    Object.assign(foe.body, at);
    w.explode({ ...at, y: at.y + 0.2 }, me);
    expect(w.takeEvents().find((e) => e.k === "dig")).toEqual({ k: "dig", rows: w.scenery.groundState() });
    expect(foe.life).toBe(Life.Dead);
    expect(foe.body.y).toBeLessThan(at.y - 0.1);
    expect(foe.body.y).toBeCloseTo(terrainHeight(w.map, 0, 30));
  });

  it("keeps AI matches running while the map falls apart", () => {
    const w = new World("coop", seededRandom(5), createDesertMap());
    w.addPlayer(1, "A");
    const seen = new Scenery(createDesertMap());
    const ai = new AiDirector(seen.map, seededRandom(9));
    seen.listen((area) => ai.mapChanged(area));
    const random = seededRandom(2);
    for (let i = 0; i < 600; i++) {
      if (i % 3 === 0) w.setAiInputs(1, ai.think(0.1, w.roster(), w.rows(), w.orderRows(1)));
      if (i % 40 === 0) w.explode({ x: random() * 36 - 18, y: 5, z: -random() * 36 }, w.soldiers[0]);
      w.step();
      for (const e of w.takeEvents()) {
        if (e.k === "break") seen.apply(e);
        else if (e.k === "dig") seen.applyGround(e.rows);
      }
    }
    expect(seen.map.boxes).toEqual(w.map.boxes);
    expect(seen.map.heights).toEqual(w.map.heights);
  });
});

describe("trees react to hits", () => {
  const settle = (m: TreeSway) => {
    let seconds = 0;
    for (; m.awake && seconds < 60; seconds += 1 / 60) m.update(1 / 60);
    return seconds;
  };

  it("bends a tree away from the hit, more when hit higher, then lets it come to rest", () => {
    const reach = (height: number, up: number, push = 330) => {
      const t = new TreeSway(height);
      t.strike(up, push, 0);
      let most = 0;
      for (let i = 0; i < 90; i++) {
        t.update(1 / 60);
        most = Math.max(most, t.x[5]);
      }
      expect(t.z[5]).toBe(0);
      expect(settle(t)).toBeLessThan(25);
      return most;
    };
    for (const height of [4.6, 5.6, 6.6]) {
      const low = reach(height, 1.3);
      expect(low).toBeGreaterThan(0.05);
      expect(low).toBeLessThan(0.5);
      expect(reach(height, height * 0.8)).toBeGreaterThan(low);
    }
    expect(reach(10, 1.3, BULLET)).toBeLessThan(reach(5, 1.3, BULLET));
    expect(reach(5, 1.3, BULLET)).toBeLessThan(0.015);
  });
});

it("moves the shadows by whole pixels, so their edges stay put on walls", () => {
  const sun = new DirectionalLight();
  sun.userData.offset = new Vector3(30, 50, -20);
  sun.shadow.mapSize.setScalar(1024);
  Object.assign(sun.shadow.camera, { left: -32, right: 32, bottom: -32, top: 32, far: 140 });
  sun.shadow.camera.updateProjectionMatrix();
  // Where a corner of a wall falls between the pixels of the shadow picture.
  const within = (x: number, y: number, z: number) => {
    moveSun(sun, x, y, z);
    sun.updateMatrixWorld();
    sun.shadow.updateMatrices(sun);
    const p = new Vector3(3, 2, 5).applyMatrix4(sun.shadow.matrix).multiplyScalar(1024);
    return [p.x, p.y].map((v) => ((v % 1) + 1.5) % 1);
  };
  const still = within(0, 0, 0);
  for (const [x, y, z] of [[0.013, 0.4, 0], [1.7, 0.021, -2.3], [-4.1, 1.11, 6.66]]) {
    within(x, y, z).forEach((v, i) => expect(Math.abs(((v - still[i] + 1.5) % 1) - 0.5)).toBeLessThan(0.01));
  }
});

it("finds where a bullet passes through a plant", () => {
  const [middle, reach] = [{ x: 0, y: 5, z: 0 }, { x: 2, y: 1, z: 2 }];
  const at = (x: number, y = 5) => ({ x, y, z: 0 });
  const [enter, leave] = crossing(middle, reach, at(-10), at(10))!;
  expect([enter, leave]).toEqual([expect.closeTo(0.4), expect.closeTo(0.6)]);
  expect(crossing(middle, reach, at(-10, 6.1), at(10, 6.1))).toBeNull();
  // Stops short, starts past it, and starts inside it.
  expect(crossing(middle, reach, at(-10), at(-3))).toBeNull();
  expect(crossing(middle, reach, at(3), at(10))).toBeNull();
  expect(crossing(middle, reach, at(0), at(10))![0]).toBe(0);
});

it("numbers cells the same way they are drawn", () => {
  const p = find(fresh(), "brick", 10, 50);
  const first = cellBox(p, 0);
  expect(first.x - first.hx).toBeCloseTo(p.whole.x - p.whole.hx);
  expect(first.y - first.hy).toBeCloseTo(p.whole.y - p.whole.hy);
});
