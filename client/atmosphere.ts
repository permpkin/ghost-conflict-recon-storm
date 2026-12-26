import * as THREE from "three";
import { type Climate, climateOf } from "../shared/conditions";
import type { LevelInfo } from "../shared/level";
import type { Biome, GameMap } from "../shared/map";
import { daylight, sunDirection, sunHeight } from "../shared/sun";
import { clamp, lerp } from "../shared/math";

interface Palette {
  /** Fog, and the sky where it meets the ground. */
  haze: number;
  zenith: number;
  cloud: number;
  sun: number;
  sunPower: number;
  /** Light from above and bounced from below. */
  sky: number;
  ground: number;
  fill: number;
  /** Where the fog hides everything, in metres. */
  far: number;
}

const DAY: Record<Biome, Palette> = {
  desert: {
    haze: 0xd9a878, zenith: 0xa29ca2, cloud: 0xeebc95, sun: 0xffd3a0, sunPower: 2.5,
    sky: 0xf2cfa6, ground: 0x7a5c3c, fill: 1.5, far: 150,
  },
  forest: {
    haze: 0xaeb8ac, zenith: 0x87949a, cloud: 0xd2d6cd, sun: 0xfff0d2, sunPower: 2.1,
    sky: 0xc6d2ca, ground: 0x4c5238, fill: 1.5, far: 108,
  },
  swamp: {
    haze: 0x919a84, zenith: 0x767f7b, cloud: 0xb0b49e, sun: 0xf4e8c4, sunPower: 1.7,
    sky: 0xb0bca6, ground: 0x3f4430, fill: 1.5, far: 88,
  },
  city: {
    haze: 0xa4a7a9, zenith: 0x7a8188, cloud: 0xc4c4c2, sun: 0xf6f0e6, sunPower: 1.8,
    sky: 0xbcc4cc, ground: 0x55524c, fill: 1.5, far: 125,
  },
};
const NIGHT: Omit<Palette, "far"> = {
  haze: 0x26323f, zenith: 0x0c121b, cloud: 0x334151, sun: 0xa9c2ea, sunPower: 1.25,
  sky: 0x7089a8, ground: 0x2a3036, fill: 1.45,
};

export interface Atmosphere {
  haze: THREE.Color;
  zenith: THREE.Color;
  cloud: THREE.Color;
  sun: THREE.Color;
  sunPower: number;
  sky: THREE.Color;
  ground: THREE.Color;
  fill: number;
  near: number;
  far: number;
  /** Offset of the sun, or the moon at night, from what it lights. */
  toSun: THREE.Vector3;
  /** 0 to 1. */
  stars: number;
  /** How much of the sky is clouded over, 0 to 1. */
  overcast: number;
}

/** Light, sky and fog for one landscape at one time of day. */
export function atmosphere(biome: Biome, hour: number): Atmosphere {
  const day = DAY[biome];
  const light = daylight(hour);
  const height = sunHeight(hour);
  // Warm light while the sun is low.
  const low = light * (1 - THREE.MathUtils.smoothstep(Math.abs(height), 0.05, 0.45));
  const mix = (key: "haze" | "zenith" | "cloud" | "sun" | "sky" | "ground", warm: number, share: number) =>
    new THREE.Color(NIGHT[key])
      .lerp(new THREE.Color(day[key]), key === "sun" ? light : 0.06 + light * 0.94)
      .lerp(new THREE.Color(warm), low * share);
  const far = day.far * lerp(0.8, 1, light);
  const { x, y, z } = sunDirection(hour);
  return {
    haze: mix("haze", 0xd08c5e, 0.42),
    zenith: mix("zenith", 0x6e6478, 0.4),
    cloud: mix("cloud", 0xf0a070, 0.6),
    sun: mix("sun", 0xff9a4e, 0.6),
    sunPower: lerp(NIGHT.sunPower, day.sunPower, light),
    sky: mix("sky", 0xc89a8a, 0.35),
    ground: mix("ground", 0x5a4030, 0.3),
    fill: lerp(NIGHT.fill, day.fill, light),
    near: far * 0.13,
    far,
    toSun: new THREE.Vector3(x, y, z).multiplyScalar(64),
    stars: clamp(1 - light * 2.5, 0, 1) * (biome === "city" || biome === "swamp" ? 0.4 : 1),
    overcast: 0,
  };
}

/** The air of a map in the weather of the match. */
export function airOf(map: GameMap): Atmosphere {
  return weathered(map.level ? levelAir(map.level.info, map.hour) : atmosphere(map.biome, map.hour), climateOf(map), map.hour);
}

/** How much colour is left of a haze by night. */
const NIGHT_HAZE = new THREE.Color(0x26323f);
/** Nobody could play in thicker air than this. In metres. */
const THICKEST = 32;

function weathered(air: Atmosphere, climate: Climate, hour: number): Atmosphere {
  const light = daylight(hour);
  const veil = new THREE.Color(climate.haze).lerp(NIGHT_HAZE, (1 - light) * 0.93);
  // What is left of a low sun.
  if (climate.hazy > 0) veil.lerp(air.haze, 0.25 * light);
  const [haze, zenith, cloud] = [air.haze, air.zenith, air.cloud].map((c, i) => c.clone().lerp(veil, i === 0 ? climate.hazy : climate.cloud * 0.8 * climate.hazy));
  const far = climate.far < 1 ? Math.max(Math.min(THICKEST, air.far), air.far * climate.far) : air.far * climate.far;
  return {
    ...air, haze, zenith, cloud,
    sunPower: air.sunPower * climate.sun,
    // Clouds spread the light they hold back.
    fill: air.fill * lerp(1.3, 1, climate.sun),
    sky: air.sky.clone().lerp(veil, climate.hazy * 0.4),
    near: climate.far < 1 ? far * Math.max(0.03, 0.13 * climate.far) : air.near,
    far,
    stars: air.stars * (1 - climate.cloud),
    overcast: climate.cloud,
  };
}

/** How the light painted into a converted level changes for the time and weather of the match. */
export function paintedLight(map: GameMap): THREE.Color {
  const made = map.level?.info.hour ?? map.hour;
  if (made === map.hour && !map.weather) return new THREE.Color(1, 1, 1);
  const tone = (hour: number) => {
    const light = daylight(hour);
    const low = light * (1 - THREE.MathUtils.smoothstep(Math.abs(sunHeight(hour)), 0.05, 0.45));
    return new THREE.Color(0.13, 0.18, 0.3).lerp(new THREE.Color(1, 1, 1), light).lerp(new THREE.Color(1, 0.68, 0.45), low * 0.6);
  };
  const [from, to] = [tone(made), tone(map.hour)];
  const dim = lerp(0.72, 1, climateOf(map).sun);
  const change = (a: number, b: number) => Math.min(3, b / a) * dim;
  return new THREE.Color(change(from.r, to.r), change(from.g, to.g), change(from.b, to.b));
}

/** The air of a converted level, which has its own fog. The light in it was painted for a sun high in the sky. */
export function levelAir({ hour: made, fog }: LevelInfo, hour = made): Atmosphere {
  const air = atmosphere("forest", hour);
  const toSun = air.toSun.clone().setY(0).normalize().multiplyScalar(0.45).setY(0.9).setLength(air.toSun.length());
  const haze = hour === made ? new THREE.Color(fog.color) : air.haze;
  return { ...air, haze, near: fog.near, far: fog.far, toSun };
}
