import { PerspectiveCamera, Scene, Object3D } from "three";
import { describe, expect, it } from "vitest";
import { MapDocument } from "../client/editor/document";
import { Zones } from "../client/zones";
import { ZONE } from "../shared/level";
import { AiDirector } from "../shared/ai";
import { hasLineOfSight, rayBox, raycastWorld, terrainHeight } from "../shared/map";
import { buildMap, mapProblems } from "../shared/map-build";
import { MAX_ITEMS, parseMapFile } from "../shared/map-file";
import { BUILT_IN } from "../shared/maps";
import { distance2d, seededRandom } from "../shared/math";
import { solidsAround } from "../shared/solids";
import { findEntries, waveStart } from "../shared/waves";
import { World } from "../shared/world";
import { largeForest } from "./large-map";

const file = largeForest(2000);

describe("a 480 m map", () => {
  it("is valid and playable, with more objects than a small one may have", () => {
    expect(file.items.length).toBeGreaterThan(MAX_ITEMS[240]);
    expect(parseMapFile(JSON.parse(JSON.stringify(file)))).toEqual({ file });
    expect(mapProblems(file)).toEqual([]);
  });

  it("lets waves arrive about as near as on a 240 m map, from several sides", () => {
    const map = buildMap(file);
    const start = waveStart(map);
    const { foot, vehicles } = findEntries(map);
    expect(foot.length).toBeGreaterThan(3);
    expect(vehicles.length).toBeGreaterThan(1);
    for (const e of [...foot, ...vehicles]) expect(distance2d(e, start)).toBeLessThan(260);
  });

  it("keeps enemies alert and fighting far from the player who hosts them", () => {
    // The soldier who is seen stands at a camp. The host's own soldier is over 300 m away, where that camp isn't drawn.
    const w = new World("coop", seededRandom(5), buildMap(file));
    w.addPlayer(1, "A");
    const ai = new AiDirector(w.map, seededRandom(4));
    const mine = w.soldiers[w.players.get(1)!.soldier!];
    const mate = w.soldiers.find((s) => s.team === 0 && s !== mine)!;
    const camp = w.map.zones[0];
    Object.assign(mate.body, { x: camp.x, z: camp.z + 24, y: terrainHeight(w.map, camp.x, camp.z + 24) });
    expect(distance2d(mine.body, camp)).toBeGreaterThan(300);
    let shots = 0;
    for (let i = 0; i < 40 * 30 && shots === 0; i++) {
      if (i % 3 === 0) w.setAiInputs(1, ai.think(0.1, w.roster(), w.rows(), w.orderRows(1), w.fleet.rows(), [], undefined, w.awareness.rows(), [], [], [], w.jobRows()));
      w.step();
      const events = w.takeEvents();
      ai.hear(events);
      shots += events.filter((e) => e.k === "shot" && w.soldiers[e.id].team === 1).length;
    }
    expect(shots).toBeGreaterThan(0);
  });
});

describe("solids sorted into tiles", () => {
  const random = seededRandom(9);
  const any = (size: number) => (random() - 0.5) * size;
  it.each([["the city", buildMap(BUILT_IN.city())], ["a large map", buildMap(file)]] as const)("give the same answers as checking them all in %s", (_name, map) => {
    for (let i = 0; i < 1500; i++) {
      const [x, z, reach] = [any(map.size + 20), any(map.size + 20), random() * 6];
      const near = map.boxes.filter((b) => Math.abs(b.x - x) <= b.hx + reach && Math.abs(b.z - z) <= b.hz + reach);
      const found = solidsAround(map, x, z, reach);
      expect(found.filter((b) => near.includes(b))).toEqual(near);
      expect(new Set(found).size).toBe(found.length);

      const from = { x, y: terrainHeight(map, x, z) + 1 + random() * 3, z };
      const turn = random() * Math.PI * 2;
      // Every fourth ray runs along an axis, and some straight up.
      const d = i % 4 === 0 ? [{ x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: -1 }, { x: 0, y: 1, z: 0 }][i % 3] : { x: Math.cos(turn), y: 0, z: Math.sin(turn) };
      const max = 5 + random() * 120;
      const solid = Math.min(...map.boxes.filter((b) => b.kind !== "glass").map((b) => rayBox(from, d, b, max)));
      const hit = raycastWorld(map, from, d, max);
      if (hit?.box) expect(hit.t).toBeCloseTo(solid, 9);
      else expect(solid).toBeGreaterThanOrEqual(hit?.t ?? max);
      if (solid < max - 1e-6) expect(hasLineOfSight(map, from, { x: from.x + d.x * max, y: from.y + d.y * max, z: from.z + d.z * max })).toBe(false);
    }
  });
});

describe("zones", () => {
  const view = (x: number, z: number, yaw: number) => {
    const zones = new Zones(new Scene(), 480, 110);
    const camera = new PerspectiveCamera(58, 16 / 9, 0.08, 900);
    camera.position.set(x, 10, z);
    camera.rotation.set(-0.1, yaw, 0, "YXZ");
    zones.look(camera);
    return { zones, camera };
  };

  it("draw a small part of a large map", () => {
    const { zones } = view(0, 0, 0.4);
    expect(zones.count.all).toBe((480 / ZONE) ** 2);
    expect(zones.count.shown).toBeLessThan(zones.count.all / 3);
  });

  it("never hide anything that is on screen this side of the fog", () => {
    const random = seededRandom(5);
    for (let i = 0; i < 60; i++) {
      const { zones, camera } = view((random() - 0.5) * 470, (random() - 0.5) * 470, random() * 7);
      for (let k = 0; k < 200; k++) {
        const o = new Object3D();
        o.position.set((random() - 0.5) * 480, 5, (random() - 0.5) * 480);
        const p = o.position.clone().applyMatrix4(camera.matrixWorldInverse);
        const onScreen = o.position.clone().project(camera);
        if (-p.z > 110 || -p.z < 0.1 || Math.abs(onScreen.x) > 1 || Math.abs(onScreen.y) > 1) continue;
        expect(zones.shows(o.position, 1)).toBe(true);
        zones.add(o, o.position, 1);
        expect(o.parent!.visible).toBe(true);
      }
    }
  });
});

describe("changing the size of a map in the editor", () => {
  it("adds land around what is there and takes it off again", () => {
    const old = BUILT_IN.forest();
    const doc = new MapDocument(old, null, () => {});
    doc.begin();
    expect(doc.resize(480)).toBe(0);
    const big = doc.toMap();
    expect(big.items).toEqual(old.items);
    expect(parseMapFile(big)).toEqual({ file: big });
    expect(mapProblems(big)).toEqual([]);
    expect(doc.resize(180)).toBe(0);
    expect(doc.toMap()).toEqual(old);
    expect(doc.resize(120)).toBeGreaterThan(0);
    expect(parseMapFile(doc.toMap())).toHaveProperty("file");
    doc.undo();
    expect(doc.toMap()).toEqual(old);
  });
});
