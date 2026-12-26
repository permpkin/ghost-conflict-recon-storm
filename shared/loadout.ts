/** What a player can pick for each soldier of their squad. To add a gun, model, camouflage or skin, add it to its list here. */

import type { CalibreId } from "./ballistics";

export type Role = "assault" | "gunner" | "sniper" | "medic";
export const SQUAD_ROLES: readonly Role[] = ["assault", "gunner", "sniper", "medic"];

/** What a pull of the trigger does: shots for as long as it is held, three of them, or one. */
export const FIRE_MODES = { auto: "Automatic", burst: "Burst", semi: "Single shot" } as const;
export type FireMode = keyof typeof FIRE_MODES;
/** Shots in a burst. */
export const BURST = 3;

export interface Weapon {
  name: string;
  /** What its selector can be set to, starting with what it is set to at first. Without one it repeats while the trigger is held. */
  modes?: readonly FireMode[];
  /** Aiming looks through a round scope in the middle of the screen, and `aimFov` is how close that brings things. */
  scope?: true;
  /** How AI soldiers shoot it: in bursts, in long ones, or shot by shot from further away. */
  use: "bursts" | "heavy" | "precise";
  /** At the muzzle, to the body. */
  damage: number;
  /** Seconds between shots. */
  interval: number;
  magazine: number;
  reserve: number;
  reload: number;
  /** Tightest and widest cone half-angle, in radians. */
  minSpread: number;
  maxSpread: number;
  /** Spread added by each shot. */
  kick: number;
  /** Spread lost per second while steady. */
  settle: number;
  /** Camera field of view while aiming. */
  aimFov: number;
  /** With the distance, decides how hard it hits. */
  calibre: CalibreId;
  /** Seconds to get it into the hands. */
  draw: number;
}

export const PRIMARIES = {
  rifle: {
    name: "Assault rifle",
    modes: ["auto", "burst", "semi"],
    use: "bursts",
    damage: 34,
    interval: 60 / 650,
    magazine: 30,
    reserve: 210,
    reload: 2.2,
    minSpread: 0.003,
    maxSpread: 0.07,
    kick: 0.0075,
    settle: 0.075,
    aimFov: 40,
    calibre: "5.56",
    draw: 0.55,
  },
  carbine: {
    name: "Carbine",
    modes: ["auto", "semi"],
    use: "bursts",
    damage: 28,
    interval: 60 / 700,
    magazine: 30,
    reserve: 180,
    reload: 2,
    minSpread: 0.004,
    maxSpread: 0.065,
    kick: 0.0065,
    settle: 0.08,
    aimFov: 44,
    calibre: "5.45",
    draw: 0.5,
  },
  battle: {
    name: "Battle rifle",
    modes: ["auto", "semi"],
    use: "bursts",
    damage: 51,
    interval: 60 / 400,
    magazine: 20,
    reserve: 140,
    reload: 2.5,
    minSpread: 0.0025,
    maxSpread: 0.085,
    kick: 0.017,
    settle: 0.07,
    aimFov: 34,
    calibre: "7.62x51",
    draw: 0.65,
  },
  smg: {
    name: "Submachine gun",
    modes: ["auto", "burst", "semi"],
    use: "bursts",
    damage: 24,
    interval: 60 / 850,
    magazine: 30,
    reserve: 240,
    reload: 1.8,
    minSpread: 0.008,
    maxSpread: 0.055,
    kick: 0.0045,
    settle: 0.1,
    aimFov: 48,
    calibre: "9mm",
    draw: 0.35,
  },
  machinegun: {
    name: "Machine gun",
    use: "heavy",
    damage: 32,
    interval: 60 / 720,
    magazine: 100,
    reserve: 400,
    reload: 4.5,
    minSpread: 0.006,
    maxSpread: 0.09,
    kick: 0.0065,
    settle: 0.055,
    aimFov: 44,
    calibre: "7.62x39",
    draw: 0.8,
  },
  lightgun: {
    name: "Light machine gun",
    modes: ["auto", "semi"],
    use: "heavy",
    damage: 34,
    interval: 60 / 600,
    magazine: 60,
    reserve: 300,
    reload: 3.2,
    minSpread: 0.0045,
    maxSpread: 0.08,
    kick: 0.007,
    settle: 0.06,
    aimFov: 42,
    calibre: "5.56",
    draw: 0.7,
  },
  sniper: {
    name: "Sniper rifle",
    scope: true,
    use: "precise",
    damage: 95,
    interval: 1.35,
    magazine: 5,
    reserve: 45,
    reload: 3,
    minSpread: 0.0004,
    maxSpread: 0.11,
    kick: 0.05,
    settle: 0.06,
    aimFov: 14,
    calibre: "50",
    // With any sidearm's draw this is as slow as working the bolt, so swapping never fires faster.
    draw: 1,
  },
  marksman: {
    name: "Marksman rifle",
    scope: true,
    use: "precise",
    damage: 58,
    interval: 0.3,
    magazine: 10,
    reserve: 90,
    reload: 2.6,
    minSpread: 0.0012,
    maxSpread: 0.095,
    kick: 0.03,
    settle: 0.07,
    aimFov: 20,
    calibre: "7.62x51",
    draw: 0.8,
  },
} as const satisfies Record<string, Weapon>;
export type PrimaryId = keyof typeof PRIMARIES;

export const SECONDARIES = {
  pistol: {
    name: "Pistol",
    use: "bursts",
    damage: 26,
    interval: 0.19,
    magazine: 12,
    reserve: 48,
    reload: 1.4,
    minSpread: 0.006,
    maxSpread: 0.06,
    kick: 0.012,
    settle: 0.1,
    aimFov: 48,
    calibre: "9mm",
    draw: 0.35,
  },
  heavypistol: {
    name: "Heavy pistol",
    use: "bursts",
    damage: 42,
    interval: 0.28,
    magazine: 7,
    reserve: 35,
    reload: 1.6,
    minSpread: 0.007,
    maxSpread: 0.075,
    kick: 0.024,
    settle: 0.09,
    aimFov: 48,
    calibre: "44",
    draw: 0.4,
  },
  machinepistol: {
    name: "Machine pistol",
    modes: ["auto", "semi"],
    use: "bursts",
    damage: 18,
    interval: 60 / 900,
    magazine: 20,
    reserve: 80,
    reload: 1.7,
    minSpread: 0.011,
    maxSpread: 0.08,
    kick: 0.008,
    settle: 0.09,
    aimFov: 52,
    calibre: "9mm",
    draw: 0.4,
  },
} as const satisfies Record<string, Weapon>;
export type SecondaryId = keyof typeof SECONDARIES;
export type GunId = PrimaryId | SecondaryId;

/** Body, headgear and gear. They only change how a soldier looks. */
export const MODELS = {
  rifleman: "Rifleman",
  support: "Support",
  scout: "Ghillie",
  medic: "Field medic",
  recon: "Recon",
  breacher: "Breacher",
} as const;
export type ModelId = keyof typeof MODELS;

export const CAMOS = {
  auto: "Match the map",
  woodland: "Woodland",
  desert: "Desert",
  jungle: "Jungle",
  urban: "Urban",
  snow: "Snow",
  black: "Black",
} as const;
export type CamoId = keyof typeof CAMOS;

export const TONES = { light: "Light", tan: "Tan", brown: "Brown", dark: "Dark" } as const;
export type ToneId = keyof typeof TONES;

/** On both guns. */
export const SILENCERS = { off: "None", on: "Fitted" } as const;
export type SilencerId = keyof typeof SILENCERS;

export interface Guns {
  primary: PrimaryId;
  secondary: SecondaryId;
}

export interface Outfit extends Guns {
  model: ModelId;
  camo: CamoId;
  tone: ToneId;
  silencer: SilencerId;
}

/** One for each role. */
export type Outfits = Record<Role, Outfit>;

/** What everyone carries and wears until a player picks something else, enemies included. */
export const STANDARD: Outfits = {
  assault: { primary: "rifle", secondary: "pistol", model: "rifleman", camo: "auto", tone: "tan", silencer: "off" },
  gunner: { primary: "machinegun", secondary: "pistol", model: "support", camo: "auto", tone: "tan", silencer: "off" },
  sniper: { primary: "sniper", secondary: "pistol", model: "scout", camo: "auto", tone: "tan", silencer: "off" },
  medic: { primary: "carbine", secondary: "pistol", model: "medic", camo: "auto", tone: "tan", silencer: "off" },
};

/** 0 is the main weapon, 1 the sidearm. */
export type Slot = 0 | 1;
export const gunIn = (guns: Guns, slot: Slot): Weapon => (slot === 1 ? SECONDARIES[guns.secondary] : PRIMARIES[guns.primary]);

/** Full magazines for both guns, with the one for `slot` in hand. */
export function fullLoad(guns: Guns, slot: Slot) {
  const [held, stowed] = [gunIn(guns, slot), gunIn(guns, slot === 0 ? 1 : 0)];
  return { ammo: held.magazine, reserve: held.reserve, stowedAmmo: stowed.magazine, stowedReserve: stowed.reserve };
}

// -- Text form, for the server and for keeping in the browser ---------------------

/** Longest text worth reading. */
const MOST_TEXT = 400;

/** Four soldiers in the order of `SQUAD_ROLES`, such as "rifle,pistol,rifleman,auto,tan,off;…". */
export const packOutfits = (outfits: Outfits): string =>
  SQUAD_ROLES.map((role) => {
    const { primary, secondary, model, camo, tone, silencer } = outfits[role];
    return [primary, secondary, model, camo, tone, silencer].join();
  }).join(";");

/** Returns null unless every part is one that exists. */
export function parseOutfits(text: unknown): Outfits | null {
  if (typeof text !== "string" || text.length > MOST_TEXT) return null;
  const soldiers = text.split(";").map(parseOutfit);
  if (soldiers.length !== SQUAD_ROLES.length || soldiers.includes(null)) return null;
  return Object.fromEntries(SQUAD_ROLES.map((role, i) => [role, soldiers[i]])) as Outfits;
}

/** What was saved before there were silencers has none. */
export function parseOutfit(text: string): Outfit | null {
  const [primary, secondary, model, camo, tone, silencer = "off", ...rest] = text.split(",");
  const known = isIn(PRIMARIES, primary) && isIn(SECONDARIES, secondary) && isIn(MODELS, model) && isIn(CAMOS, camo) && isIn(TONES, tone) && isIn(SILENCERS, silencer);
  return known && rest.length === 0 ? { primary, secondary, model, camo, tone, silencer } : null;
}

const isIn = <T extends object>(list: T, key: string | undefined): key is keyof T & string => key !== undefined && Object.hasOwn(list, key);
