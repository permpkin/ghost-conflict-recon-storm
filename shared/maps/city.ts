import type { Turn } from "../items";
import type { MapFile } from "../map-file";
import { item, laid, rimAt, scatter, sketch, valueNoise } from "./sketch";

/** A few blocks of an abandoned town on an overcast night. */
export function city(): MapFile {
  const size = 180;
  const noise = valueNoise(88);
  const file = sketch({
    name: "Broken city",
    biome: "city",
    hour: 21,
    size,
    relief: 12,
    water: null,
    height: (x, z) => 2 + noise(x / 60 + 7, z / 60 + 31) * 1.2 + rimAt(size, x, z, 0.08) ** 2 * 3,
    paint: (x, z) => [
      ["grass", (noise(x / 17 + 52, z / 17 + 14) - 0.55) * 6],
      ["dirt", (noise(x / 11 + 27, z / 11 + 66) - 0.62) * 6],
      ["rubble", (noise(x / 8 + 91, z / 8 + 5) - 0.66) * 8],
    ],
    zones: [
      { x: 0, z: -4, radius: 14, count: 5 },
      { x: -46, z: -30, radius: 12, count: 3 },
      { x: 46, z: 24, radius: 12, count: 3, route: 2 },
      { x: 44, z: -44, radius: 10, count: 2 },
    ],
    guards: [{ x: -24, z: 30, yaw: 3.142 }, { x: 24, z: -34, yaw: 0 }],
    spawns: [
      { x: 0, z: 74, yaw: 0 },
      { x: 0, z: -76, yaw: 3.142 },
    ],
    vehicles: [
      { kind: "humvee", x: 24, z: 74, yaw: 0, team: 0 },
      { kind: "truck", x: -24, z: 73, yaw: 0, team: 0 },
      { kind: "jeep", x: -24, z: -75, yaw: 3.142, team: 1 },
      { kind: "truck", x: 24, z: -74, yaw: 3.142, team: 1 },
      { kind: "uaz", x: 24, z: 4, yaw: 0, team: 1, crew: 2, route: 0 },
      { kind: "truck", x: -24, z: -20, yaw: 3.142, team: 1, crew: 4, route: 1 },
    ],
    stands: [{ x: 0, z: 0, yaw: 0 }],
    sites: [{ use: "toilet", x: 14, z: -4 }, { use: "toilet", x: -54, z: -36 }, { use: "toilet", x: 54, z: 34 }, { use: "bodies", x: -14, z: 4 }],
    entries: [
      { x: 0, z: 74, by: "foot" }, { x: 0, z: -76, by: "foot" }, { x: -76, z: 30, by: "foot" },
      { x: 76, z: 30, by: "foot" }, { x: -76, z: -34, by: "foot" }, { x: 76, z: -34, by: "foot" },
      { x: -14, z: 76, by: "vehicle" }, { x: 14, z: -76, by: "vehicle" }, { x: 74, z: 30, by: "vehicle" },
      { x: -74, z: -34, by: "vehicle" },
    ],
    routes: [
      { end: "return", points: [{ x: 24, z: 0 }, { x: 24, z: -34 }, { x: -24, z: -34 }] },
      { end: "return", points: [{ x: -24, z: -10 }, { x: -24, z: 30 }, { x: 24, z: 30 }] },
      { end: "return", points: [{ x: 46, z: 30 }, { x: 24, z: 30 }, { x: 0, z: 30 }] },
    ],
  });
  const road = (x: number, z: number, w: number, d: number) => file.items.push(laid("road", x, z, w, d, { turn: 0 }));
  // laid() keeps w and d as given for turn 0, so long east-west streets need a quarter turn instead.
  const street = (z: number) => file.items.push(item("road", 0, z, { w: 9, d: 176, turn: 1 }));
  road(-24, 0, 9, 176);
  road(24, 0, 9, 176);
  street(30);
  street(-34);

  const block = (x: number, z: number, w: number, d: number, h: number, turn: Turn) =>
    file.items.push(laid("block", x, z, w, d, { h, turn }));
  const house = (x: number, z: number, w: number, d: number, h: number, turn: Turn) =>
    file.items.push(laid("house", x, z, w, d, { h, turn }));
  // Centre: a square with buildings on two sides.
  block(-10, 16, 14, 12, 3, 0);
  block(10, -22, 14, 12, 3, 2);
  house(12, 16, 10, 9, 2, 3);
  house(-12, -22, 9, 8, 1, 1);
  // West.
  block(-42, 14, 14, 16, 4, 1);
  block(-62, 14, 12, 14, 2, 0);
  house(-40, -10, 10, 9, 1, 0);
  block(-60, -14, 14, 12, 3, 1);
  house(-42, -52, 11, 9, 2, 2);
  block(-62, -54, 14, 14, 3, 1);
  block(-44, 50, 16, 12, 3, 2);
  // East.
  block(42, 10, 12, 14, 3, 3);
  house(60, 14, 10, 9, 1, 3);
  block(42, -14, 14, 14, 4, 3);
  house(62, -16, 9, 10, 2, 3);
  block(58, -56, 14, 12, 3, 3);
  block(44, 52, 14, 14, 3, 3);
  house(62, 48, 10, 9, 1, 2);
  // Beside the starts.
  house(-9, 48, 9, 8, 1, 2);
  block(10, 48, 12, 10, 2, 2);
  block(-10, -52, 12, 10, 2, 0);
  house(10, -52, 9, 8, 1, 0);

  file.items.push(
    laid("brickwall", -6, 5, 7, 0.24),
    laid("brickwall", 9, 4, 5, 0.24),
    laid("brickwall", 14, -8, 0.24, 6),
    laid("brickwall", -15, -6, 0.24, 6),
    laid("sandbags", 0, 22, 4, 0.9),
    laid("sandbags", -2, -13, 4, 0.9),
    laid("sandbags", -24, 22, 5, 0.9),
    laid("sandbags", 24, -26, 5, 0.9),
    laid("sandbags", -31, -34, 0.9, 4),
    laid("sandbags", 33, 30, 0.9, 4),
    laid("sandbags", 0, 64, 4, 0.9),
    laid("sandbags", 0, -66, 4, 0.9),
    laid("wall", -52, -2, 0.4, 14),
    laid("wall", 52, -2, 12, 0.4),
    laid("wall", 52, 36, 0.4, 10),
    laid("fence", -54, -40, 8, 0.1),
    laid("fence", 50, -30, 6, 0.1),
    laid("fence", 34, 40, 0.1, 6),
  );
  for (const [x, z] of [[-3, -3], [-1.6, -3.3], [4, -7], [-44, -34], [-50, -24], [42, 22], [50, 26], [40, -40], [46, -50], [-20, 36], [19, -40]]) {
    file.items.push(item("crate", x, z));
  }
  for (const [x, z] of [[6, -1], [6.7, -0.4], [-8, -8], [-47, -40], [-38, -27], [47, 36], [38, 25.5], [51, -44], [-18.5, 6], [18.5, -8]]) {
    file.items.push(item("barrel", x, z));
  }
  const keepOut = [{ x: 0, z: -4, r: 10 }, { x: 0, z: 70, r: 12 }, { x: 0, z: -72, r: 12 }];
  scatter(file, { seed: 3, count: 26, kinds: ["dead", "dead", "oak"], gap: 9, keepOut });
  scatter(file, { seed: 9, count: 16, kinds: ["rock"], gap: 9, keepOut });
  // Supply crates, as a reward for reaching the enemy.
  file.items.push(
    item("supply", 3, 2, { kit: "turret", turn: 0 }),
    item("supply", -50, -32, { kit: "mortar", turn: 0 }),
    item("supply", 48, 28, { kit: "turret", turn: 1 }),
    item("supply", 38, -48, { kit: "mortar", turn: 1 }),
  );
  // Weeds and hedges between the ruins. Last, so everything above stays where it was.
  scatter(file, { seed: 48, count: 45, kinds: ["grass"], gap: 8, keepOut: [] });
  scatter(file, { seed: 49, count: 40, kinds: ["bush"], gap: 8, keepOut: [] });
  for (const [x, z] of [[-29.2, 44], [-18.8, 4], [-29.2, -20], [-18.8, -58], [18.8, 44], [29.2, -4], [18.8, -42], [29.2, 58], [-60, 35.2], [58, -28.8], [0, 35.2], [2, -39.2]]) {
    file.items.push(item("lamp", x, z));
  }
  file.items.push(item("floodlight", 18.4, -13, { turn: 3 }), item("floodlight", -18.4, 8, { turn: 1 }));
  return file;
}
