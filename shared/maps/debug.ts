import { clamp } from "../math";
import type { ItemKind, MapItem } from "../items";
import type { MapFile } from "../map-file";
import type { Surface } from "../surface";
import type { VehicleKind } from "../vehicle";
import { item, laid, sketch } from "./sketch";

const GROUND = 6;
/** The shores. The bottom slopes down to the west. */
const POOL = { west: -104, east: -66, south: 84, north: 58 } as const;
const PATCHES: readonly Surface[] = ["grass", "dirt", "mud", "rubble", "sand", "rock", "snow", "tarmac"];
const PATCH = 10;

/** Which of the painted squares a spot is in: two rows of four, in the order of PATCHES. */
function patchAt(x: number, z: number): Surface | undefined {
  const [column, row] = [Math.floor((x + 104) / PATCH), Math.floor((z - 96) / PATCH)];
  return column >= 0 && column < 4 && row >= 0 && row < 2 ? PATCHES[row * 4 + column] : undefined;
}

/** From dry land in the east to over a soldier's head in the west. */
function depthAt(x: number, z: number): number {
  const shore = Math.min(x - POOL.west, POOL.south - z, z - POOL.north) / 4;
  return clamp(Math.min((POOL.east - x) / 12, shore * 2.4), 0, 2.4);
}

/**
 * Flat ground with a station for each feature, for trying things out. Everything to try alone is in the south, by the
 * team 1 start. The enemies are in the north, where they hear neither shots (48 m) nor explosions (90 m) at the stations.
 * The README says what is where.
 */
export function debug(): MapFile {
  const parked = (kind: VehicleKind, x: number) => ({ kind, x, z: 144, yaw: 0, team: 0 as const });
  const file = sketch({
    name: "Debug map",
    biome: "desert",
    hour: 12,
    size: 360,
    relief: 12,
    water: GROUND - 0.1,
    height: (x, z) => GROUND - depthAt(x, z),
    paint: (x, z) => {
      const patch = patchAt(x, z);
      return patch ? [[patch, 1]] : [];
    },
    zones: [
      { x: 44, z: -58, radius: 14, count: 5 },
      { x: -72, z: -74, radius: 14, count: 4 },
      { x: 84, z: -28, radius: 8, count: 3, route: 1 },
    ],
    guards: [{ x: -52, z: -26, yaw: 3.142 }, { x: -30, z: -34, yaw: 0, route: 2 }],
    spawns: [
      { x: 0, z: 152, yaw: 0 },
      { x: 0, z: -102, yaw: 3.142 },
    ],
    vehicles: [
      parked("jeep", -30), parked("uaz", -40), parked("humvee", -50), parked("pickup", -60), parked("truck", -70),
      parked("bmp", 30), parked("bradley", 40), parked("t62", 50), parked("t72", 60), parked("t80", 70), parked("m1", 80),
      { kind: "uaz", x: 64, z: -78, yaw: 0, team: 1, crew: 3, route: 0 },
    ],
    stands: [{ x: 0, z: -34, yaw: 0 }],
    sites: [
      { use: "toilet", x: 62, z: -50 }, { use: "toilet", x: -90, z: -66 },
      { use: "bodies", x: 26, z: -70 }, { use: "bodies", x: -56, z: -92 },
    ],
    entries: [
      { x: -108, z: -20, by: "foot" }, { x: 108, z: -40, by: "foot" }, { x: 0, z: -104, by: "foot" },
      { x: -60, z: -108, by: "foot" }, { x: 60, z: -108, by: "foot" },
      { x: 20, z: -104, by: "vehicle" }, { x: -108, z: -40, by: "vehicle" }, { x: 106, z: -70, by: "vehicle" },
    ],
    routes: [
      { end: "return", points: [{ x: 64, z: -84 }, { x: 20, z: -90 }, { x: -20, z: -60 }, { x: -20, z: -40 }] },
      { end: "return", points: [{ x: 84, z: -28 }, { x: 60, z: -18 }, { x: 40, z: -30 }] },
      { end: "return", points: [{ x: -30, z: -34 }, { x: -30, z: -18 }] },
    ],
  });
  const put = (...items: MapItem[]) => file.items.push(...items);

  // A track for driving, along the south side of all stations.
  put(item("road", 0, 130, { w: 7, d: 220, turn: 1 }));
  // Guns to set up, right by the start.
  put(item("supply", -8, 140, { kit: "turret" }), item("supply", 8, 140, { kit: "mortar" }));

  // Cover and vaulting: each kind of wall, from low to high.
  const wall = (kind: ItemKind, z: number, heights: readonly number[]) =>
    heights.forEach((h, i) => put(item(kind, (i - (heights.length - 1) / 2) * 7, z, { w: 4, h })));
  wall("sandbags", 122, [0.8, 1.2, 1.6]);
  wall("brickwall", 117, [0.8, 1.25, 1.8, 2.4]);
  wall("fence", 112, [0.8, 1.2, 1.65, 2.4]);
  wall("wall", 107, [1, 1.4, 2.2, 3]);
  [0.6, 1.2, 1.8, 2.4].forEach((s, i) => put(item("crate", (i - 1.5) * 7, 102, { w: s, d: s, h: s })));

  // Shooting range: the same targets 10, 25, 50 and 100 m from the line at z 96, and a wall that stops what goes past them.
  put(laid("sandbags", 0, 96, 6, 0.9, { h: 0.8 }));
  for (const far of [10, 25, 50, 100]) {
    const z = 96 - far;
    put(
      item("fence", -9, z, { w: 2, h: 1.65 }), item("brickwall", -6, z, { w: 2, h: 1.8 }), item("wall", -3, z, { w: 2, h: 2.2 }),
      item("crate", 0, z), item("sandbags", 3, z, { w: 2 }), item("rock", 9, z, { w: 1.6, d: 1.2, h: 1.6 }),
    );
    // Further out, the enemies would hear them go off.
    if (far < 50) put(item("barrel", 6, z));
  }
  put(item("wall", 0, -10, { w: 34, h: 4 }));

  // Things to break: every building, drums that set each other off, and trees.
  put(
    item("house", 36, 116), item("house", 54, 116, { w: 12, d: 10, h: 2 }), item("hut", 70, 116), item("cabin", 84, 116),
    item("block", 40, 92, { h: 2 }), item("block", 64, 92, { h: 4 }),
    item("wall", 86, 100, { w: 10 }), item("brickwall", 86, 95, { w: 8 }), item("fence", 86, 90, { w: 8 }),
  );
  for (const [x, z] of [[82, 82], [82.8, 82], [82.4, 82.8], [86, 82], [90, 82]]) put(item("barrel", x, z));
  (["pine", "oak", "palm", "cypress", "dead"] as const).forEach((kind, i) => put(item(kind, 32 + i * 9, 72)));
  put(item("rock", 80, 70), item("rock", 88, 70, { w: 5, d: 4, h: 3 }));

  // Hiding places, from too low to stand in to the tallest.
  [0.5, 1.25, 2].forEach((h, i) => put(item("grass", -50 + i * 11, 114, { w: 8, d: 8, h })));
  [0.8, 1.5, 2.4].forEach((h, i) => put(item("bush", -50 + i * 11, 102, { w: 4, d: 4, h })));
  // Light to stay out of at midnight, one lamp of each kind.
  put(item("lamp", -46, 78), item("floodlight", -32, 78));

  // Two lone guards with tall grass around them, for sneaking up, choking and hiding bodies.
  put(
    item("grass", -52, -17, { w: 12, d: 8, h: 1.5 }), item("grass", -60, -27, { w: 6, d: 10, h: 1.5 }),
    item("grass", -38, -26, { w: 6, d: 14, h: 1.5 }), item("bush", -22, -30, { w: 4, d: 6, h: 1.5 }), item("bush", -44, -36, { w: 5, d: 5, h: 1.5 }),
  );

  // An open camp with a radio, cover and a gun to capture.
  put(
    laid("sandbags", 44, -44, 5, 0.9), laid("sandbags", 34, -52, 0.9, 4), laid("sandbags", 55, -62, 0.9, 4),
    laid("brickwall", 38, -66, 5, 0.24), laid("brickwall", 50, -51, 5, 0.24),
    item("crate", 46, -62), item("crate", 40, -56), item("barrel", 49, -57), item("supply", 44, -52, { kit: "turret" }),
    item("lamp", 42, -60), item("floodlight", 52, -47),
  );
  // A walled post with buildings to fight in.
  put(
    item("house", -80, -80, { turn: 1 }), item("cabin", -64, -80, { turn: 3 }), item("hut", -72, -66),
    laid("wall", -72, -92, 30, 0.4), laid("wall", -93, -78, 0.4, 20), laid("sandbags", -58, -70, 0.9, 4), laid("sandbags", -72, -56, 5, 0.9),
    item("supply", -72, -76, { kit: "mortar" }), item("barrel", -68, -72), item("lamp", -70, -84),
  );
  // Somewhere for the patrol to take cover.
  put(laid("sandbags", 72, -30, 0.9, 4), item("rock", 56, -24), item("crate", 48, -20), item("bush", 66, -34));
  // For the stand in wave mode, with the camp beside it.
  put(laid("sandbags", 0, -42, 5, 0.9), laid("sandbags", -9, -34, 0.9, 4), laid("sandbags", 9, -34, 0.9, 4));
  return file;
}
