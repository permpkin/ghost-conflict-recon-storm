import { expect, test } from "vitest";
import { findVantage } from "../client/vantage";
import { levelMap } from "../shared/level";
import { type GameMap, raycastWorld, terrainHeight } from "../shared/map";
import { buildMap } from "../shared/map-build";
import { BUILT_IN, BUILT_IN_IDS } from "../shared/maps";
import { tunnelPieces } from "./tunnel";

const UP = { x: 0, y: 1, z: 0 };

function expectOpen(map: GameMap): void {
  const { x, y, z, yaw } = findVantage(map);
  expect(y).toBeGreaterThan(terrainHeight(map, x, z) + 2);
  expect(raycastWorld(map, { x, y, z }, UP, 200)).toBeNull();
  expect(raycastWorld(map, { x, y, z }, { x: -Math.sin(yaw), y: 0, z: -Math.cos(yaw) }, 6)).toBeNull();
}

test.each(BUILT_IN_IDS)("the picture of %s is taken from above the ground, in the open", (id) => {
  expectOpen(buildMap(BUILT_IN[id]()));
});

test("ground far above or below zero doesn't bury the camera", () => {
  for (const height of [-40, 60]) {
    const map = buildMap(BUILT_IN.desert());
    map.heights = map.heights.map((h) => h + height);
    map.boxes = map.boxes.map((b) => ({ ...b, y: b.y + height }));
    expectOpen(map);
  }
});

test("a level with a tunnel is seen from outside it", () => {
  expectOpen(levelMap(tunnelPieces().level()));
});
