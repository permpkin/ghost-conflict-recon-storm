import { describe, expect, it } from "vitest";
import { levelMap, packLevel, parseLevel } from "../shared/level";
import { navFor } from "../shared/nav";
import { convertLevel } from "../tools/ghost-recon/levels";
import { Flag, type GameLevel, type MapShape, type Solid } from "../tools/ghost-recon/map";
import { parseMission, parseSurroundings } from "../tools/ghost-recon/mission";

// Made up here, like the files in ghost-recon.test.ts. North is Y and up is Z, as in the original.
const actor = (pos: string) => `<Actor Pos = "${pos}" Facing = "0"/>`;
const mission = parseMission(`
  <MapName>Test Yard</MapName><Environment>yard.env</Environment><TimeText>14:30</TimeText>
  <Zone Name = "Start" Pos0 = "-22;-4;0;" Pos1 = "-16;4;0;" Facing = "0" Insertion = "1"/>
  <Zone Name = "Elsewhere" Pos0 = "16;-4;0;" Pos1 = "22;4;0;" Facing = "0" Base = "0"/>
  <Company Allied = "1"><Team Name = "Friends">${actor("0;0;0;")}</Team></Company>
  <Company><Team Name = "Guards" Plan = "7">${actor("20;0;0;")}</Team><Team Name = "Reinforcements">${actor("20;4;0;")}</Team></Company>
  <Plan IgorId = "7"><Point Pos = "20;0;0;"/><Point Pos = "20;8;0;"/></Plan>`);
const around = parseSurroundings(`<MapFileName>map\\yard.map</MapFileName><FarPlane>150</FarPlane><Fog Red = "40" Green = "40" Blue = "40"/>`);

type Piece = [texture: string, flags: number, ...corners: number[][]];
/** Four-sided pieces, each with its own texture. */
const yard = (...pieces: Piece[]): GameLevel => {
  const points = pieces.flatMap(([, , ...corners]) => corners);
  const seen = pieces.map(([, flags], i): Solid => ({ flags, surface: -1, corners: [0, 1, 2, 0, 2, 3].map((k) => i * 4 + k) }));
  const parts = pieces.map(([texture], i) => ({ texture, points: seen[i].corners }));
  return { rooms: [{ points, parts, seen, solidPoints: [], solids: [] } as unknown as MapShape], props: new Map(), plants: [], things: [] };
};
const flat = (texture: string, flags: number, x0: number, x1: number, z: number): Piece => [texture, flags, [x0, -10, z], [x1, -10, z], [x1, 10, z], [x0, 10, z]];
const wall = (x: number, high = 3): Piece => ["wall.rsb", 0, [x, -10, 0], [x, 10, 0], [x, 10, high], [x, -10, high]];
const ground = (x0: number, x1: number, z = 0) => flat("ground.rsb", Flag.Floor, x0, x1, z);
const converted = (...pieces: Piece[]) => convertLevel(yard(...pieces), mission, around).level;
/** Whether the squad can get to the guard. */
const isOpen = (...pieces: Piece[]) => {
  const level = converted(...pieces);
  return level.info.guards.length === 1 && navFor(levelMap(level)).findPath(level.info.spawns[0], level.info.guards[0]) !== null;
};

describe("converting original levels", () => {
  it("reads who is where from a mission", () => {
    expect(mission).toMatchObject({ name: "Test Yard", hour: 14.5, starts: [{ corners: [[-22, -4, 0], [-16, 4, 0]] }] });
    expect(mission.enemies).toEqual([{ at: [20, 0, 0], facing: 0, plan: "7" }]);
    expect(around).toMatchObject({ map: "yard.map", fog: { color: 0x282828, far: 150 } });
  });

  it("starts the squad and the enemies where the mission has them, and survives being saved", () => {
    const level = converted(ground(-30, 30));
    const [{ x, z, yaw }] = level.info.spawns;
    const [guard] = level.info.guards;
    // Facing east, with the guard ahead and on patrol to the north.
    expect(yaw).toBeCloseTo(-Math.PI / 2);
    expect(guard.x - x).toBeGreaterThan(35);
    expect(Math.abs(guard.z - z)).toBeLessThan(2);
    const { points } = level.info.routes[guard.route!];
    expect(points[1].z - points[0].z).toBeCloseTo(-8);
    expect(parseLevel("gr-test", packLevel(level).buffer as ArrayBuffer).info).toEqual(JSON.parse(JSON.stringify(level.info)));
  });

  it("lets people drop who hang in the air, but not from far up", () => {
    const down = (to: number): Piece[] => [ground(-30, 0), ["hill.rsb", Flag.Floor, [0, -10, 0], [14, -10, to], [14, 10, to], [0, 10, 0]], ground(14, 30, to)];
    expect(converted(...down(-4)).info.guards[0].y).toBe(-4);
    expect(converted(...down(-16)).info.guards).toEqual([]);
  });

  it("closes the way at walls and steps too high to take, not at low ones", () => {
    expect(isOpen(ground(-30, 30))).toBe(true);
    expect(isOpen(ground(-30, 30), wall(0))).toBe(false);
    expect(isOpen(ground(-30, 0), ground(0, 30, 0.45), wall(0, 0.45))).toBe(true);
    expect(isOpen(ground(-30, 0), ground(0, 30, 0.7), wall(0, 0.7))).toBe(false);
  });

  it("spreads enemies out where there are none, but not under water", () => {
    const pool = [ground(-30, 0), ground(0, 30, -0.4), flat("lake_water.rsb", 0, 0, 30, 1.5)];
    const { info } = convertLevel(yard(...pool), { ...mission, enemies: [] }, around, "island").level;
    expect(info.theme).toBe("island");
    const x = info.spawns[0].x + 18;
    for (const spot of [info.spawns[1], ...info.guards, ...info.entries]) expect(spot.x).toBeLessThan(x + 2.5);
  });

  it("lets people wade through water and over indoor floors that aren't marked", () => {
    const [left, right] = [ground(-30, -4), ground(4, 30)];
    expect(isOpen(left, right)).toBe(false);
    expect(isOpen(left, right, ground(-4, 4, -0.4), flat("river_water.rsb", 0, -4, 4, 0.3))).toBe(true);
    expect(isOpen(left, right, ground(-4, 4, -0.4), flat("ice.rsb", 0, -4, 4, 0.3))).toBe(false);
    expect(isOpen(left, right, flat("shop_floor.rsb", 0, -4, 4, 0))).toBe(true);
  });
});
