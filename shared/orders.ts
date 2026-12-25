import type { Vec3 } from "./math";
import type { Order } from "./protocol";

/** A standing order for an AI soldier. */
export interface Command {
  kind: Order;
  by: number;
  x: number;
  /** Height of the spot, which tells floors above each other apart. */
  y?: number;
  z: number;
  /** Which way to watch at the end. */
  yaw: number | null;
  /** The gun, vehicle or enemy it is about, and the seat. Any seat will do when that is null. */
  on: number | null;
  seat: number | null;
  /** Where to go after that, in order. Only `go` has any. */
  later: Vec3[];
}

export const followOrder = (by: number): Command => ({ kind: "follow", by, x: 0, z: 0, yaw: null, on: null, seat: null, later: [] });

/** The last place an order leads to. */
export const endOf = (c: Command): { x: number; z: number } => c.later.at(-1) ?? c;

/** Whether an AI driver was told to drive, and so stays at the wheel when a player gets in. */
export const keepsWheel = ({ kind, seat }: { kind: Order; seat: number | null }): boolean =>
  kind === "go" || kind === "hold" || (kind === "ride" && seat === 0);
