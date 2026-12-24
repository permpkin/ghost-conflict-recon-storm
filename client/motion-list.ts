/** Original Ghost Recon motions the game uses, by file name. `npm run convert` packs exactly these. */
const TEAM = {
  idle: "002_tum_cyc_a",
  ahead: ["086_tum_w1", "087_tum_w2", "088_tum_w3", "2002_tum_wlk4_a"],
  back: ["083_tum_wb1", "085_tum_wb2"],
  left: ["009_tum_ssl_1", "011_tum_ssl_2"],
  right: ["012_tum_ssr_1", "014_tum_ssr_2"],
} as const;

export interface Gait {
  idle: string;
  /** From slow to fast. */
  ahead: readonly string[];
  back: readonly string[];
  left: readonly string[];
  right: readonly string[];
}

export const GAITS = {
  stand: TEAM,
  /** How enemies carry themselves when upright. */
  enemy: {
    idle: "802_eum_cyc_a",
    ahead: ["830_eum_w1", "831_eum_w2", "088_tum_w3", "2002_tum_wlk4_a"],
    back: ["827_eum_wb1", "829_eum_wb2"],
    left: ["809_eum_ssl_1", "811_eum_ssl_2"],
    right: ["812_eum_ssr_1", "814_eum_ssr_2"],
  },
  crouch: {
    idle: "301_tcm_cyc_a",
    ahead: ["321_tcm_wk1", "325_tcm_wk2", "2065_tcm_wlk3"],
    back: ["322_tcm_wbk_1", "326_tcm_wbk_2"],
    left: ["309_tcm_ssl_1", "311_tcm_ssl_2"],
    right: ["310_tcm_ssr_1", "312_tcm_ssr_2"],
  },
  prone: {
    idle: "503_tpm_idle2",
    ahead: ["515_tpw_f", "505_tpm_mf"],
    back: ["516_tpw_b", "506_tpm_mb"],
    left: ["513_tpw_l", "507_tpm_ml"],
    right: ["514_tpw_r", "508_tpm_mr"],
  },
} as const satisfies Record<string, Gait>;
export type GaitName = keyof typeof GAITS;

/** Changing magazines when upright, crouched and prone, with the main weapon and with the pistol. */
export const RELOADS = [
  ["166_tue_rfl_mag", "405_tce_rfl_mag", "535_tpe_rfl_mag"],
  ["161_tue_pst_mag", "420_tce_pst_mag", "559_tpe_pst_mag"],
] as const;

export const MOTION_NAMES: string[] = [
  ...new Set([...Object.values(GAITS).flatMap((g: Gait) => [g.idle, ...g.ahead, ...g.back, ...g.left, ...g.right]), ...RELOADS.flat()]),
];
