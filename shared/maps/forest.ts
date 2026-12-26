import type { MapFile } from "../map-file";
import { type Circle, item, laid, pathDistance, rimAt, scatter, sketch, valueNoise, withPads } from "./sketch";

/** A misty pine valley at dawn: a logging camp, a hilltop post and a cabin by the track. */
export function forest(): MapFile {
  const size = 180;
  const camp: Circle = { x: 4, z: -22, r: 17 };
  const hill: Circle = { x: -52, z: -14, r: 9 };
  const cabins: Circle = { x: 50, z: 14, r: 11 };
  const pads: Circle[] = [camp, hill, cabins, { x: 0, z: 68, r: 8 }, { x: 0, z: -72, r: 8 }];
  const track = [
    { x: 0, z: 68 }, { x: 16, z: 40 }, { x: 36, z: 16 }, { x: 22, z: -4 }, { x: 4, z: -22 }, { x: -10, z: -48 }, { x: 0, z: -72 },
  ];
  const noise = valueNoise(4207);
  const raw = (x: number, z: number) => {
    const knoll = 9 * Math.exp(-(((x + 52) / 24) ** 2) - ((z + 14) / 24) ** 2);
    const hills = noise(x / 30 + 11, z / 30 + 40) * 11 + noise(x / 11 + 60, z / 11 + 9) * 1.4;
    // The track runs along a shallow cut.
    const cut = Math.max(0, 1 - pathDistance(track, x, z) / 14);
    return 2 + hills * (1 - cut * 0.35) + knoll + rimAt(size, x, z, 0.14) ** 2 * 12;
  };
  const file = sketch({
    name: "Pine valley",
    biome: "forest",
    hour: 7,
    size,
    relief: 38,
    water: null,
    height: withPads(raw, pads, 14),
    paint: (x, z) => {
      const fromTrack = pathDistance(track, x, z);
      return [
        ["grass", (noise(x / 14 + 70, z / 14 + 22) - 0.45) * 5],
        ["rock", (rimAt(size, x, z, 0.14) - 0.5) * 2.5 + noise(x / 7 + 3, z / 7 + 90) - 0.5],
        ["dirt", 1.5 - fromTrack / 3.2],
        ["dirt", (camp.r - 3 - Math.hypot(x - camp.x, z - camp.z)) / 5],
        // Ruts full of water where the track sits in shade.
        ["mud", Math.min(1.2 - fromTrack / 2.4, (noise(x / 9 + 15, z / 9 + 48) - 0.55) * 6)],
      ];
    },
    zones: [
      { ...pick(camp), radius: 14, count: 5 },
      { ...pick(hill), radius: 8, count: 3 },
      { ...pick(cabins), radius: 10, count: 3 },
      { x: -22, z: 20, radius: 9, count: 2, route: 1 },
    ],
    guards: [{ x: -14, z: -52, yaw: 3.142 }],
    spawns: [
      { x: 0, z: 68, yaw: 0 },
      { x: 0, z: -72, yaw: 3.142 },
    ],
    vehicles: [
      { kind: "humvee", x: 9, z: 67, yaw: 0, team: 0 },
      { kind: "truck", x: -9, z: 68, yaw: 0, team: 0 },
      { kind: "jeep", x: -9, z: -72, yaw: 3.142, team: 1 },
      { kind: "truck", x: 9.5, z: -72, yaw: 3.142, team: 1 },
      { kind: "uaz", x: 22, z: -4, yaw: 0.8, team: 1, crew: 3, route: 0 },
    ],
    stands: [{ x: 4, z: -20, yaw: 0 }],
    sites: [{ use: "toilet", x: -11, z: -16 }, { use: "toilet", x: 60, z: 20 }, { use: "toilet", x: -60, z: -12 }, { use: "bodies", x: 21, z: -22 }],
    entries: [
      { x: 0, z: 68, by: "foot" }, { x: -62, z: 26, by: "foot" }, { x: -56, z: -56, by: "foot" },
      { x: 0, z: -74, by: "foot" }, { x: 64, z: -40, by: "foot" }, { x: 64, z: 26, by: "foot" },
      { x: 0, z: 68, by: "vehicle" }, { x: 0, z: -72, by: "vehicle" }, { x: 36, z: 16, by: "vehicle" },
    ],
    routes: [
      { end: "return", points: track.slice(1, -1) },
      { end: "return", points: [{ x: -22, z: 20 }, { x: -4, z: 30 }, { x: 14, z: 38 }] },
    ],
  });

  file.items.push(
    item("cabin", -5, -28, { w: 9, d: 7, turn: 1 }),
    item("cabin", 12, -30, { w: 8, d: 6 }),
    item("hut", 14, -13, { w: 9, d: 6, turn: 3 }),
    laid("fence", -13, -20, 0.1, 10),
    laid("fence", -5, -8, 9, 0.1),
    laid("sandbags", 4, -7.5, 4, 0.9),
    laid("sandbags", -2, -36.5, 4, 0.9),
    item("crate", 5, -26),
    item("crate", 6.4, -25.6, { h: 1.1 }),
    item("crate", -4, -17),
    item("barrel", 8.5, -20),
    item("barrel", 9.2, -20.6),
    item("cabin", 53, 12, { w: 8, d: 6, turn: 3 }),
    item("cabin", 48, 21, { w: 6, d: 5 }),
    laid("fence", 43, 12, 0.1, 8),
    item("crate", 47, 11),
    item("barrel", 57.8, 18),
    laid("sandbags", -46.5, -12, 0.9, 4),
    laid("sandbags", -52, -7.5, 4, 0.9),
    item("hut", -55, -18, { w: 5, d: 5, turn: 1 }),
    item("crate", -50, -12.5),
    laid("brickwall", 12, 46, 5, 0.24),
    laid("sandbags", 22, 33, 4, 0.9),
    laid("sandbags", -5, 58, 4, 0.9),
    laid("sandbags", 5, 57, 4, 0.9),
    laid("sandbags", -5, -62, 4, 0.9),
    laid("sandbags", 5, -63, 4, 0.9),
  );
  const keepOut = [camp, hill, cabins].map((c) => ({ ...c, r: c.r + 1 }));
  const offTrack = (x: number, z: number) => pathDistance(track, x, z) > 4.5;
  scatter(file, { seed: 12, count: 34, kinds: ["rock"], gap: 7, keepOut, allowed: offTrack });
  scatter(file, {
    seed: 31, count: 210, kinds: ["pine", "pine", "pine", "pine", "oak", "dead"], gap: 4.6, keepOut,
    allowed: (x, z) => offTrack(x, z) && (noise(x / 22 + 90, z / 22 + 17) > 0.38 || rimAt(size, x, z) > 0),
  });
  // Supply crates, as a reward for reaching the enemy.
  file.items.push(
    item("supply", 1, -14, { kit: "turret", turn: 0 }),
    item("supply", -49, -17.5, { kit: "mortar", turn: 1 }),
    item("supply", 47, 15.5, { kit: "turret", turn: 1 }),
  );
  // Last, so everything above stays where it was. It grows right up to the camps, for people sneaking in.
  const inside = [camp, hill, cabins].map((c) => ({ ...c, r: c.r * 0.6 }));
  scatter(file, { seed: 44, count: 105, kinds: ["grass"], gap: 9, keepOut: inside, allowed: offTrack });
  scatter(file, { seed: 45, count: 95, kinds: ["bush"], gap: 7, keepOut: inside, allowed: offTrack });
  file.items.push(
    item("lamp", 7.5, -23), item("lamp", 45.2, 19),
    item("floodlight", -1, -9.5), item("floodlight", -1.5, -34.5, { turn: 2 }), item("floodlight", -48.5, -9.5, { turn: 1 }),
  );
  return file;
}

const pick = ({ x, z }: Circle) => ({ x, z });
