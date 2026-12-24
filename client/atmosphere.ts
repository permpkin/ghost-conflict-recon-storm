import * as THREE from "three";
import type { LevelInfo } from "../shared/level";
import type { Biome } from "../shared/map";
import { daylight, sunDirection, sunHeight } from "../shared/map-build";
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
  };
}

/** The air of a converted level, which has its own fog. The light in it was painted for a sun high in the sky. */
export function levelAir({ hour, fog }: LevelInfo): Atmosphere {
  const air = atmosphere("forest", hour);
  const toSun = air.toSun.clone().setY(0).normalize().multiplyScalar(0.45).setY(0.9).setLength(air.toSun.length());
  return { ...air, haze: new THREE.Color(fog.color), near: fog.near, far: fog.far, toSun };
}
