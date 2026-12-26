import type { MapFile } from "./map-file";
import { lerp } from "./math";
import type { LevelRef } from "./protocol";
import type { Wind } from "./wind";

/** What a match can have in place of the map's own time and weather. */
export const TIMES = { midnight: 0, sunrise: 6.25, midday: 12, sunset: 17.75 } as const;
export type Time = keyof typeof TIMES;
export const TIME_NAMES: Record<Time, string> = { midnight: "Midnight", sunrise: "Sunrise", midday: "Midday", sunset: "Sunset" };

export const WEATHERS = ["sunny", "cloudy", "fog", "lightRain", "heavyRain", "lightSnow", "heavySnow", "sandstorm", "wind"] as const;
export type Weather = (typeof WEATHERS)[number];

export interface Climate {
  name: string;
  /** How far people see and hear compared with a calm, clear day. */
  sight: number;
  hearing: number;
  /** Share of the direct light that gets through the clouds. */
  sun: number;
  /** How much of the sky is clouded over, 0 to 1. */
  cloud: number;
  /** Distance to where the haze hides everything, compared with what the map has. */
  far: number;
  /** Colour of the haze by day, and how much of it takes the place of the map's own. */
  haze: number;
  hazy: number;
  /** What the air is full of, and how thick, 0 to 1. */
  falls?: { kind: "rain" | "snow" | "sand"; amount: number };
  /** How wet the ground is, and how much of it lies under snow. */
  wet: number;
  snow: number;
  /** Least wind it comes with, in metres per second. */
  wind: number;
}

const FAIR = { sight: 1, hearing: 1, sun: 1, cloud: 0, far: 1, haze: 0xb8bec0, hazy: 0, wet: 0, snow: 0, wind: 0 };
export const CLIMATES: Record<Weather, Climate> = {
  sunny: { ...FAIR, name: "Sunny", far: 1.25 },
  cloudy: { ...FAIR, name: "Cloudy", sun: 0.35, cloud: 1, hazy: 0.35 },
  fog: { ...FAIR, name: "Fog", sight: 0.45, sun: 0.2, cloud: 1, far: 0.4, haze: 0xb4babb, hazy: 0.75 },
  lightRain: { ...FAIR, name: "Light rain", sight: 0.85, hearing: 0.85, sun: 0.3, cloud: 1, far: 0.8, haze: 0x9aa3a8, hazy: 0.6, wet: 0.5, falls: { kind: "rain", amount: 0.35 } },
  heavyRain: { ...FAIR, name: "Heavy rain", sight: 0.65, hearing: 0.55, sun: 0.12, cloud: 1, far: 0.55, haze: 0x7f898e, hazy: 0.8, wet: 1, wind: 7, falls: { kind: "rain", amount: 1 } },
  lightSnow: { ...FAIR, name: "Light snow", sight: 0.85, hearing: 0.95, sun: 0.4, cloud: 1, far: 0.8, haze: 0xc2c9ce, hazy: 0.7, snow: 0.6, falls: { kind: "snow", amount: 0.35 } },
  heavySnow: { ...FAIR, name: "Heavy snow", sight: 0.5, hearing: 0.75, sun: 0.15, cloud: 1, far: 0.45, haze: 0xb9c1c7, hazy: 0.9, snow: 1, wind: 7, falls: { kind: "snow", amount: 1 } },
  sandstorm: { ...FAIR, name: "Sandstorm", sight: 0.4, hearing: 0.6, sun: 0.2, cloud: 1, far: 0.33, haze: 0xb98a55, hazy: 0.95, wind: 13, falls: { kind: "sand", amount: 1 } },
  wind: { ...FAIR, name: "Heavy wind", hearing: 0.6, cloud: 0.4, wind: 14, falls: { kind: "sand", amount: 0.2 } },
};

/** Without any weather of its own, a map is just as it was made. */
const PLAIN: Climate = { ...FAIR, name: "" };
export const climateOf = ({ weather }: { weather?: Weather }): Climate => (weather ? CLIMATES[weather] : PLAIN);

/** What whoever opens a match asked for. Null leaves it to the map. */
export interface Conditions {
  time: Time | null;
  weather: Weather | null;
}
export const AS_MADE: Conditions = { time: null, weather: null };

/** The names of these choices in addresses are `time` and `weather`. */
export const conditionsIn = (query: URLSearchParams): Conditions => ({
  time: (Object.keys(TIMES) as Time[]).find((t) => t === query.get("time")) ?? null,
  weather: WEATHERS.find((w) => w === query.get("weather")) ?? null,
});

/** The same map or level at another time and in other weather. It says so itself, and so does every replay of it. */
export function under<T extends MapFile | LevelRef>(map: T, { time, weather }: Conditions): T {
  return { ...map, ...(time && { hour: TIMES[time] }), ...(weather && { weather }) };
}

/** The map's own wind, or as much as the weather brings. */
export function windIn<T extends { wind: Wind; weather?: Weather }>(map: T): T {
  return { ...map, wind: { ...map.wind, speed: Math.max(map.wind.speed, climateOf(map).wind) } };
}

/** How far AI sees at this much daylight, compared with noon. */
export const nightSight = (daylight: number) => lerp(0.55, 1, daylight);
