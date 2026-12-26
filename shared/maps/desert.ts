import type { MapItem } from "../items";
import type { MapFile } from "../map-file";
import { seededRandom } from "../math";
import { type Circle, item, laid, pathDistance, rimAt, scatter, sketch, valueNoise, withPads } from "./sketch";

/** A walled compound in a dry valley, with outposts on both sides. */
export function desert(): MapFile {
  const size = 180;
  const pads: Circle[] = [
    { x: 0, z: -18, r: 20 },
    { x: -48, z: 6, r: 11 },
    { x: 46, z: -34, r: 12 },
    { x: 0, z: 66, r: 7 },
    { x: 0, z: -70, r: 7 },
  ];
  const noise = valueNoise(1991);
  const raw = (x: number, z: number) =>
    noise(x / 34 + 20, z / 34 + 20) * 7 +
    noise(x / 13 + 50, z / 13 + 50) * 1.6 +
    rimAt(size, x, z) ** 2 * (14 + noise(x / 9 + 80, z / 9 + 80) * 9);
  const trail = [{ x: 28, z: -12 }, { x: 28, z: -46 }, { x: -4, z: -46 }, { x: -30, z: -40 }, { x: -30, z: 6 }, { x: 0, z: 14 }];
  const file = sketch({
    name: "Desert outpost",
    biome: "desert",
    hour: 16,
    size,
    relief: 32,
    water: null,
    height: withPads(raw, pads),
    paint: (x, z) => [
      ["sand", (noise(x / 15 + 8, z / 15 + 61) - 0.55) * 5],
      ["rock", (rimAt(size, x, z) - 0.55) * 3 + noise(x / 7, z / 7 + 33) - 0.5],
      ["dirt", 1.4 - pathDistance(trail, x, z) / 3.5],
      ["dirt", (17 - Math.max(Math.abs(x), Math.abs(z + 19))) / 4],
    ],
    zones: [
      { x: 0, z: -18, radius: 15, count: 5 },
      { x: -48, z: 6, radius: 10, count: 3, route: 1 },
      { x: 46, z: -34, radius: 11, count: 3 },
      { x: 4, z: -62, radius: 10, count: 2 },
    ],
    spawns: [
      { x: 0, z: 66, yaw: 0 },
      { x: 0, z: -70, yaw: 3.142 },
    ],
    vehicles: [
      { kind: "jeep", x: 9.5, z: 65, yaw: 0, team: 0 },
      { kind: "truck", x: -8, z: 66, yaw: 0, team: 0 },
      { kind: "uaz", x: -9.5, z: -70, yaw: 3.142, team: 1 },
      { kind: "truck", x: 10.5, z: -71, yaw: 3.142, team: 1 },
      { kind: "pickup", x: 28, z: -6, yaw: 0, team: 1, crew: 3, route: 0 },
    ],
    stands: [{ x: 0, z: -16, yaw: 0 }],
    sites: [{ use: "toilet", x: -19, z: -25 }, { use: "toilet", x: 57, z: -30 }, { use: "toilet", x: -57, z: 9 }, { use: "bodies", x: 19, z: -33 }],
    entries: [
      { x: 0, z: 64, by: "foot" }, { x: -58, z: 30, by: "foot" }, { x: -60, z: -40, by: "foot" },
      { x: 4, z: -70, by: "foot" }, { x: 62, z: -40, by: "foot" }, { x: 58, z: 26, by: "foot" },
      { x: 0, z: 74, by: "vehicle" }, { x: 60, z: 6, by: "vehicle" }, { x: -62, z: -10, by: "vehicle" },
    ],
    routes: [
      // The jeep circles the compound, and the outpost in the west walks over to it.
      { end: "return", points: trail },
      { end: "return", points: [{ x: -40, z: 6 }, { x: -24, z: 8 }, { x: -22, z: -40 }] },
    ],
  });

  const add = (...items: MapItem[]) => file.items.push(...items);
  // Central compound: perimeter wall with two gates, three buildings.
  add(
    laid("wall", -11, -2, 14, 0.4),
    laid("wall", 11, -2, 14, 0.4),
    laid("wall", -11, -36, 14, 0.4),
    laid("wall", 11, -36, 14, 0.4),
    laid("wall", -18, -19, 0.4, 34),
    laid("wall", 18, -28, 0.4, 16),
    laid("wall", 18, -9, 0.4, 14),
    laid("house", -10, -26, 9, 7, { turn: 1 }),
    laid("house", 9, -11, 8, 7, { turn: 3 }),
    laid("hut", 9, -28, 7, 6),
    laid("hut", -50, 3, 8, 6, { turn: 1 }),
    laid("house", 50, -36, 8, 7, { turn: 3 }),
    laid("hut", 40, -28, 5, 5),
  );
  for (const [x, z, w, h, d] of [
    [-3, -13, 1.3, 1.2, 1.3],
    [-1.6, -13.2, 1.2, 1.1, 1.2],
    [2, -22, 1.3, 1.2, 1.3],
    [-13, -8, 1.4, 1.3, 1.4],
    [-44, 9, 1.3, 1.2, 1.3],
    [-43.6, 0, 1.3, 1.2, 1.3],
    [44, -40, 1.3, 1.2, 1.3],
    [3, -60, 1.3, 1.2, 1.3],
  ]) {
    add(item("crate", x, z, { w, d, h }));
  }
  for (const [x, z, w, d] of [
    [-4.5, 3, 4, 0.9],
    [5, 3, 4, 0.9],
    [-40, 12, 0.9, 4],
    [-41, -4, 4, 0.9],
    [36, -36, 0.9, 4],
    [-4, 58, 4, 0.9],
    [5, 58, 4, 0.9],
    [-5, -63, 4, 0.9],
    [6, -64, 4, 0.9],
    [-14, 26, 4, 0.9],
    [15, 20, 4, 0.9],
  ]) {
    add(laid("sandbags", x, z, w, d));
  }

  // Scatter rocks and palms, keeping clear of pads so bases stay readable.
  const random = seededRandom(77);
  const round = (v: number) => Number(v.toFixed(2));
  let placed = 0;
  while (placed < 70) {
    const x = round((random() - 0.5) * (size - 24));
    const z = round((random() - 0.5) * (size - 24));
    const shape = random();
    const scale = random();
    if (pads.some((p) => Math.hypot(x - p.x, z - p.z) < p.r + 2)) continue;
    if (file.vehicles.some((v) => Math.hypot(x - v.x, z - v.z) < 7)) continue;
    if (placed < 42) {
      add(item("rock", x, z, { w: round(1.4 + shape * 3), d: round(1.3 + (1 - shape) * 2.6), h: round(0.9 + scale * 1.9) }));
    } else {
      add(item("palm", x, z, { h: round(4.6 + scale * 2) }));
    }
    placed++;
  }

  // Light walls and fuel drums. Added last, so the scatter above stays where it was.
  for (const [x, z, w, d] of [
    [10, 50, 5, 0.24],
    [-9, 12, 6, 0.24],
    [13, 9, 0.24, 5],
    [-45, -7, 5, 0.24],
    [43, -23, 0.24, 5],
    [-5, -9, 4, 0.24],
    [4.5, -18, 0.24, 4],
  ]) {
    add(laid("brickwall", x, z, w, d));
  }
  for (const [x, z, w, d] of [
    [-10, 50, 6, 0.1],
    [-20, 8, 0.1, 6],
    [24, -4, 0.1, 6],
    [-37, 2, 0.1, 5],
    [53, -28, 5, 0.1],
    [-13, -14, 5, 0.1],
  ]) {
    add(laid("fence", x, z, w, d));
  }
  for (const [x, z] of [
    [13.5, 48.6],
    [-6.2, 49],
    [-13.6, -4],
    [14.6, -4],
    [3.4, -24.6],
    [4.1, -25.2],
    [13.6, -29.5],
    [-12.5, -20.6],
    [-45, 7.4],
    [44.6, -31.6],
    [45.3, -31.1],
    [4.6, -61],
  ]) {
    add(item("barrel", x, z));
  }
  // Supply crates, as a reward for reaching the enemy.
  file.items.push(
    item("supply", -14.5, -16.5, { kit: "mortar", turn: 1 }),
    item("supply", 13.5, -17.5, { kit: "turret", turn: 0 }),
    item("supply", -46.5, -1.5, { kit: "turret", turn: 0 }),
    item("supply", 46, -28.5, { kit: "mortar", turn: 0 }),
  );
  // Dry grass and scrub, thicker along the way in.
  const keepOut = pads.slice(0, 3).map((p) => ({ ...p, r: p.r * 0.8 }));
  scatter(file, { seed: 42, count: 55, kinds: ["grass"], gap: 9, keepOut });
  scatter(file, { seed: 43, count: 60, kinds: ["bush"], gap: 7, keepOut });
  add(
    item("lamp", -6.5, -17), item("lamp", 14, -21.5), item("lamp", -44.5, 3.5),
    item("floodlight", -5.2, -3.2), item("floodlight", 5.2, -34.8, { turn: 2 }), item("floodlight", 41.5, -31, { turn: 3 }),
  );
  return file;
}
