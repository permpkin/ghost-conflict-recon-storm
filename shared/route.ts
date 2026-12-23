import type { Route } from "./map";
import { distance2d } from "./math";
import type { Point } from "./nav";

/** Where someone is on a route: heading for one point, going up or down the list. */
export interface Leg {
  to: number;
  step: 1 | -1;
}

/** Join a route at its nearest point, going the way of `before` if they were on it already. */
export function joinRoute({ points }: Route, at: Point, before: Leg | null = null): Leg {
  let to = 0;
  points.forEach((p, i) => {
    if (distance2d(at, p) < distance2d(at, points[to])) to = i;
  });
  return { to, step: before?.step ?? 1 };
}

/** The leg after reaching a point, or null at the end of a one-way route. */
export function nextLeg({ points, end }: Route, { to, step }: Leg): Leg | null {
  const on = to + step;
  if (points[on]) return { to: on, step };
  return end === "stay" ? null : { to: to - step, step: step === 1 ? -1 : 1 };
}
