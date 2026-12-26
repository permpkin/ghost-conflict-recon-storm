import { climateOf, nightSight } from "./conditions";
import { BURIED, cratesOf, footprint, isBuilding, itemBoxes, type MapItem, plantsOf } from "./items";
import { lampsOf } from "./lamps";
import { type Box, type GameMap, MAX_WADE, type Site, terrainHeight, waterDepth } from "./map";
import { countEnemies, LIMITS, type MapFile, MAX_ENEMIES, MAX_ITEMS, samplesFor, unpackSamples, WHITE } from "./map-file";
import { clamp, lerp } from "./math";
import { NavGrid } from "./nav";
import { sceneryCost } from "./scenery";
import { SQUAD_SPACING } from "./soldier";
import { daylight } from "./sun";
import { roomFor, VEHICLES } from "./vehicle";
import { waveStart, WAVES } from "./waves";
import { USUAL_WIND } from "./wind";

const smooth = (t: number) => t * t * (3 - 2 * t);
const CLEAR = { desert: 1, forest: 0.8, swamp: 0.68, city: 0.85 } as const;

/** Turn a parsed map file into the world that the game plays in. */
export function buildMap(file: MapFile): GameMap {
  const samples = samplesFor(file.size);
  const levels = unpackSamples(file.heights, samples * samples);
  if (!levels) throw new Error("Map heights don't match its size");
  const ground = file.ground === null ? null : unpackSamples(file.ground, samples * samples);
  if (file.ground !== null && !ground) throw new Error("Painted ground doesn't match the map's size");
  const map: GameMap = {
    name: file.name,
    biome: file.biome,
    hour: file.hour,
    water: file.water,
    weather: file.weather,
    sight: CLEAR[file.biome] * nightSight(daylight(file.hour)) * climateOf(file).sight,
    wind: file.wind ?? USUAL_WIND,
    size: file.size,
    samples,
    heights: Float32Array.from(levels, (v) => (v / WHITE) * file.relief),
    ground,
    boxes: [],
    roads: file.items.filter((i) => i.kind === "road").map((i) => ({ x: i.x, z: i.z, ...footprint(i) })),
    foliage: plantsOf(file.items),
    zones: file.zones,
    guards: file.guards,
    spawns: file.spawns,
    vehicles: file.vehicles,
    routes: file.routes,
    stands: file.stands,
    entries: file.entries,
    sites: file.sites,
    crates: cratesOf(file.items),
    lamps: [],
  };
  levelBuildings(map, file.items.filter((i) => isBuilding(i.kind)));
  map.boxes = file.items.flatMap((item) => itemBoxes(item, (x, z) => terrainHeight(map, x, z)));
  map.lamps = lampsOf(file.items, ({ x, z }) => terrainHeight(map, x, z) - BURIED);
  return map;
}

/** Flatten the ground under each building and blend it into the surroundings. */
function levelBuildings(map: GameMap, buildings: readonly MapItem[]): void {
  const n = map.samples;
  const cell = map.size / (n - 1);
  const weights = new Float32Array(n * n);
  const levels = new Float32Array(n * n);
  const [flat, blend] = [cell + 0.5, 4];
  for (const b of buildings) {
    const { w, d } = footprint(b);
    const level = terrainHeight(map, b.x, b.z);
    const reach = flat + blend;
    const span = (at: number, half: number) => [
      Math.max(0, Math.ceil((at - half - reach + map.size / 2) / cell)),
      Math.min(n - 1, Math.floor((at + half + reach + map.size / 2) / cell)),
    ];
    const [x0, x1] = span(b.x, w / 2);
    const [z0, z1] = span(b.z, d / 2);
    for (let iz = z0; iz <= z1; iz++) {
      for (let ix = x0; ix <= x1; ix++) {
        const gap = Math.hypot(
          Math.max(0, Math.abs(ix * cell - map.size / 2 - b.x) - w / 2),
          Math.max(0, Math.abs(iz * cell - map.size / 2 - b.z) - d / 2),
        );
        const weight = smooth(clamp((reach - gap) / blend, 0, 1));
        const i = iz * n + ix;
        if (weight <= weights[i]) continue;
        weights[i] = weight;
        levels[i] = level;
      }
    }
  }
  map.heights = map.heights.map((h, i) => lerp(h, levels[i], weights[i]));
}

/** Setup steps a map may cost. The largest built-in map needs under half of this. */
export const MAX_COST = 14_000_000;
/** Solids on a map of up to 240 m, not counting windows. Larger ones may have as many more as they may have objects. */
export const MAX_BOXES = 2500;
export const TOO_MUCH = "There are too many buildings or walls, or too many on the same spot";
/** Soldiers and vehicles stay this far from the edge. */
export const MARGIN = 8;

const covers = (b: Box, x: number, z: number, room: number) =>
  Math.abs(x - b.x) < b.hx + room && Math.abs(z - b.z) < b.hz + room;

/** What to call the places for enemies on a map in messages about them. */
export const namesOf = (sites: readonly Site[]): string[] => sites.map((s, i) => (s.use === "toilet" ? `The toilet (place ${i + 1})` : `The place for bodies (place ${i + 1})`));

/** Setting this map up would take too long. Expects a file from `parseMapFile`. */
export const isTooMuch = (file: MapFile, map = buildMap(file)): boolean =>
  map.boxes.filter((b) => b.kind !== "glass").length > MAX_BOXES * (MAX_ITEMS[file.size] / MAX_ITEMS[240]) || sceneryCost(map.boxes, MAX_COST) > MAX_COST;

/** Reasons this map can't be played, in words for its author. Expects a file from `parseMapFile`. */
export function mapProblems(file: MapFile): string[] {
  const map = buildMap(file);
  if (isTooMuch(file, map)) return [TOO_MUCH];

  const out: string[] = [];
  const enemies = countEnemies(file);
  if (map.crates.length > LIMITS.crates) out.push(`There are ${map.crates.length} supply crates. The limit is ${LIMITS.crates}`);
  if (enemies === 0) out.push("Add at least one enemy zone or enemy spawn point");
  if (enemies > MAX_ENEMIES) out.push(`There are ${enemies} enemies. The limit is ${MAX_ENEMIES}`);

  const solids = map.boxes.filter((b) => b.kind !== "roof");
  const edge = map.size / 2 - MARGIN;
  const blocked = (x: number, z: number, room: number) =>
    solids.some((b) => covers(b, x, z, room) && b.y - b.hy < terrainHeight(map, x, z) + 1.8);
  const spot = (name: string, x: number, z: number, room: number) => {
    if (Math.abs(x) > edge || Math.abs(z) > edge) out.push(`${name} is too close to the edge of the map`);
    else if (blocked(x, z, room)) out.push(`${name} is blocked by an object`);
    else if (waterDepth(map, x, z) > MAX_WADE / 2) out.push(`${name} is in deep water`);
    else return true;
    return false;
  };

  const squadSpot = (name: string, s: { x: number; z: number }) =>
    [-1.5, -0.5, 0.5, 1.5].every((i) => spot(name, s.x + i * SQUAD_SPACING, s.z, 0.6));
  const starts = file.spawns.map((s, team) => squadSpot(`The team ${team + 1} start`, s));
  const standsFit = file.stands.every((s) => squadSpot("The wave mode start", s));
  const entryNames = file.entries.map((e, i) => `Wave entry point ${i + 1} (${e.by === "foot" ? "on foot" : "vehicles"})`);
  const entriesFit = file.entries.map((e, i) => spot(entryNames[i], e.x, e.z, e.by === "foot" ? 0.5 : 2.5));
  const siteNames = namesOf(file.sites);
  file.sites.forEach((s, i) => spot(siteNames[i], s.x, s.z, 0.5));
  file.guards.forEach((g, i) => spot(`Enemy spawn point ${i + 1}`, g.x, g.z, 0.5));
  file.vehicles.forEach((v, i) => {
    const { half: size } = VEHICLES[v.kind].hull;
    const half = size.z + 0.5;
    const [dx, dz] = [Math.sin(v.yaw) * half, Math.cos(v.yaw) * half];
    const name = `Vehicle ${i + 1} (${v.kind})`;
    [-1, 0, 1].every((t) => spot(name, v.x + dx * t, v.z + dz * t, Math.max(1.3, size.x + 0.3)));
    if (file.vehicles.slice(0, i).some((o) => Math.hypot(o.x - v.x, o.z - v.z) < 4)) out.push(`${name} is too close to another vehicle`);
  });

  map.crates.forEach((c, i) => {
    if (waterDepth(map, c.x, c.z) > MAX_WADE / 2) out.push(`Supply crate ${i + 1} is in deep water`);
  });

  // Laying out a grid takes far longer than searching it, so each kind is made once.
  const grids: Partial<Record<"foot" | "vehicle", NavGrid>> = {};
  const reachFrom = (by: "foot" | "vehicle", from: { x: number; z: number }) =>
    (grids[by] ??= new NavGrid(map, by === "foot" ? undefined : roomFor("truck"))).reachable(from);
  if (starts[0]) {
    const reachable = reachFrom("foot", file.spawns[0]);
    const cutOff = "can't be reached on foot from the team 1 start";
    if (starts[1] && !reachable(file.spawns[1])) out.push(`The team 2 start ${cutOff}`);
    file.zones.forEach((z, i) => {
      if (!reachable(z, Math.max(1, Math.floor(z.radius)))) out.push(`Enemy zone ${i + 1} ${cutOff}`);
    });
    file.guards.forEach((g, i) => {
      if (!reachable(g)) out.push(`Enemy spawn point ${i + 1} ${cutOff}`);
    });
    file.sites.forEach((s, i) => {
      if (!reachable(s)) out.push(`${siteNames[i]} ${cutOff}`);
    });
    map.crates.forEach((c, i) => {
      if (!reachable(c, 2)) out.push(`Supply crate ${i + 1} ${cutOff}`);
    });
  }

  if (standsFit && starts[0]) {
    const start = waveStart(map);
    const ways = { foot: reachFrom("foot", start), vehicle: reachFrom("vehicle", start) };
    file.entries.forEach((e, i) => {
      if (!entriesFit[i]) return;
      const gap = Math.hypot(e.x - start.x, e.z - start.z);
      if (gap < WAVES.keepAway) out.push(`${entryNames[i]} is too close to where the squad starts. Keep ${WAVES.keepAway} m between them`);
      else if (!ways[e.by](e)) out.push(`${entryNames[i]} has no way through to where the squad starts`);
    });
  }

  const cutOff = (from: { x: number; z: number }, route: number | undefined, by: "foot" | "vehicle", who: string) => {
    if (route === undefined) return;
    const reachable = reachFrom(by, from);
    const at = file.routes[route].points.findIndex((p) => !reachable(p));
    if (at >= 0) out.push(`${who} can't get to point ${at + 1} of route ${route + 1}`);
  };
  file.zones.forEach((z, i) => cutOff(z, z.route, "foot", `Enemy zone ${i + 1}`));
  file.guards.forEach((g, i) => cutOff(g, g.route, "foot", `Enemy spawn point ${i + 1}`));
  file.vehicles.forEach((v, i) => cutOff(v, v.crew ? v.route : undefined, "vehicle", `Vehicle ${i + 1} (${v.kind})`));
  return [...new Set(out)];
}
