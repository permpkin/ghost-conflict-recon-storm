import type { Shape } from "./model.ts";

type Placed = { shape: Shape; at: number[] };

/** Windows are left out, because the game has its own that can be broken. */
const GLASS = /humwindow|windshield/;

/**
 * Sorts the shapes of a vehicle into the parts that move by themselves: "body", "turret", "gun", and "wheel0" and up, from the
 * front, left then right. Each part is around its own middle, and its joint "at" says where that belongs above the ground.
 */
export function vehicleParts(shapes: readonly Placed[], scale = 1, back = 0): Map<string, Shape> {
  const roles = shapes.filter(({ shape }) => !GLASS.test(shape.name.toLowerCase())).map((placed) => ({ ...placed, role: roleOf(placed.shape.name) }));
  const rolling = roles.filter(({ role, shape }) => role.startsWith("wheel") || /track/i.test(shape.name));
  if (rolling.length === 0) throw new Error("It has neither wheels nor tracks");
  const ground = Math.min(...rolling.flatMap(({ shape, at }) => shape.points.map((p) => p[2] + at[2])));
  const parts = new Map<string, Shape>();
  for (const [role, list] of Map.groupBy(roles, (r) => r.role)) {
    const middle = role === "body" ? [0, 0, ground] : list[0].at;
    const [x, y, z] = middle.map((v) => v * scale);
    parts.set(role, {
      ...joined(role, list, middle, scale),
      joints: new Map([["at", [1, 0, 0, 0, 1, 0, 0, 0, 1, x - back, y, z - ground * scale]]]),
    });
  }
  return parts;
}

function roleOf(name: string): string {
  const wheel = /(left|right)wheel(\d)/i.exec(name);
  if (wheel) return `wheel${Number(wheel[2]) * 2 + (wheel[1].toLowerCase() === "left" ? 0 : 1)}`;
  return /turret/i.test(name) ? "turret" : /maingun/i.test(name) ? "gun" : "body";
}

function joined(name: string, list: readonly Placed[], middle: number[], scale: number): Shape {
  const points: number[][] = [];
  const parts = list.flatMap(({ shape, at }) => {
    const from = points.length;
    points.push(...shape.points.map((p) => p.map((v, i) => (v + at[i] - middle[i]) * scale)));
    return shape.parts.map((part) => ({ ...part, points: part.points.map((p) => p + from) }));
  });
  return { name, points, parts, joints: new Map() };
}
