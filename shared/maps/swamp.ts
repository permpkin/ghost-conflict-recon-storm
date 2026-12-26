import type { MapFile } from "../map-file";
import { type Circle, item, laid, pathDistance, rimAt, scatter, sketch, valueNoise, withPads } from "./sketch";

/** Islands and causeways in a flooded wood at dusk. Wading is slow, and deep channels can't be crossed. */
export function swamp(): MapFile {
  const size = 180;
  const water = 4;
  const village: Circle = { x: -4, z: -14, r: 17 };
  const west: Circle = { x: -54, z: 8, r: 11 };
  const east: Circle = { x: 50, z: -6, r: 12 };
  const starts: Circle[] = [{ x: 0, z: 68, r: 10 }, { x: 0, z: -72, r: 10 }];
  const islands = [village, west, east, ...starts];
  const causeways = [
    [{ x: 0, z: 68 }, { x: -8, z: 38 }, { x: -4, z: -14 }, { x: 6, z: -46 }, { x: 0, z: -72 }],
    [{ x: -8, z: 38 }, { x: -34, z: 28 }, { x: -54, z: 8 }, { x: -30, z: -8 }, { x: -4, z: -14 }],
    [{ x: -4, z: -14 }, { x: 24, z: -16 }, { x: 50, z: -6 }, { x: 34, z: 30 }, { x: 0, z: 68 }],
  ];
  const noise = valueNoise(733);
  const raw = (x: number, z: number) => {
    // Mostly knee deep, with a few deeper channels.
    const bed = water - 0.75 + (noise(x / 16 + 30, z / 16 + 12) - 0.5) * 3 + (noise(x / 6 + 5, z / 6 + 71) - 0.5) * 0.5;
    const dry = Math.max(0, 1 - Math.min(...causeways.map((c) => pathDistance(c, x, z))) / 9);
    const causeway = water + 0.35 + noise(x / 8 + 44, z / 8 + 3) * 0.5;
    const land = bed + (causeway - bed) * Math.min(1, dry * 2);
    return land + rimAt(size, x, z, 0.12) ** 2 * 7;
  };
  const raised = (x: number, z: number) => {
    const near = Math.max(...islands.map((i) => Math.min(1, Math.max(0, (i.r + 7 - Math.hypot(x - i.x, z - i.z)) / 7))));
    return raw(x, z) + (water + 1 - raw(x, z)) * near * near * (3 - 2 * near);
  };
  const file = sketch({
    name: "Drowned wood",
    biome: "swamp",
    hour: 17,
    size,
    relief: 14,
    water,
    height: withPads(raised, starts, 6),
    paint: (x, z, h) => [
      ["grass", Math.min((h - water - 0.35) * 3, (noise(x / 12 + 81, z / 12 + 40) - 0.3) * 4)],
      ["mud", (water + 0.4 - h) * 3],
    ],
    zones: [
      { x: village.x, z: village.z, radius: 14, count: 5 },
      { x: west.x, z: west.z, radius: 9, count: 3 },
      { x: east.x, z: east.z, radius: 10, count: 3 },
    ],
    guards: [{ x: -7, z: 20, yaw: 3.142, route: 1 }, { x: 34, z: 30, yaw: 3.142 }, { x: 6, z: -46, yaw: 3.142 }],
    spawns: [
      { x: 0, z: 68, yaw: 0 },
      { x: 0, z: -72, yaw: 3.142 },
    ],
    vehicles: [
      { kind: "jeep", x: 8, z: 69, yaw: 0, team: 0 },
      { kind: "jeep", x: -8, z: -73, yaw: 3.142, team: 1 },
      { kind: "uaz", x: 34, z: 26, yaw: 0, team: 1, crew: 3, route: 0 },
    ],
    stands: [{ x: -2, z: -11, yaw: 0 }],
    sites: [{ use: "toilet", x: -17, z: -11 }, { use: "toilet", x: -58, z: 13 }, { use: "toilet", x: 54, z: -1 }, { use: "bodies", x: 14, z: -14 }],
    entries: [
      { x: 0, z: 68, by: "foot" }, { x: 0, z: -72, by: "foot" }, { x: -56, z: 8, by: "foot" }, { x: 50, z: -4, by: "foot" },
      { x: 0, z: 70, by: "vehicle" }, { x: 0, z: -72, by: "vehicle" }, { x: 34, z: 30, by: "vehicle" },
    ],
    routes: [
      { end: "return", points: [{ x: 34, z: 30 }, { x: 43, z: -4 }, { x: 24, z: -16 }] },
      { end: "return", points: [{ x: -7, z: 20 }, { x: -8, z: 38 }, { x: -34, z: 28 }] },
    ],
  });
  file.items.push(
    item("cabin", -12, -20, { w: 8, d: 6, turn: 1 }),
    item("cabin", 5, -21, { w: 7, d: 6, turn: 3 }),
    item("cabin", -8, -4, { w: 6, d: 5, turn: 2 }),
    item("hut", 7, -6, { w: 6, d: 5, turn: 3 }),
    laid("fence", -3, -28, 8, 0.1),
    laid("fence", -19, -12, 0.1, 8),
    laid("sandbags", -2, 2.5, 4, 0.9),
    laid("sandbags", 12.5, -14, 0.9, 4),
    item("crate", -2, -18),
    item("crate", -0.6, -17.6, { h: 1 }),
    item("crate", 2, -9),
    item("barrel", 3, -14.5),
    item("barrel", -13, -14.4),
    item("cabin", -57, 6, { w: 7, d: 6, turn: 1 }),
    laid("sandbags", -48, 12, 0.9, 4),
    item("crate", -53, 13),
    item("barrel", -52, 1),
    item("cabin", 53, -9, { w: 8, d: 6, turn: 3 }),
    item("hut", 48, 2, { w: 5, d: 5 }),
    laid("sandbags", 42, -8, 0.9, 4),
    item("crate", 47, -7),
    item("barrel", 46.5, -12),
    laid("sandbags", -4, 60, 4, 0.9),
    laid("sandbags", 4, -64, 4, 0.9),
    laid("brickwall", -10, 34, 5, 0.24),
    laid("brickwall", 7, -42, 4, 0.24),
  );
  const keepOut = islands.map((c) => ({ ...c, r: c.r - 1 }));
  const offPath = (x: number, z: number) => causeways.every((c) => pathDistance(c, x, z) > 3);
  scatter(file, { seed: 5, count: 14, kinds: ["rock"], gap: 9, keepOut, allowed: offPath });
  scatter(file, {
    seed: 19, count: 165, kinds: ["cypress", "cypress", "cypress", "dead", "oak"], gap: 5, keepOut, allowed: offPath,
  });
  // Supply crates, as a reward for reaching the enemy.
  file.items.push(
    item("supply", -3.5, -12.5, { kit: "turret", turn: 0 }),
    item("supply", -50, 5, { kit: "mortar", turn: 1 }),
    item("supply", 47, -3, { kit: "turret", turn: 0 }),
  );
  // Last, so everything above stays where it was. Reeds stand in the shallows, but not in deep water.
  const inside = islands.map((c) => ({ ...c, r: c.r * 0.55 }));
  const shallow = (x: number, z: number) => offPath(x, z) && raised(x, z) > water - 0.7;
  scatter(file, { seed: 46, count: 100, kinds: ["grass"], gap: 8, keepOut: inside, allowed: shallow });
  scatter(file, { seed: 47, count: 55, kinds: ["bush"], gap: 8, keepOut: inside, allowed: shallow });
  file.items.push(item("lamp", -2, -14.5), item("lamp", -52, 5), item("lamp", 48.5, -6), item("floodlight", 1, 1), item("floodlight", 42.5, -4.5, { turn: 3 }));
  return file;
}
