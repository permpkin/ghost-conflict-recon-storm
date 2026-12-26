import { VehicleStatus } from "../shared/fleet";
import { isTuckedAway } from "../shared/haul";
import { KITS } from "../shared/kits";
import type { GameMap } from "../shared/map";
import type { Vec3 } from "../shared/math";
import type { GunRow, Station } from "../shared/protocol";
import { Life } from "../shared/soldier";
import { seatPoint, VEHICLES } from "../shared/vehicle";
import { gunOfRow } from "./arsenal-view";
import type { SoldierState } from "./soldier-view";
import type { CarState } from "./vehicle-view";

/** Guns, vehicles and people as they are drawn now. */
export interface Surroundings {
  map: GameMap;
  cars: readonly CarState[];
  guns: readonly GunRow[];
  /** By soldier id. */
  people: readonly SoldierState[];
  /** Enemies who have noticed somebody, and can't be crept up on. */
  alarmed: ReadonlySet<number>;
}

/** Something under the reticle that teammates can be sent to. */
export type Offer = { kind: "man"; on: number } | { kind: "grab"; on: number } | { kind: "hide"; on: number } | { kind: "ride"; on: number; seats: number[] };

/** Extra room for error when pointing, for each metre away. */
const SLACK = 0.02;
/** Teammates are sent to grab an enemy, or hide a body, up to this far away. */
const GRAB_ORDER_RANGE = 80;

/** How far a sight line passes from a point, or Infinity when it is behind or past `reach`. */
export function missBy(from: Vec3, dir: Vec3, reach: number, p: Vec3): number {
  const t = (p.x - from.x) * dir.x + (p.y - from.y) * dir.y + (p.z - from.z) * dir.z;
  if (t < 1 || t > reach) return Infinity;
  return Math.hypot(from.x + dir.x * t - p.x, from.y + dir.y * t - p.y, from.z + dir.z * t - p.z) - t * SLACK;
}

/**
 * The gun, vehicle, enemy or body a player points at, if anyone could be sent there. `isMate` tells who may be moved out of the way:
 * AI on the player's own team.
 */
export function offerInSight(
  { from, dir }: { from: Vec3; dir: Vec3 },
  reach: number,
  { map, cars, guns, people, alarmed }: Surroundings,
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
  people.forEach((s, on) => {
    if (isFoe(on) && !s.hidden && s.life === Life.Dead && !isTuckedAway(map, s)) {
      const miss = missBy(from, dir, Math.min(reach + 1, GRAB_ORDER_RANGE), { x: s.x, y: s.y + 0.2, z: s.z }) - 0.8;
      if (miss >= bestMiss) return;
      best = { kind: "hide", on };
      bestMiss = miss;
      return;
    }
    if (!isFoe(on) || s.hidden || s.life !== Life.Active || s.ride || s.hands || alarmed.has(on)) return;
    // Someone a teammate already holds can be killed. A person's prisoner is theirs to deal with.
    if (s.grip !== 0 && !(s.grip < 0 && isMate(-s.grip - 1))) return;
    const miss = missBy(from, dir, Math.min(reach, GRAB_ORDER_RANGE), { x: s.x, y: s.y + 1.1, z: s.z }) - 0.55;
    if (miss >= bestMiss) return;
    best = { kind: "grab", on };
    bestMiss = miss;
  });
  return best;
}

/** Where a station's marker goes. Null once it is gone. */
export function placeOf(station: Station, { cars, guns, people }: Surroundings): Vec3 | null {
  if (station.kind === "grab" || station.kind === "hide") {
    const s = people[station.on];
    return s && !s.hidden && s.life === (station.kind === "grab" ? Life.Active : Life.Dead) ? { x: s.x, y: s.y, z: s.z } : null;
  }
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
  if (station.kind === "grab" || station.kind === "hide") return false;
  if (station.kind === "man") return guns.some((g) => g[0] === station.on && g[10] === id);
  return cars[station.on]?.seats.includes(id) ?? false;
}

/** What a marker tells people to do there. */
export function instruction(station: Station, { cars, guns, people }: Surroundings): string {
  if (station.kind === "grab") return people[station.on]?.grip ? "Kill them!" : "Grab them!";
  if (station.kind === "hide") return "Hide the body!";
  if (station.kind === "man") {
    const row = guns.find((g) => g[0] === station.on);
    return row ? `Man the ${KITS[gunOfRow(row).kind].label}!` : "Man the gun!";
  }
  const { called, seats } = VEHICLES[cars[station.on].kind];
  if (station.seat === null) return `Get in the ${called}!`;
  return station.seat === 0 ? `Drive the ${called}!` : `Get in the ${called}: ${seats[station.seat].name}`;
}

/** Whether this gun is a mortar, which has no direction to watch. */
export function lobs(gun: number, { guns }: Surroundings): boolean {
  const row = guns.find((g) => g[0] === gun);
  return row !== undefined && KITS[gunOfRow(row).kind].fires.lob !== undefined;
}
