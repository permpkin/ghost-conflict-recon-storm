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
  "hostile:assault": "iw_rifle_ak74",
  "hostile:gunner": "iw_lmg_rpk74",
  "hostile:sniper": "iw_srifle_dragunov",
  "hostile:medic": "iw_smg_aks74u",
  "hostile:pistol": "iw_pistol_m1911",
} as const;
export type WeaponModel = keyof typeof WEAPONS;

/** Trees by kind, each as a level and the name of the tree in it. There are no palms in the original. */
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
