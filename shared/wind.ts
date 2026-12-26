import { clamp } from "./math";

/** The same everywhere on the map for the whole match. */
export interface Wind {
  /** Metres per second. */
  speed: number;
  /** Where it blows to, in degrees clockwise from the top of the map. */
  toward: number;
}

/** For maps that don't say, such as those saved before there was wind. */
export const USUAL_WIND: Wind = { speed: 3, toward: 60 };
export const MAX_WIND = 15;

const POINTS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"] as const;
/** What a match can be set up with. Anything else is up to the map. */
export const WIND_SPEEDS = [[0, "None"], [2, "Light, 2 m/s"], [5, "Fresh, 5 m/s"], [9, "Strong, 9 m/s"], [14, "Storm, 14 m/s"]] as const;
export const WIND_WAYS = POINTS.map((name, i) => [i * 45, `Toward ${name}`] as const);

export const compassPoint = (degrees: number): string => POINTS[Math.round((((degrees % 360) + 360) % 360) / 45) % 8];

/** Metres per second along x and z. */
export function windVector({ speed, toward }: Wind): { x: number; z: number } {
  const a = (toward * Math.PI) / 180;
  return { x: Math.sin(a) * speed, z: -Math.cos(a) * speed };
}

/** A number from an address, or null when it is missing or isn't one. */
function numberIn(text: string | null, most: number): number | null {
  const n = text === null || text.trim() === "" ? NaN : Number(text);
  return Number.isFinite(n) ? clamp(n, 0, most) : null;
}

/** What whoever opens the match asked for. Null leaves that part to the map. */
export const windChoice = (query: URLSearchParams) => ({
  speed: numberIn(query.get("wind"), MAX_WIND),
  toward: numberIn(query.get("windway"), 360),
});

/** The wind of a match: the map's own, with whatever was asked for in its place. */
export function windOf(own: Wind, asked: ReturnType<typeof windChoice>): Wind {
  return { speed: asked.speed ?? own.speed, toward: asked.toward ?? own.toward };
}
