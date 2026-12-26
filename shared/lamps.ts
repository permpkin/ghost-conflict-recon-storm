import { LANTERN, type MapItem } from "./items";
import type { GameMap } from "./map";
import { hasLineOfSight } from "./map";
import { isDark } from "./sun";
import { clamp, type Vec3 } from "./math";
import { solidsAround } from "./solids";

export type LampKind = "street" | "flood";

/** A light on a post. Shooting its glass or bringing down the post puts it out. */
export interface Lamp extends Vec3 {
  kind: LampKind;
  /** Which way a floodlight points. */
  yaw: number;
}

interface Beam {
  /** Half the angle of its cone, in radians. */
  angle: number;
  /** Down from level. */
  tilt: number;
  /** How far it lights things up, in metres. */
  reach: number;
}

export const LAMPS: Record<LampKind, Beam> = {
  street: { angle: 1.15, tilt: Math.PI / 2, reach: 13 },
  flood: { angle: 0.5, tilt: 0.4, reach: 34 },
};
/** The light on a gun, and those at the front of a vehicle. */
export const TORCH: Beam = { angle: 0.3, tilt: 0, reach: 24 };
export const HEADLIGHTS: Beam = { angle: 0.5, tilt: 0.08, reach: 38 };

export const isLamp = (kind: MapItem["kind"]): kind is "lamp" | "floodlight" => kind === "lamp" || kind === "floodlight";

/** The lamps among a map's objects, where `itemBoxes` puts their glass. */
export function lampsOf(items: readonly MapItem[], bottom: (item: MapItem) => number): Lamp[] {
  return items.filter((i) => isLamp(i.kind)).map((i) => ({
    kind: i.kind === "lamp" ? "street" : "flood",
    x: i.x, y: bottom(i) + i.h + LANTERN.high / 2, z: i.z,
    // A turn of 0 faces south, like doors do.
    yaw: Math.PI + (i.turn * Math.PI) / 2,
  }));
}

export function beamOf({ kind, yaw }: Lamp): Vec3 {
  const { tilt } = LAMPS[kind];
  return { x: -Math.sin(yaw) * Math.cos(tilt), y: -Math.sin(tilt), z: -Math.cos(yaw) * Math.cos(tilt) };
}

export const isWhole = (map: GameMap, lamp: Lamp): boolean =>
  solidsAround(map, lamp.x, lamp.z, 0).some((b) => b.kind === "glass" && Math.abs(b.x - lamp.x) < 0.05 && Math.abs(b.z - lamp.z) < 0.05 && Math.abs(b.y - lamp.y) < 0.1);

/** How much lamps brighten a place, from 0 to 1. */
export function lampLight(map: GameMap, at: Vec3): number {
  if (map.lamps.length === 0 || !isDark(map)) return 0;
  let best = 0;
  for (const lamp of map.lamps) {
    const { reach, angle } = LAMPS[lamp.kind];
    const [dx, dy, dz] = [at.x - lamp.x, at.y - lamp.y, at.z - lamp.z];
    const d = Math.hypot(dx, dy, dz);
    if (d >= reach) continue;
    const dir = beamOf(lamp);
    const off = Math.acos(clamp((dx * dir.x + dy * dir.y + dz * dir.z) / Math.max(d, 0.01), -1, 1));
    const light = (1 - (d / reach) ** 2) * clamp((angle - off) / (angle * 0.3), 0, 1);
    if (light <= best || !isWhole(map, lamp)) continue;
    // From beside the lamp, because its own post is in the way of everything below.
    const out = LANTERN.across / Math.max(Math.hypot(dx, dz), LANTERN.across);
    if (hasLineOfSight(map, { x: lamp.x + dx * out, y: lamp.y, z: lamp.z + dz * out }, at)) best = light;
  }
  return best;
}

/** Whether someone with a torch on has a spot in its beam. */
export function inTorchlight(holder: Vec3 & { yaw: number }, at: Vec3): boolean {
  const [dx, dz] = [at.x - holder.x, at.z - holder.z];
  const d = Math.hypot(dx, dz);
  return d < TORCH.reach && -Math.sin(holder.yaw) * dx - Math.cos(holder.yaw) * dz > d * Math.cos(TORCH.angle);
}
