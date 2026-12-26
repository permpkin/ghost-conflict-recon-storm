import type { Theme } from "../shared/level";
import type { GunId, ModelId, Role } from "../shared/loadout";
import type { Surface } from "../shared/surface";
import type { VehicleKind } from "../shared/vehicle";

/** Original Ghost Recon models and textures the game uses. `npm run convert` packs exactly these, under these names. */

/** Each soldier's body, and a face, as the original draws one at random. */
export const SOLDIERS = {
  "squad:assault": { body: "ica_us_rifleman", face: "icg_wht_cmo_01" },
  "squad:gunner": { body: "ica_us_support", face: "icg_blk_cmo_03" },
  "squad:sniper": { body: "ica_us_sniper", face: "icg_wht_snp_01" },
  "squad:medic": { body: "ica_us_demolition", face: "icg_hsp_cmo_02" },
  "hostile:assault": { body: "rs_south_ak74", face: "ice_rus_05" },
  "hostile:gunner": { body: "rs_south_pkm", face: "ice_rus_12" },
  "hostile:sniper": { body: "rs_south_svd", face: "ice_rus_20" },
  "hostile:medic": { body: "rs_south_aks", face: "ice_rus_27" },
  "red:assault": { body: "rs_north_ak74", face: "ice_rus_02" },
  "red:gunner": { body: "rs_north_pkm", face: "ice_rus_09" },
  "red:sniper": { body: "rs_north_svd", face: "ice_rus_16" },
  "red:medic": { body: "rs_north_aks", face: "ice_rus_23" },
} as const;
export type SoldierModel = keyof typeof SOLDIERS;

export const WEAPONS = {
  "squad:assault": "iw_rifle_m16",
  "squad:gunner": "iw_lmg_m249",
  "squad:sniper": "iw_srifle_m24",
  "squad:medic": "iw_rifle_m4",
  "squad:pistol": "iw_pistol_m9",
  "squad:smg": "iw_smg_mp5",
  "squad:battle": "w_fn_fal_para",
  "squad:machinepistol": "w_samopal",
  "hostile:assault": "iw_rifle_ak74",
  "hostile:gunner": "iw_lmg_rpk74",
  "hostile:sniper": "iw_srifle_dragunov",
  "hostile:medic": "iw_smg_aks74u",
  "hostile:pistol": "iw_pistol_m1911",
} as const;
export type WeaponModel = keyof typeof WEAPONS;

interface VehicleSource {
  file: string;
  /** Some were drawn larger than life. This brings them to the size the game drives. */
  scale: number;
  /** How far it moves back, in metres, to sit on the game's wheels. */
  back?: number;
}

export const VEHICLE_MODELS: Record<VehicleKind, VehicleSource> = {
  jeep: { file: "pow_jeep", scale: 0.856 },
  truck: { file: "truck_m35", scale: 0.87, back: -0.25 },
  humvee: { file: "humvee", scale: 0.9 },
  uaz: { file: "v_uaz", scale: 1, back: -0.21 },
  pickup: { file: "pickup_truck", scale: 0.92, back: 0.1 },
  bmp: { file: "iv_apc_bmp", scale: 0.84, back: 0.42 },
  bradley: { file: "iv_apc_bradley", scale: 1, back: 0.27 },
  t62: { file: "v_t62", scale: 0.88, back: 0.03 },
  t72: { file: "iv_tank_t72", scale: 1 },
  t80: { file: "iv_t80u", scale: 0.82, back: -0.05 },
  m1: { file: "iv_tank_m1", scale: 0.81, back: -0.76 },
};

/** The originals for each gun a player can pick, the best first. The next is used when one wasn't converted. */
export const GUN_MODELS: Record<GunId, readonly WeaponModel[]> = {
  rifle: ["squad:assault"],
  carbine: ["squad:medic"],
  battle: ["squad:battle", "hostile:assault"],
  smg: ["squad:smg", "hostile:medic"],
  machinegun: ["squad:gunner"],
  lightgun: ["hostile:gunner"],
  sniper: ["squad:sniper"],
  marksman: ["hostile:sniper"],
  pistol: ["squad:pistol"],
  heavypistol: ["hostile:pistol"],
  machinepistol: ["squad:machinepistol"],
};

/** What enemies hold instead. */
export const ENEMY_GUN_MODELS: Partial<Record<GunId, readonly WeaponModel[]>> = {
  rifle: ["hostile:assault"],
  carbine: ["hostile:medic"],
  machinegun: ["hostile:gunner"],
  sniper: ["hostile:sniper"],
  pistol: ["hostile:pistol"],
};

/** The original body for each model. There are only four, so the last two get gear of our own on top. */
export const BODY_MODELS: Record<ModelId, Role> = {
  rifleman: "assault",
  support: "gunner",
  scout: "sniper",
  medic: "medic",
  recon: "assault",
  breacher: "medic",
};

/** Trees by kind, each as a level and the name of the tree in it. Palms are only in the expansions. */
export const TREES = {
  pine: [["m07_river", "TreePineA"], ["m07_river", "pinedrooping"]],
  oak: [["m02_farm", "TreeDecNARROW"], ["mp_castle", "Tree_canopy"], ["m05_embassy", "embassytree"]],
  cypress: [["m09_swamp", "mossyconifB"], ["m01_caves", "TwistedBirch"]],
  dead: [["m15_red_square", "deadtree woohoo"]],
  /** Simpler ones for the woods beyond the edge of the map. */
  farPine: [["m07_river", "++1_pineA"]],
  farCypress: [["m09_swamp", "++mossyconifB"]],
} as const satisfies Record<string, readonly (readonly [string, string])[]>;

export type TreeModel = keyof typeof TREES;

/** Pictures on flat cards, stored in greys. The game colours them to match the map. */
export const CARDS = {
  bush: "m06_shrub01",
  tallGrass: "m09_tallgrass",
  tuft: "grass_clump",
} as const;

/** Part of a picture: left, top, width and height as shares of the whole. */
type Crop = readonly [number, number, number, number];
type Picked = string | readonly [string, Crop];
/** What a wall, the ground or a thing is covered with. */
export type Cover = "ground" | "wall" | "roof" | "metal" | "crate" | "sandbag" | "rock" | "fence" | "timber" | "concrete" | Surface;

interface Look {
  /** The game's name, and a level that only it has. */
  from: readonly [string, string];
  soldiers: Record<SoldierModel, { body: string; face: string }>;
  weapons: Partial<Record<WeaponModel, string>>;
  vehicles: Partial<Record<VehicleKind, VehicleSource>>;
  trees: Partial<Record<TreeModel | "palm", readonly (readonly [string, string])[]>>;
  cards: Partial<Record<keyof typeof CARDS, Picked>>;
  covers: Partial<Record<Cover, Picked>>;
}

/** What the expansions replace, on their own levels and on desert maps. The rest stays as above. */
export const LOOKS: Record<Theme, Look> = {
  desert: {
    from: ["Desert Siege", "d01_beach.map"],
    soldiers: {
      "squad:assault": { body: "ica_us_rifleman_desert", face: "icg_wht_cmo_01" },
      "squad:gunner": { body: "ica_us_support_desert", face: "icg_blk_cmo_03" },
      "squad:sniper": { body: "ica_us_sniper_desert", face: "icg_wht_snp_01" },
      "squad:medic": { body: "ica_us_demolition_desert", face: "icg_hsp_cmo_02" },
      "hostile:assault": { body: "reg2", face: "aface1" },
      "hostile:gunner": { body: "regmg", face: "aface10" },
      "hostile:sniper": { body: "reg4", face: "bface24" },
      "hostile:medic": { body: "reg5", face: "aface4" },
      "red:assault": { body: "irr2", face: "aface5" },
      "red:gunner": { body: "irrmg", face: "bface15" },
      "red:sniper": { body: "irr3", face: "aface8" },
      "red:medic": { body: "irr4", face: "aface12" },
    },
    weapons: {
      "squad:gunner": "m60",
      "squad:sniper": "w_barrettm98",
      "hostile:assault": "w_ak47",
      "hostile:gunner": "pkm",
      "hostile:medic": "w_bizon9mm",
    },
    vehicles: {
      truck: { ...VEHICLE_MODELS.truck, file: "desert_m35_truck" },
      t72: { file: "desert_tank_t72", scale: 1 },
    },
    trees: {
      palm: [["d01_beach", "palmtall"]],
      oak: [["d01_beach", "leuceniatree"], ["d01_beach", "canopytree"]],
      dead: [["d01_beach", "deadleuceniatree"]],
    },
    // The bark for its branches is beside the bush.
    cards: { bush: ["p02_pow_shrub", [0, 0, 0.72, 1]], tuft: "p02_groundcover_refinery" },
    covers: {
      ground: "m07_sandy",
      grass: "m01_badlands_ground",
      dirt: ["m01_beach_road", [0.2, 0, 0.6, 1]],
      mud: "m07_dirtygrit",
      rubble: "d06_rubble",
      sand: "mp_beach_sand",
      rock: "m02_blasted_cliff",
      wall: "m01_nasty_brown",
      roof: "d06_shanty_rustyroof",
      metal: "d06_shanty_corr_tin",
      crate: ["m03_objects01", [0, 0.28, 0.5, 0.21]],
      sandbag: ["d06_sandbags", [0, 0.5, 1, 0.5]],
      fence: "m02_woodfence",
      timber: "d06_weathered_plank",
      concrete: "m01_gray_cement",
    },
  },
  island: {
    from: ["Island Thunder", "c01_plantation.map"],
    soldiers: {
      "squad:assault": { body: "ica_us_rifleman_cuba", face: "icg_wht_cmo_01" },
      "squad:gunner": { body: "ica_us_support_cuba", face: "icg_blk_cmo_03" },
      "squad:sniper": { body: "ica_us_sniper_cuba", face: "icg_wht_snp_01" },
      "squad:medic": { body: "ica_us_demolition_cuba", face: "icg_hsp_cmo_02" },
      "hostile:assault": { body: "cbn_reg_camo", face: "cuban_face_02" },
      "hostile:gunner": { body: "cbn_reg_green", face: "cuban_face_08" },
      "hostile:sniper": { body: "cbn_reg_sniper", face: "cuban_sniper_face_01" },
      "hostile:medic": { body: "cbn_reg_brown", face: "cuban_face_11" },
      "red:assault": { body: "farc_1", face: "farc_face_04" },
      "red:gunner": { body: "farc_2", face: "farc_face_10" },
      "red:sniper": { body: "farc_3", face: "farc_face_06" },
      "red:medic": { body: "farc_off", face: "farc_face_01" },
    },
    weapons: {
      "squad:gunner": "w_m240g",
      "squad:sniper": "w_sr25",
      "hostile:assault": "w_samopalvz58",
      "hostile:gunner": "w_rp46",
      "hostile:medic": "w_starz84",
      "hostile:pistol": "w_makarov",
    },
    vehicles: { bmp: { file: "v_bmp", scale: 0.845 } },
    trees: {},
    cards: {},
    covers: {},
  },
};
