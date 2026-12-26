import { describe, expect, it } from "vitest";
import { STANDARD } from "../shared/loadout";
import { AiDirector } from "../shared/ai";
import { catches, Cover, coverSpot } from "../shared/cover";
import { throwGrenade } from "../shared/grenade";
import type { Box, GameMap } from "../shared/map";
import { buildMap } from "../shared/map-build";
import { BUILT_IN } from "../shared/maps";
import { seededRandom } from "../shared/math";
import { Scenery } from "../shared/scenery";
import { type Body, bodyPoints, Button, createBody, DT, eyePosition, type Input, Life, overCover, raySoldier, Stance, stepBody } from "../shared/soldier";
import { createVehicle, vehicleCover } from "../shared/vehicle";
import { World } from "../shared/world";

const desert = buildMap(BUILT_IN.desert());
const place = (...boxes: Box[]): GameMap => ({
  ...desert, heights: new Float32Array(desert.heights.length), boxes, foliage: [], vehicles: [], zones: [], guards: [],
});
const block = (x: number, z: number, hx: number, hz: number, top: number): Box => ({ x, z, hx, hz, y: top / 2, hy: top / 2, kind: "wall" });
/** One metre high along X, with its near face at z = 0.2. Soldiers stand on the +Z side and look toward -Z. */
const low = place(block(0, 0, 3, 0.2, 1));
const tall = place(block(0, 0, 3, 0.2, 2.5));

const press = (more: Partial<Input> = {}): Input => ({ seq: 0, mx: 0, mz: 0, yaw: 0, pitch: 0, stance: Stance.Stand, ...more, buttons: Button.Cover | (more.buttons ?? 0) });
const soldier = (x: number, z: number) => createBody(STANDARD.assault, x, 0, z, 0);
function run(map: GameMap, b: Body, seconds: number, i: Input): number {
  let shots = 0;
  for (let t = 0; t < Math.round(seconds / DT); t++) if (stepBody(map, b, STANDARD.assault, i).fired) shots++;
  return shots;
}
/** Can an enemy in front of the cover hit this soldier? */
const exposed = (map: GameMap, b: Body) => {
  const target = { ...b, life: Life.Active };
  for (const p of Object.values(bodyPoints(target))) {
    for (const x of [-1.5, 0, 1.5]) {
      const from = { x: p.x + x, y: 1.5, z: -20 };
      const d = [p.x - from.x, p.y - from.y, p.z - from.z];
      const len = Math.hypot(...d);
      const dir = { x: d[0] / len, y: d[1] / len, z: d[2] / len };
      const hit = raySoldier(from, dir, target);
      const eye = map.boxes.some((s) => rayHits(from, dir, s, hit?.t ?? 0));
      if (hit && !eye) return true;
    }
  }
  return false;
};
const rayHits = (o: { x: number; y: number; z: number }, d: { x: number; y: number; z: number }, s: Box, max: number) => {
  for (let t = 0; t < max; t += 0.05) {
    if (Math.abs(o.x + d.x * t - s.x) < s.hx && Math.abs(o.y + d.y * t - s.y) < s.hy && Math.abs(o.z + d.z * t - s.z) < s.hz) return true;
  }
  return false;
};

describe("locking to cover", () => {
  it("only happens on request, and holds until let go", () => {
    const b = soldier(0, 1);
    run(low, b, 1, { ...press({ stance: Stance.Crouch }), buttons: 0 });
    expect(b.cover).toBe(Cover.None);
    expect(b.z).toBe(1);
    run(low, b, 1, press());
    expect(b.cover).toBe(Cover.Low);
    expect(b.stance).toBe(Stance.Crouch);
    expect(b.z).toBeCloseTo(0.44, 1);
    // Pulling straight back doesn't peel them off.
    run(low, b, 1, press({ mz: -1 }));
    expect(b.z).toBeCloseTo(0.44, 1);
    run(low, b, 1, { ...press({ mz: -1 }), buttons: 0 });
    expect(b.cover).toBe(Cover.None);
    expect(b.z).toBeGreaterThan(2);
  });

  it("ignores cover out of reach and things too low to hide behind", () => {
    const far = soldier(0, 1.6);
    run(low, far, 0.5, press());
    expect(far.cover).toBe(Cover.None);
    const kerb = soldier(0, 0.6);
    run(place(block(0, 0, 3, 0.2, 0.6)), kerb, 0.5, press());
    expect(kerb.cover).toBe(Cover.None);
  });

  it("keeps the whole body out of sight behind low and high cover", () => {
    for (const [map, kind] of [[low, Cover.Low], [tall, Cover.High]] as const) {
      const b = soldier(0, 0.8);
      run(map, b, 1, press());
      expect(b.cover).toBe(kind);
      expect(exposed(map, b)).toBe(false);
    }
  });

  it("slides in from a sprint instead of diving", () => {
    const b = soldier(0, 8);
    while (b.z > 1.3) stepBody(low, b, STANDARD.assault, { ...press({ mz: 1 }), buttons: Button.Sprint });
    run(low, b, 0.5, press());
    expect(b.dive).toBe(0);
    expect(b.cover).toBe(Cover.Low);
    // The lock holds from the first moment, with no gaps on the way in.
    const c = soldier(0, 1.3);
    c.vz = -6;
    for (let i = 0; i < 20; i++) {
      stepBody(low, c, STANDARD.assault, press());
      expect(c.cover).toBe(Cover.Low);
    }
    expect(b.z).toBeCloseTo(0.44, 1);
  });

  it("moves along the cover, stops at the end, and goes round it when pushed", () => {
    const b = soldier(0, 0.8);
    run(low, b, 0.5, press());
    run(low, b, 3, press({ mx: 1 }));
    expect(b.x).toBeCloseTo(2.7, 1);
    expect(exposed(low, b)).toBe(false);
    run(low, b, 0.6, press({ mx: 1, mz: 1 }));
    expect(b.cover).toBe(Cover.Low);
    expect(b.x).toBeGreaterThan(3.2);
    expect(b.coverX).toBeLessThan(-0.7);
  });

  it("treats blocks in a row as one wall", () => {
    const row = place(block(-1, 0, 1, 0.2, 1), block(1, 0, 1, 0.2, 1), block(3, 0, 1, 0.2, 2.5));
    const b = soldier(-1, 0.8);
    run(row, b, 0.5, press());
    run(row, b, 1, press({ mx: 1 }));
    expect(b.x).toBeGreaterThan(0.5);
    run(row, b, 3, press({ mx: 1 }));
    expect(b.x).toBeCloseTo(3.7, 1);
    expect(b.cover).toBe(Cover.High);
  });

  it("lets go when the cover breaks", () => {
    const b = soldier(0, 0.8);
    run(low, b, 1, press());
    run(place(), b, 0.1, press());
    expect(b.cover).toBe(Cover.None);
    // With only the middle gone, move behind what is left.
    const c = soldier(0.2, 0.8);
    run(low, c, 1, press());
    const holed = place(block(-2, 0, 1, 0.2, 1), block(1.8, 0, 1.2, 0.2, 1));
    run(holed, c, 1, press());
    expect(c.cover).toBe(Cover.Low);
    expect(c.x).toBeGreaterThan(0.8);
    expect(c.z).toBeCloseTo(0.44, 1);
  });

  it("holds on beside a hole in the same wall", () => {
    // On a slope, the bottom of the wall is above the soldier's feet.
    const scenery = new Scenery(place({ ...block(0, 0, 2.5, 0.1, 1.1), y: 0.7, kind: "brick" }));
    const b = soldier(-1.8, 0.6);
    run(scenery.map, b, 1, press());
    expect(b.cover).toBe(Cover.Low);
    for (const y of [0.7, 1.1]) {
      const at = { x: 0.4, y, z: 0.1 };
      const box = scenery.map.boxes.find((q) => Math.abs(q.x - at.x) < q.hx && Math.abs(q.y - y) < q.hy);
      if (box) scenery.hit(box, at, { x: 0, y: 0, z: -1 }, 200);
    }
    expect(scenery.map.boxes.length).toBeGreaterThan(1);
    run(scenery.map, b, 1, press());
    expect(b.cover).toBe(Cover.Low);
    expect(b.x).toBeCloseTo(-1.8, 1);
  });

  it("isn't caught by something closer than the place it is going to", () => {
    const wall = place(block(0, 0, 2, 0.2, 1), block(0, 1.6, 2, 0.2, 1));
    const far = { nx: 0, nz: -1 };
    expect(catches(wall, { x: 0, y: 0, z: 0.95 }, far, [])).toBe(false);
    expect(catches(wall, { x: 0, y: 0, z: 0.55 }, far, [])).toBe(true);
  });

  it("offers no place that is too tight to walk into", () => {
    const wall = block(0, 0, 3, 0.2, 1);
    const spot = coverSpot(place(wall), { x: 0, z: 0.2 }, { x: 0, z: 4 }, 0.5)!;
    expect(spot).not.toBeNull();
    const beside = block(0, spot.z + 0.55, 3, 0.2, 1);
    expect(coverSpot(place(wall, beside), { x: 0, z: 0.2 }, { x: 0, z: 4 }, 0.5)).toBeNull();
  });

  it("works behind a parked jeep, and ends when it drives off", () => {
    const map = place();
    const jeep = createVehicle(map, "jeep", 0, 0, 0.6);
    const b = soldier(1.9, -0.2);
    for (let i = 0; i < 30; i++) stepBody(map, b, STANDARD.assault, press(), [vehicleCover(jeep, "jeep")]);
    expect(b.cover).toBe(Cover.Low);
    for (let i = 0; i < 30; i++) stepBody(map, b, STANDARD.assault, press(), [vehicleCover({ ...jeep, x: 6 }, "jeep")]);
    expect(b.cover).toBe(Cover.None);
  });
});

describe("every parked vehicle", () => {
  it.each(["jeep", "truck"] as const)("a %s offers cover on both sides", (kind) => {
    const map = place();
    const car = vehicleCover(createVehicle(map, kind, 0, 0, 0), kind);
    for (const side of [-1, 1]) {
      const spot = coverSpot(map, { x: side * car.hx, z: 0 }, { x: side * 5, z: 0 }, 1.6, [car])!;
      expect(spot.nx).toBeCloseTo(-side, 1);
      const b = createBody(STANDARD.assault, spot.x, 0, spot.z, 0);
      for (let i = 0; i < 30; i++) stepBody(map, b, STANDARD.assault, press(), [car]);
      expect(b.cover).toBe(Cover.Low);
    }
  });
});

describe("shooting from cover", () => {
  const aim = (more: Partial<Input> = {}) => press({ ...more, buttons: Button.Aim | (more.buttons ?? 0) });

  it("rises over low cover to aim, and drops back", () => {
    const b = soldier(0, 0.8);
    run(low, b, 1, press());
    expect(eyePosition(b).y).toBeLessThan(0.9);
    run(low, b, 0.6, aim());
    expect(b.peek).toBe(2);
    expect(eyePosition(b).y).toBeGreaterThan(1.2);
    expect(run(low, b, 0.5, aim({ buttons: Button.Fire }))).toBeGreaterThan(3);
    run(low, b, 0.6, press());
    expect(eyePosition(b).y).toBeLessThan(0.9);
  });

  it("leans round the end of high cover, on the side the player picks when both work", () => {
    const pillar = place(block(0, 0, 0.3, 0.3, 3));
    for (const [side, flag] of [[1, 0], [-1, Button.LeftShoulder]] as const) {
      const b = soldier(0, 0.8);
      run(pillar, b, 1, press({ buttons: flag }));
      expect(exposed(pillar, { ...b, lean: 0 }) && b.cover === Cover.None).toBe(false);
      run(pillar, b, 0.6, aim({ buttons: flag }));
      expect(b.peek).toBe(side);
      expect(eyePosition(b).x * side).toBeGreaterThan(0.35);
    }
    const end = soldier(2.6, 0.8);
    run(tall, end, 1, press({ buttons: Button.LeftShoulder }));
    run(tall, end, 0.6, aim({ buttons: Button.LeftShoulder }));
    expect(end.peek).toBe(1);
  });

  it("never fires into the cover, and doesn't step out where there is nothing to gain", () => {
    const b = soldier(0, 0.8);
    run(tall, b, 1, press());
    expect(run(tall, b, 1, aim({ buttons: Button.Fire }))).toBe(0);
    expect(b.peek).toBe(0);
    expect(exposed(tall, b)).toBe(false);
  });

  it("throws a grenade over the cover without showing the head", () => {
    const b = soldier(0, 0.8);
    run(low, b, 1, press());
    run(low, b, 0.4, press({ buttons: Button.Throw }));
    expect(exposed(low, b)).toBe(false);
    expect(throwGrenade(low, overCover(low, b), 0.4).p.y).toBeGreaterThan(1.05);
  });
});

describe("finding a place in cover", () => {
  it("picks the side facing the player, and snaps to a nearby end", () => {
    const middle = coverSpot(low, { x: 0.3, z: 0.2 }, { x: 0, z: 10 }, 1.5)!;
    expect(middle.x).toBeCloseTo(0.3, 1);
    expect(middle.z).toBeCloseTo(0.45, 1);
    const behind = coverSpot(low, { x: 0.3, z: 0 }, { x: 0, z: -10 }, 1.5)!;
    expect(behind.z).toBeLessThan(0);
    expect(coverSpot(low, { x: 2.4, z: 0.2 }, { x: 0, z: 10 }, 1.5)!.x).toBeCloseTo(2.7, 1);
    expect(coverSpot(low, { x: 0, z: 5 }, { x: 0, z: 10 }, 1.5)).toBeNull();
  });

  it("offers nothing where something else is in the way", () => {
    const crowded = place(block(0, 0, 3, 0.2, 1), block(0, 0.6, 3, 0.3, 1));
    const spot = coverSpot(crowded, { x: 0, z: 0.2 }, { x: 0, z: 10 }, 1.5)!;
    expect(spot.z).toBeGreaterThan(1);
  });

  it("agrees with where a soldier comes to rest, on every built-in map", () => {
    for (const build of Object.values(BUILT_IN)) {
      const map = buildMap(build());
      const solids = map.boxes.filter((b) => !map.lamps.some((l) => l.x === b.x && l.z === b.z));
      const random = seededRandom(5);
      let found = 0;
      for (let i = 0; i < 400 && found < 60; i++) {
        const box = solids[Math.floor(random() * solids.length)];
        const from = { x: box.x + (random() - 0.5) * 20, z: box.z + (random() - 0.5) * 20 };
        const spot = coverSpot(map, box, from, 3);
        if (!spot) continue;
        found++;
        const b = createBody(STANDARD.assault, spot.x - spot.nx * 0.3, spot.y, spot.z - spot.nz * 0.3, 0);
        run(map, b, 1, press());
        expect(b.cover, `${map.name} ${JSON.stringify(spot)}`).not.toBe(Cover.None);
        expect(Math.hypot(b.x - spot.x, b.z - spot.z), `${map.name} ${JSON.stringify([spot, b.x, b.z])}`).toBeLessThan(0.45);
      }
      expect(found, map.name).toBeGreaterThan(20);
    }
  });
});

describe("teammates and cover", () => {
  const send = (yaw: number | null, seconds = 6) => {
    const w = new World("coop", seededRandom(2), low);
    w.addPlayer(1, "A");
    const mates = w.soldiers.filter((s) => s.team === 0 && s.controller === 0);
    Object.assign(w.soldiers[0].body, { x: 0, z: 12 });
    mates.forEach((s, i) => Object.assign(s.body, { x: i * 1.5, z: 9 }));
    // Keeps the round going.
    const ai = new AiDirector(w.map, seededRandom(4));
    w.placeMark(1, { x: 0, y: 0, z: 1.2 }, null, yaw);
    for (let i = 0; i < 30 * seconds; i++) {
      if (i % 3 === 0) w.setAiInputs(1, ai.think(0.1, w.roster(), w.rows(), w.orderRows(1)));
      w.step();
    }
    return mates;
  };

  it("lock on beside the marker, each in a place of their own", () => {
    const mates = send(null);
    expect(mates.map((s) => s.body.cover)).toEqual([Cover.Low, Cover.Low, Cover.Low]);
    for (const a of mates) for (const b of mates) if (a !== b) expect(Math.hypot(a.body.x - b.body.x, a.body.z - b.body.z)).toBeGreaterThan(0.6);
  });

  it("look out the way they were told to watch", () => {
    const watching = send(0).filter((s) => s.body.cover !== Cover.None);
    expect(watching.length).toBe(3);
    for (const s of watching) {
      expect(s.body.peek).not.toBe(0);
      expect(Math.abs(Math.sin(s.body.yaw))).toBeLessThan(0.1);
    }
  });
});

describe("enemies in a firefight", () => {
  it("lock on to the cover they picked, on the side they can shoot from", () => {
    let [locked, looking, stuck] = [0, 0, 0];
    // One match says little: how often someone ends up on the wrong side differs a lot between them.
    for (let seed = 1; seed <= 6; seed++) {
      const w = new World("coop", seededRandom(seed), desert);
      w.addPlayer(1, "A");
      const ai = new AiDirector(w.map, seededRandom(seed + 5));
      w.scenery.listen((area) => ai.mapChanged(area));
      const post = w.soldiers.filter((s) => s.team === 1)[3].body;
      w.soldiers.filter((s) => s.team === 0).forEach(({ body }, i) => Object.assign(body, { x: post.x + (i - 1.5) * 3, z: post.z + 30, y: 20 }));
      for (let i = 0; i < 30 * 40; i++) {
        if (i % 3 === 0) w.setAiInputs(1, ai.think(0.1, w.roster(), w.rows(), w.orderRows(1), w.fleet.rows(), [], undefined, w.awareness.rows(), [], [], [], w.jobRows()));
        if (i === 30) w.placeMark(1, { x: post.x, y: post.y, z: post.z + 14 }, null, 0);
        w.step();
        ai.hear(w.takeEvents());
        for (const s of w.soldiers) {
          // Keep the fight going.
          if (s.life === Life.Active) s.hp = 100;
          if (s.team !== 1 || s.body.cover === Cover.None) continue;
          locked++;
          if ((s.body.buttons & Button.Aim) === 0) continue;
          looking++;
          if (s.body.peek === 0) stuck++;
        }
      }
    }
    expect(locked).toBeGreaterThan(3600);
    expect(looking).toBeGreaterThan(1800);
    expect(stuck / looking).toBeLessThan(0.05);
  }, 30_000);
});
