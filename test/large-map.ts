import type { MapFile } from "../shared/map-file";
import { BUILT_IN } from "../shared/maps";
import { type Circle, rimAt, scatter, sketch, valueNoise, withPads } from "../shared/maps/sketch";

/** A 480 m forest: the logging camps of the built-in forest in all four corners, with wild woods in between. */
export function largeForest(trees: number): MapFile {
  const size = 480;
  const camps = [[-120, -120], [120, -120], [-120, 120], [120, 120]] as const;
  const { items } = BUILT_IN.forest();
  const built = items.slice(0, 26);
  const pads: Circle[] = [
    ...camps.flatMap(([x, z]) => [{ x: x + 4, z: z - 22, r: 17 }, { x: x - 52, z: z - 14, r: 9 }, { x: x + 50, z: z + 14, r: 11 }]),
    { x: 0, z: 210, r: 14 }, { x: 0, z: -210, r: 14 },
  ];
  const noise = valueNoise(77);
  const file = sketch({
    name: "Large forest", biome: "forest", hour: 10, size, relief: 38, water: 1,
    height: withPads((x, z) => 3 + noise(x / 34 + 11, z / 34 + 40) * 11 + rimAt(size, x, z, 0.06) ** 2 * 8, pads, 14),
    paint: (x, z) => [["grass", (noise(x / 14, z / 14) - 0.45) * 5], ["dirt", (noise(x / 25 + 9, z / 25) - 0.6) * 6]],
    zones: camps.map(([x, z]) => ({ x: x + 4, z: z - 22, radius: 14, count: 5 })),
    spawns: [{ x: 0, z: 210, yaw: 0 }, { x: 0, z: -210, yaw: 3.142 }],
    vehicles: [{ kind: "jeep", x: 9, z: 210, yaw: 0, team: 0 }, { kind: "jeep", x: -9, z: -210, yaw: 3.142, team: 1 }],
  });
  for (const [x, z] of camps) file.items.push(...built.map((o) => ({ ...o, x: o.x + x, z: o.z + z })));
  scatter(file, { seed: 5, count: trees, kinds: ["pine", "pine", "oak", "rock", "bush"], gap: 4, keepOut: pads });
  return file;
}
