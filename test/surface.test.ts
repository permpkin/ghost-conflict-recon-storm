import { describe, expect, it } from "vitest";
import { brushOn, nearest } from "../client/editor/brush";
import { MapDocument } from "../client/editor/document";
import { usualItem } from "../shared/items";
import { buildMap } from "../shared/map-build";
import { LIMITS, type MapFile, packSamples, parseMapFile, samplesFor } from "../shared/map-file";
import { sketch } from "../shared/maps/sketch";
import { footNoise } from "../shared/stealth";
import { coat, mixOf, splitMix, type Surface, surfaceAt, surfaceId } from "../shared/surface";
import { createVehicle, stepVehicle } from "../shared/vehicle";

const field = (surface?: Surface): MapFile => sketch({
  name: "Field", biome: "forest", hour: 12, size: 120, relief: 20, water: null, height: () => 5,
  paint: surface && (() => [[surface, 1]]),
  zones: [{ x: 0, z: 0, radius: 10, count: 3 }],
  spawns: [{ x: 0, z: 40, yaw: 0 }, { x: 0, z: -40, yaw: 3 }],
  vehicles: [],
});
const errorOf = (v: unknown) => {
  const r = parseMapFile(v);
  return "error" in r ? r.error : null;
};

describe("painted ground", () => {
  it("covers what was there, keeps soft edges and settles", () => {
    const n = 31;
    const ground = new Uint16Array(n * n);
    const at = { x: 15, z: 15, radius: 10, cover: 1 };
    for (let i = 0; i < 50; i++) brushOn(ground, n, { ...at, surface: "mud" });
    expect(ground[15 * n + 15]).toBe(coat(0, "mud", 1));
    expect(splitMix(ground[15 * n + 23])).toEqual({ under: 0, over: surfaceId("mud"), cover: 102 });
    expect(ground[15 * n + 26]).toBe(0);
    brushOn(ground, n, { ...at, surface: null });
    expect(ground[15 * n + 15]).toBe(0);
  });

  it("keeps the stronger surface when a third one arrives", () => {
    const [mud, sand, snow] = (["mud", "sand", "snow"] as const).map(surfaceId);
    const mostlyMud = mixOf(sand, mud, 200);
    expect(coat(mostlyMud, "snow", 0.1)).toBe(mostlyMud);
    expect(coat(mostlyMud, "snow", 0.5)).toBe(mixOf(mud, snow, 128));
  });

  it("is kept by the editor through saving, undo and a change of size", () => {
    const doc = new MapDocument(field(), null, () => {});
    expect(doc.toFile().ground).toBeNull();
    doc.begin();
    brushOn(doc.ground, doc.samples, { x: 30, z: 30, radius: 9, surface: "tarmac", cover: 1 });
    const saved = doc.toFile();
    expect(surfaceAt(buildMap(saved), 0, 0)).toBe("tarmac");
    expect(surfaceAt(buildMap(saved), 40, 0)).toBeNull();
    doc.resize(240);
    expect(surfaceAt(buildMap(doc.toFile()), 20, 0)).toBe("tarmac");
    doc.undo();
    expect(doc.toFile()).toEqual(field());
    expect([...nearest(Uint16Array.of(1, 2, 3, 4), 2, 3)]).toEqual([1, 2, 2, 3, 4, 4, 3, 4, 4]);
  });

  it("is optional in saved maps, and checked", () => {
    const count = samplesFor(120) ** 2;
    const { ground: _none, ...old } = field();
    expect(parseMapFile(old)).toEqual({ file: field() });
    const good = field("sand");
    expect(parseMapFile(good)).toEqual({ file: good });
    const bad = new Uint16Array(count);
    bad[7] = mixOf(0, 9, 10);
    for (const ground of [5, "", good.ground!.slice(4), "!".repeat(good.ground!.length), packSamples(bad)]) {
      expect(errorOf({ ...good, ground })).toBe("Bad painted ground");
    }
  });

  it("fits the upload limit on the largest map, full of objects", () => {
    const big = sketch({ ...field(), size: 240, height: (x) => 5 + x / 100, paint: () => [["mud", 0.3]] });
    const items = Array.from({ length: LIMITS.items }, () => ({ ...usualItem("supply", -119.999, -119.999), w: 11.125, d: 11.125, h: 11.125 }));
    expect(JSON.stringify({ ...big, items }).length).toBeLessThan(LIMITS.bytes * 0.95);
  });

  it("slows vehicles in mud and makes rubble noisy, but not on a road", () => {
    const speedOn = (file: MapFile) => {
      const map = buildMap(file);
      const s = createVehicle(map, "jeep", 0, 50, 0);
      for (let i = 0; i < 120; i++) stepVehicle(map, s, "jeep", { throttle: 1, steer: 0, handbrake: false });
      return Math.hypot(s.v.x, s.v.z);
    };
    const road = { ...usualItem("road", 0, 0), w: 12, d: 118 };
    const clear = speedOn(field());
    expect(speedOn(field("mud"))).toBeLessThan(clear * 0.9);
    expect(speedOn(field("mud"))).toBeGreaterThan(clear * 0.5);
    expect(speedOn({ ...field("mud"), items: [road] })).toBeCloseTo(clear, 1);
    const noise = (s?: Surface) => footNoise(buildMap(field(s)), { x: 0, z: 0, vx: 4, vz: 0, stance: 0 });
    expect(noise("rubble")).toBeGreaterThan(noise());
    expect(noise("grass")).toBeLessThan(noise());
  });
});
