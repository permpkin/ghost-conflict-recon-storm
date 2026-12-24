import { VehicleStatus } from "../shared/fleet";
import { KITS } from "../shared/kits";
import type { Vec3 } from "../shared/math";
import type { GunRow, Station } from "../shared/protocol";
import { seatPoint, VEHICLES } from "../shared/vehicle";
import { gunOfRow } from "./arsenal-view";
import type { CarState } from "./vehicle-view";

/** Guns and vehicles as they are drawn now. */
export interface Surroundings {
  cars: readonly CarState[];
  guns: readonly GunRow[];
}

/** Something under the reticle that teammates can be sent to. */
export type Offer = { kind: "man"; on: number } | { kind: "ride"; on: number; seats: number[] };

/** Extra room for error when pointing, for each metre away. */
const SLACK = 0.02;

/** How far a sight line passes from a point, or Infinity when it is behind or past `reach`. */
function missBy(from: Vec3, dir: Vec3, reach: number, p: Vec3): number {
  const t = (p.x - from.x) * dir.x + (p.y - from.y) * dir.y + (p.z - from.z) * dir.z;
  if (t < 1 || t > reach) return Infinity;
  return Math.hypot(from.x + dir.x * t - p.x, from.y + dir.y * t - p.y, from.z + dir.z * t - p.z) - t * SLACK;
}

/**
 * The gun or vehicle a player points at, if anyone could be sent there. `isMate` tells who may be moved out of the way:
 * AI on the player's own team.
 */
export function offerInSight(
  { from, dir }: { from: Vec3; dir: Vec3 },
  reach: number,
  { cars, guns }: Surroundings,
  mine: number | null,
  isMate: (id: number) => boolean,
  isFoe: (id: number) => boolean,
): Offer | null {
  let best: Offer | null = null;
  let bestMiss = 0;
  for (const row of guns) {
    const [id, , x, y, z, , , , , rounds, gunner] = row;
    const miss = missBy(from, dir, reach + 1.5, { x, y: y + KITS[gunOfRow(row).kind].pivot * 0.6, z }) - 0.75;
    if (miss >= bestMiss || rounds === 0 || (gunner !== null && !isMate(gunner))) continue;
    best = { kind: "man", on: id };
    bestMiss = miss;
  }
  cars.forEach((car, on) => {
    const { half } = VEHICLES[car.kind].hull;
    const miss = missBy(from, dir, reach + half.z, { x: car.x, y: car.y + 0.4, z: car.z }) - (half.x + half.z) / 2;
    if (miss >= bestMiss || car.status !== VehicleStatus.Fine) return;
    if (car.seats.some((id) => id !== null && (id === mine || isFoe(id)))) return;
    const empty = car.seats.flatMap((id, seat) => (id === null ? [seat] : []));
    const held = car.seats.flatMap((id, seat) => (id !== null && isMate(id) ? [seat] : []));
    if (empty.length + held.length === 0) return;
    best = { kind: "ride", on, seats: [...empty, ...held] };
    bestMiss = miss;
  });
  return best;
}

/** Where a station's marker goes. Null once it is gone. */
export function placeOf(station: Station, { cars, guns }: Surroundings): Vec3 | null {
  if (station.kind === "man") {
    const row = guns.find((g) => g[0] === station.on);
    return row ? { x: row[2], y: row[3], z: row[4] } : null;
  }
  const car = cars[station.on];
  if (!car || car.status !== VehicleStatus.Fine) return null;
  const p = station.seat === null ? car : seatPoint(car, car.kind, station.seat);
  return { x: p.x, y: car.y + 0.7, z: p.z };
}

/** Whether a soldier is already behind that gun, or aboard that vehicle. */
export function isManned(station: Station, id: number, { cars, guns }: Surroundings): boolean {
  if (station.kind === "man") return guns.some((g) => g[0] === station.on && g[10] === id);
  return cars[station.on]?.seats.includes(id) ?? false;
}

/** What a marker tells people to do there. */
export function instruction(station: Station, { cars, guns }: Surroundings): string {
  if (station.kind === "man") {
    const row = guns.find((g) => g[0] === station.on);
    return row ? `Man the ${KITS[gunOfRow(row).kind].label}!` : "Man the gun!";
  }
  const { kind } = cars[station.on];
  if (station.seat === null) return `Get in the ${kind}!`;
  return station.seat === 0 ? `Drive the ${kind}!` : `Get in the ${kind}: ${VEHICLES[kind].seats[station.seat].name}`;
}

/** Whether this gun is a mortar, which has no direction to watch. */
export function lobs(gun: number, { guns }: Surroundings): boolean {
  const row = guns.find((g) => g[0] === gun);
  return row !== undefined && KITS[gunOfRow(row).kind].fires.lob !== undefined;
}
