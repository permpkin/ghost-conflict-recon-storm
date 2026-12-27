import { parseOutfit } from "../../shared/loadout";
import { WEATHERS } from "../../shared/conditions";
import { isWind, parseSaved } from "../../shared/map-file";
import { isLevelId } from "../../shared/level";
import { JOBS } from "../../shared/jobs";
import { KIT_KINDS } from "../../shared/kits";
import { MODES, MOODS, SQUAD_SIZE } from "../../shared/protocol";
import { SQUAD_ROLES } from "../../shared/loadout";
import { ALL_BUTTONS } from "../../shared/soldier";
import { VEHICLE_KINDS } from "../../shared/vehicle";
import { OUTCOMES, type Part, type ReplayHeader, type ReplayMessage, REPLAY_VERSION } from "./format";

/**
 * Checks replays opened from files, which can hold anything. Everything has the right type and a sane size afterwards,
 * so nothing can hang the page or grow without end. What still doesn't fit together stops playback with a message.
 */
type Check = (v: unknown) => boolean;

const MOST_SOLDIERS = 512;
const MOST_VEHICLES = 128;
/** Larger than any coordinate, speed or time in the game. */
const FAR = 1e5;

const num = (lo = -FAR, hi = FAR): Check => (v) => typeof v === "number" && v >= lo && v <= hi;
const int = (lo: number, hi: number): Check => (v) => Number.isInteger(v) && num(lo, hi)(v);
const one = (...values: readonly unknown[]): Check => (v) => values.includes(v);
const text = (max: number): Check => (v) => typeof v === "string" && v.length <= max;
const orNull = (check: Check): Check => (v) => v === null || check(v);
const maybe = (check: Check): Check => (v) => v === undefined || check(v);
const list = (check: Check, max: number): Check => (v) => Array.isArray(v) && v.length <= max && v.every(check);
const tuple = (...checks: Check[]): Check => (v) => Array.isArray(v) && v.length === checks.length && checks.every((c, i) => c(v[i]));
/** Fields it doesn't name are let through, and nothing reads them. */
const object = (shape: Record<string, Check>): Check => (v) =>
  typeof v === "object" && v !== null && Object.entries(shape).every(([key, check]) => check((v as Record<string, unknown>)[key]));

const any = num();
const bit = one(0, 1);
const yes = one(undefined, true, false);
const team = one(0, 1);
const count = int(0, 1e9);
const soldier = int(0, MOST_SOLDIERS - 1);
const vehicle = int(0, MOST_VEHICLES - 1);
const point = object({ x: any, y: any, z: any });
const triple = tuple(any, any, any);
/** Ticks since the row was last right, and between updates. */
const pace = [int(0, 1e9), int(1, 64)];

const soldierFields = [
  soldier, any, any, any, any, any, one(0, 1, 2), one(0, 1, 2), int(0, ALL_BUTTONS), any, count, bit, any,
  any, any, any, any, any, any, any, any, bit, one(0, 1, 2, 3), any, any, int(-MOST_SOLDIERS, MOST_SOLDIERS),
];
const soldierRows = [
  tuple(...soldierFields, int(0, 7), int(0, 99), ...pace),
  // From before grenades could be seen on people, and from before anyone could have an injured limb.
  tuple(...soldierFields, int(0, 7), ...pace),
  tuple(...soldierFields, ...pace),
];
const vehicleRow = tuple(
  vehicle, int(0, VEHICLE_KINDS.length - 1), any, any, any, any, any, any, any, any, any, one(0, 1, 2, 3),
  list(orNull(soldier), 16), int(0, 255), int(0, 65535), ...pace,
);
const kit = int(0, KIT_KINDS.length - 1);
const arms = object({
  stock: list(count, 64),
  loads: list(tuple(soldier, kit, any), MOST_SOLDIERS),
  guns: list(tuple(count, kit, any, any, any, any, any, any, any, any, orNull(soldier)), 256),
});
/** What enemies know, what they are busy with, and the boxes they carry. */
const alerts = list(tuple(soldier, any, any, any, int(0, MOODS.length - 1), orNull(num(0, 1000)), orNull(any), num(0, 1)), MOST_SOLDIERS);
const jobs = list(tuple(soldier, int(0, JOBS.length - 1), bit, any, any, orNull(any), orNull(count)), 2 * MOST_SOLDIERS);
const postures = list(tuple(soldier, one(1, 2)), MOST_SOLDIERS);
const cargo = list(tuple(count, any, any, any, orNull(soldier)), 256);
const cells = list(int(0, 65535), 65536);
const ground = list(tuple(int(0, 1e6), num(0, 1000)), 100_000);
const zone = one("head", "body", "legs");

const EVENTS: Record<string, Check> = {
  shot: object({ id: soldier, from: triple, to: triple, hit: text(20), mounted: yes, quiet: maybe(num(0, 1000)) }),
  launch: object({ id: soldier, from: point, v: point }),
  gun: object({ did: one("placed", "wrecked"), kit, at: point }),
  hit: object({ id: soldier, by: soldier, zone, dmg: any, at: triple, dir: triple, force: num(0, 1000) }),
  down: object({ id: soldier, by: soldier, dead: one(true, false), zone }),
  revived: object({ id: soldier, by: soldier }),
  throw: object({ id: soldier }),
  shout: object({ id: soldier }),
  radio: object({ id: soldier, sent: one(true, false) }),
  clear: object({ id: soldier }),
  break: object({ piece: count, cells, fell: cells, push: point, origin: maybe(point) }),
  blast: object({ at: point, radius: num(0, 50), by: soldier }),
  dig: object({ rows: ground }),
  bump: object({ piece: count, at: point, push: point }),
};
const tagged = (key: string, kinds: Record<string, Check>): Check => (v) => {
  const kind = (v as Record<string, unknown> | null)?.[key];
  return typeof kind === "string" && Object.hasOwn(kinds, kind) && kinds[kind](v);
};

const outfit: Check = (v) => {
  if (!object({ primary: text(40), secondary: text(40), model: text(40), camo: text(40), tone: text(40), silencer: maybe(text(40)) })(v)) return false;
  // Older recordings say nothing about silencers.
  const { primary, secondary, model, camo, tone, silencer = "off" } = v as Record<string, string>;
  return parseOutfit([primary, secondary, model, camo, tone, silencer].join()) !== null;
};
const recruit = object({
  id: soldier, team, role: one(...SQUAD_ROLES), outfit, name: text(64), squad: maybe(int(0, MOST_SOLDIERS / SQUAD_SIZE)), radio: yes,
  wave: maybe(object({ skill: num(0, 1) })),
});
const recruits = list(recruit, MOST_SOLDIERS);
const snap = {
  tick: count, s: list((v) => soldierRows.some((check) => check(v)), MOST_SOLDIERS), v: list(vehicleRow, MOST_VEHICLES),
  g: maybe(list(tuple(count, any, any, any), 512)), k: maybe(arms), a: maybe(alerts), j: maybe(jobs), w: maybe(postures), c: maybe(cargo), e: maybe(list(tagged("k", EVENTS), 20_000)),
};
const message = tagged("t", {
  // Soldiers are looked up by their place in the list.
  roster: object({ soldiers: (v) => recruits(v) && (v as { id: number }[]).every((r, i) => r.id === i) }),
  recruits: object({ soldiers: recruits }),
  scenery: object({ rows: list(tuple(count, (v) => typeof v === "string" && /^[0-9a-f]{0,16384}$/.test(v), any, any), 20_000), ground }),
  players: object({ players: list(object({ id: count, name: text(64), team }), 256) }),
  mine: object({ id: orNull(soldier) }),
  snap: object(snap),
});
const part = object({ key: list(message, 16), messages: list(message, 5000) });

const levelRef: Check = (v) =>
  object({
    name: text(100),
    level: (id) => typeof id === "string" && isLevelId(id),
    edit: maybe((edit) => {
      const checked = parseSaved(edit);
      return "file" in checked && "level" in checked.file;
    }),
    stamp: maybe(num(0, 1e15)),
    hour: maybe(num(0, 24)),
    weather: maybe(one(...WEATHERS)),
    wind: maybe(isWind),
  })(v);
const map: Check = (v) => typeof v === "object" && v !== null && ("level" in v ? levelRef(v) : "file" in parseSaved(v));

const span = object({ from: count, to: count, bytes: int(1, 2 ** 28) });
const header = object({
  version: one(REPLAY_VERSION), mode: one(...MODES), title: text(100), you: count, team, at: num(0, 8.64e15),
  outcome: one(...OUTCOMES), from: count, to: count, deaths: list(count, 10_000), map, parts: list(span, 1000),
});

/** Checks that the parts follow each other without gaps, too. */
export function isHeader(v: unknown): v is ReplayHeader {
  if (!header(v)) return false;
  const { parts, from, to } = v as ReplayHeader;
  return parts.length > 0 && parts[0].from === from && parts.at(-1)!.to === to && parts.every((p, i) => p.from <= p.to && (i === 0 || p.from === parts[i - 1].to));
}

const ticksOf = (messages: ReplayMessage[]) => messages.flatMap((m) => (m.t === "snap" ? [m.tick] : []));

/** The first snapshot anyone sees has to be complete, and time only goes forward. */
export function isPart(v: unknown, { from, to }: { from: number; to: number }): v is Part {
  if (!part(v)) return false;
  const { key, messages } = v as Part;
  const first = [...key, ...messages].find((m) => m.t === "snap");
  if (key.every((m) => m.t !== "roster") || !first?.g || !first.k) return false;
  const ticks = ticksOf([...key, ...messages]);
  return ticks.every((t, i) => t >= from && t <= to && (i === 0 || t > ticks[i - 1]));
}
