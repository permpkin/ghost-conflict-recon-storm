import { roadsOf } from "./driver";
import { isFoliage } from "./items";
import { type Level, levelMap } from "./level";
import type { Spawn } from "./map";
import { MARGIN, MAX_BOXES, MAX_COST, namesOf, TOO_MUCH } from "./map-build";
import { cleanMapName, countEnemies, LEVEL_LIMITS, type LevelEdit } from "./map-file";
import { type Nav, navFor, type Point } from "./nav";
import { sceneryCost } from "./scenery";
import { roomFor, type VehicleKind, VEHICLES } from "./vehicle";
import { waveStart, WAVES } from "./waves";

/** A copy of what a level comes with, to change. */
export function contentsOf({ id, info }: Level): LevelEdit {
  const { name, guards, spawns, routes, entries } = structuredClone(info);
  return { v: 1, name: cleanMapName(`${name.slice(0, LEVEL_LIMITS.name - 5)} copy`), level: id, items: [], guards, spawns, vehicles: [], routes, stands: [], entries, sites: [] };
}

/** How far a spot may be from the closest place to walk, and the end of a road from where the squad starts, in metres. */
const NEARBY = 0.8;
const DROP_OFF = 40;

/**
 * Reasons an edited level can't be played, in words for its author. Expects an edit from `parseSaved`. Milder than for
 * other maps, because the levels themselves have guards on roofs and behind closed doors.
 */
export function levelProblems(level: Level, edit: LevelEdit): string[] {
  const map = levelMap(level, edit);
  const added = map.boxes.filter((b) => !b.tree);
  if (added.length > MAX_BOXES || sceneryCost(added, MAX_COST) > MAX_COST) return [TOO_MUCH];

  const out: string[] = [];
  const enemies = countEnemies(edit);
  if (map.crates.length > LEVEL_LIMITS.crates) out.push(`There are ${map.crates.length} supply crates. The limit is ${LEVEL_LIMITS.crates}`);
  if (enemies === 0) out.push("Add at least one enemy spawn point");
  if (enemies > LEVEL_LIMITS.enemies) out.push(`There are ${enemies} enemies. The limit is ${LEVEL_LIMITS.enemies}`);

  const edge = map.size / 2 - MARGIN;
  const isOutside = (p: Point) => Math.abs(p.x) > edge || Math.abs(p.z) > edge;
  const walkers = navFor(map);
  const canStand = (p: Point) => {
    const at = walkers.nearestOpen(p, NEARBY);
    return at !== null && Math.abs((at.y ?? 0) - p.y!) < 1;
  };
  const spot = (name: string, p: Point) => {
    if (isOutside(p)) out.push(`${name} is too close to the edge of the map`);
    else if (!canStand(p)) out.push(`${name} is blocked, or where nobody can walk`);
    else return true;
    return false;
  };

  const start = spot("The team 1 start", map.spawns[0]);
  const reachable = start ? walkers.reachable(map.spawns[0]) : () => true;
  const reached = (name: string, p: Point, reach?: number) => {
    if (!reachable(p, reach)) out.push(`${name} can't be reached on foot from the team 1 start`);
  };
  if (spot("The team 2 start", map.spawns[1])) reached("The team 2 start", map.spawns[1]);
  map.stands.forEach((s) => spot("The wave mode start", s) && reached("The wave mode start", s));

  const siteNames = namesOf(map.sites);
  map.sites.forEach((s, i) => spot(siteNames[i], s) && reached(siteNames[i], s));

  map.guards.forEach((g, i) => {
    const name = `Enemy spawn point ${i + 1}`;
    if (!level.floorAt(g.x, g.z, g.y)) out.push(`${name} has no floor to stand on`);
    else if (Math.max(Math.abs(g.x), Math.abs(g.z)) > map.size / 2) out.push(`${name} is outside the level`);
  });
  edit.items.forEach((o, i) => {
    if (Math.max(Math.abs(o.x), Math.abs(o.z)) > map.size / 2) out.push(`Object ${i + 1} is outside the level`);
    else if (!level.floorAt(o.x, o.z, o.y) && !isFoliage(o.kind)) out.push(`Object ${i + 1} has no floor to stand on`);
  });
  map.crates.forEach((c, i) => reached(`Supply crate ${i + 1}`, c, 2));

  const begin = waveStart(map);
  const entryNames = map.entries.map((e, i) => `Wave entry point ${i + 1} (${e.by === "foot" ? "on foot" : "vehicles"})`);
  const tooClose = (p: Point) => Math.hypot(p.x - begin.x, p.z - begin.z) < WAVES.keepAway;
  map.entries.forEach((e, i) => {
    if (tooClose(e)) out.push(`${entryNames[i]} is too close to where the squad starts. Keep ${WAVES.keepAway} m between them`);
    if (e.by === "foot" && spot(entryNames[i], e)) reached(entryNames[i], e);
  });

  if (map.vehicles.length === 0 && map.entries.every((e) => e.by === "foot")) return [...new Set(out)];
  const byRoom = new Map<number, Nav>();
  const roadsFor = (kind: VehicleKind) => {
    const room = roomFor(kind);
    const roads = byRoom.get(room) ?? roadsOf(map, kind);
    byRoom.set(room, roads);
    return roads;
  };
  const hasRoom = (p: Point, kind: VehicleKind) => {
    const at = roadsFor(kind).nearestOpen(p, NEARBY);
    return at !== null && Math.abs((at.y ?? 0) - p.y!) < 1;
  };
  const drivesNear = (from: Point) => {
    const end = roadsFor("truck").findPath(from, begin)?.at(-1);
    return end !== undefined && Math.hypot(end.x - begin.x, end.z - begin.z) < DROP_OFF;
  };
  map.entries.forEach((e, i) => {
    if (e.by === "foot") return;
    if (isOutside(e) || !hasRoom(e, "truck")) out.push(`${entryNames[i]} needs more open ground around it`);
    else if (!drivesNear(e)) out.push(`${entryNames[i]} has no way to drive near where the squad starts`);
  });
  map.vehicles.forEach((v, i) => {
    const name = `Vehicle ${i + 1} (${v.kind})`;
    if (isOutside(v) || !hasRoom(v, v.kind) || !ends(v, VEHICLES[v.kind].hull.half.z).every(canStand)) return out.push(`${name} needs more open ground around it`);
    if (map.vehicles.slice(0, i).some((o) => Math.hypot(o.x - v.x, o.z - v.z) < 4 && Math.abs(o.y! - v.y!) < 3)) out.push(`${name} is too close to another vehicle`);
    if (!v.crew || v.route === undefined) return;
    const drives = roadsFor(v.kind).reachable(v);
    const at = map.routes[v.route].points.findIndex((p) => !drives(p));
    if (at >= 0) out.push(`${name} can't get to point ${at + 1} of route ${v.route + 1}`);
  });
  return [...new Set(out)];
}

/** Where the front and back of a vehicle are. */
const ends = ({ x, y, z, yaw }: Spawn, half: number): Point[] =>
  [-half, half].map((d) => ({ x: x + Math.sin(yaw) * d, y, z: z + Math.cos(yaw) * d }));
