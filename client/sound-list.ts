import type { KitKind } from "../shared/kits";
import type { Theme } from "../shared/level";
import type { Biome } from "../shared/map";
import type { VehicleKind } from "../shared/vehicle";
import type { WeaponModel } from "./model-list";

/**
 * Original Ghost Recon sounds the game uses. `npm run convert` packs exactly these, under these names. Several files are
 * variants to pick from, and `#` stands for every number. All were chosen by file name and by what the original's own
 * weapon files name.
 */

/** Guns in vehicles and from supply crates. */
export type Emplacement = KitKind | "cannon" | "autocannon";
export type Footing = "grass" | "dirt" | "mud" | "gravel" | "sand" | "stone" | "snow" | "tarmac" | "water";
/** Voices of our own side. Soldiers get one by their number. */
export const SPEAKERS = ["1", "2", "3"] as const;
export type Speaker = (typeof SPEAKERS)[number] | "enemy";
/** Conversations between two enemies. */
export const TALKS = 16;
/** What our own side says. */
export type Line = "order" | "killed" | "hurt" | "lost";

export type SoundName =
  | `shot:${WeaponModel | Emplacement}`
  /** With one of these, the shot is a burst that goes on until the trigger is let go, and this is how it ends. */
  | `tail:${WeaponModel | Emplacement}`
  | `reload:${WeaponModel}`
  | `idle:${VehicleKind}` | `drive:${VehicleKind}`
  | `step:${Footing}` | "crawl:soft" | "crawl:hard" | "fall" | "crouch" | "prone"
  | `hit:${"stone" | "dirt" | "sand" | "metal" | "wood" | "trunk" | "glass" | "flesh"}` | "whizz"
  | "blast:grenade" | "blast:big" | "whistle" | "bounce:soft" | "bounce:hard"
  | `break:${"glass" | "stone" | "wood" | "metal" | "trunk"}`
  | `bed:${Biome | "night"}` | `call:${Biome | "night"}`
  /** What enemies say. The parts of a talk are in order, and two of them take turns. */
  | "spotted" | "grenade" | "idle" | `talk:${number}`
  | `pain:${Speaker}` | `death:${Speaker}` | `${Line}:${(typeof SPEAKERS)[number]}`;

type Files = readonly string[];
export type SoundList = Partial<Record<SoundName, Files>>;

const steps = (surface: string): Files => ["l", "m", "r"].map((foot) => `f_${foot}${surface}`);

/** `file` is how the names of this voice's files begin. */
function voice(n: (typeof SPEAKERS)[number], file: string): SoundList {
  return {
    [`pain:${n}`]: [`${file}_wounded_self#`],
    [`death:${n}`]: [`${file}_killed_self#`],
    [`order:${n}`]: [`${file}_orders_generic#`],
    [`killed:${n}`]: [`${file}_enemy_killed_generic#`],
    [`hurt:${n}`]: [`${file}_wounded_team#`],
    [`lost:${n}`]: [`${file}_killed_team#`],
  };
}

/** `file` is how the names of this voice's files begin. */
function enemies(file: string, idle: Files, answers: boolean): SoundList {
  return {
    "pain:enemy": [`${file}_wounded#`],
    "death:enemy": [`${file}_killed#`],
    spotted: [`${file}_detect_generic#`],
    grenade: [`${file}_grenade#`],
    idle: idle.map((name) => `${file}_${name}#`),
    ...Object.fromEntries(Array.from({ length: TALKS }, (_, i) => {
      const talk = `${file}_conversation${i + 1}`;
      return [`talk:${i + 1}`, answers ? [talk, `${talk}_#`] : [talk]];
    })),
  };
}

export const SOUNDS: SoundList = {
  "shot:squad:assault": ["w_m16_ss"],
  "shot:squad:gunner": ["w_m249_sf"],
  "tail:squad:gunner": ["w_m249_rc"],
  "shot:squad:sniper": ["w_m24_ss"],
  "shot:squad:medic": ["w_m4_ss"],
  "shot:squad:pistol": ["w_m9_ss"],
  "shot:squad:smg": ["w_mp5_ss"],
  "shot:squad:battle": ["w_fnfal_ss"],
  "shot:squad:machinepistol": ["w_sa25_ss"],
  "shot:hostile:assault": ["w_ak74_ss"],
  "shot:hostile:gunner": ["w_rpk74_sf"],
  "tail:hostile:gunner": ["w_rpk74_rc"],
  "shot:hostile:sniper": ["w_dragunov_ss"],
  "shot:hostile:medic": ["w_aks74u_ss"],
  "shot:hostile:pistol": ["w_m1911_ss"],
  "shot:turret": ["w_ak74_sf"],
  "tail:turret": ["w_ak74_rc"],
  "shot:mortar": ["w_mortarlaunch"],
  "shot:cannon": ["w_t72fire"],
  "shot:autocannon": ["w_bradfire"],

  "reload:squad:assault": ["w_m16_rl"],
  "reload:squad:gunner": ["w_m249_rl"],
  "reload:squad:sniper": ["w_m24_rl"],
  "reload:squad:medic": ["w_m4_rl"],
  "reload:squad:pistol": ["w_m9_rl"],
  "reload:squad:smg": ["w_mp5_rl"],
  "reload:squad:battle": ["w_fnfal_rl"],
  "reload:squad:machinepistol": ["w_mp5_rl"],
  "reload:hostile:assault": ["w_ak74_rl"],
  "reload:hostile:gunner": ["w_rpk74_rl"],
  "reload:hostile:sniper": ["w_dragunov_rl"],
  "reload:hostile:medic": ["w_aks74u_rl"],
  "reload:hostile:pistol": ["w_m1911_rl"],

  "idle:jeep": ["v_car_idle"],
  "drive:jeep": ["v_humvee_g"],
  "idle:uaz": ["v_car_idle"],
  "drive:uaz": ["v_humvee_g"],
  "idle:pickup": ["v_car_idle"],
  "drive:pickup": ["v_humvee_g"],
  "idle:humvee": ["v_humvee_id"],
  "drive:humvee": ["v_humvee_g"],
  "idle:truck": ["v_dieseltruck1"],
  "drive:truck": ["v_dieseltruck2"],
  "idle:bmp": ["v_bmp3"],
  "drive:bmp": ["v_bmp3_g"],
  "idle:bradley": ["v_brad_id"],
  "drive:bradley": ["v_apc_g"],
  "idle:t62": ["v_t72_id"],
  "drive:t62": ["v_t72_g"],
  "idle:t72": ["v_t72_id"],
  "drive:t72": ["v_t72_g"],
  "idle:t80": ["v_t72_id"],
  "drive:t80": ["v_t72_g"],
  "idle:m1": ["v_m1_id"],
  "drive:m1": ["v_m1_g"],

  "step:grass": steps("grass"),
  "step:dirt": steps("dirt"),
  "step:mud": steps("clay"),
  "step:gravel": steps("gravel"),
  "step:sand": steps("sand"),
  "step:stone": steps("concrete"),
  "step:snow": steps("lsnow"),
  "step:tarmac": steps("asphalt"),
  "step:water": ["f_lwading", "f_rwading"],
  "crawl:soft": ["f_prone_grass"],
  "crawl:hard": ["f_prone_concrete"],
  fall: ["e_body_fall"],
  crouch: ["f_gocrouch_rustle"],
  prone: ["f_goprone_rustle"],

  "hit:stone": ["e_bullet_con", "e_bullet_ric#"],
  "hit:dirt": ["e_bullet_dirt"],
  "hit:sand": ["e_bullet_dsand"],
  "hit:metal": ["e_bullet_hmet", "e_bullet_lmet", "e_bullet_mric#"],
  "hit:wood": ["e_bullet_wood"],
  "hit:trunk": ["e_bullet_tree"],
  "hit:glass": ["a_glasshit"],
  "hit:flesh": ["e_wound_whump"],
  whizz: ["e_bullet_wiz#"],
  "blast:grenade": ["a_exfrag#"],
  "blast:big": ["a_exm#"],
  whistle: ["w_mortarwhistle"],
  "bounce:soft": ["w_fragbounce_grass"],
  "bounce:hard": ["w_fragbounce_con"],
  "break:glass": ["a_medglass#"],
  "break:stone": ["a_crumblecement"],
  "break:wood": ["e_bullet_wood"],
  "break:metal": ["e_metal_thump", "e_metal_thump#"],
  "break:trunk": ["a_tree#"],

  // Not `l_windyroad` of Desert Siege: the knocks in it repeat every six seconds and sound like footsteps.
  "bed:desert": ["ew_breezy_base"],
  "bed:forest": ["ew_breezy_base"],
  "bed:swamp": ["l_swamp"],
  "bed:city": ["low_amb1"],
  "bed:night": ["a_crickets"],
  "call:forest": ["a_blackbird", "a_sparrow", "a_thrush", "a_warbler", "a_woodpecker"],
  "call:swamp": ["e_frogs", "a_bugs", "a_geese"],
  "call:city": ["e_crows", "e_papers_rustle"],
  "call:night": ["a_owl"],

  ...voice("1", "tm1"),
  ...voice("2", "tm2"),
  ...voice("3", "tmp"),
  ...enemies("em1", ["cough", "humming", "mutter", "sneeze", "whistling"], true),
};

/** What the expansions replace, on their own levels and on desert maps. */
export const SOUND_LOOKS: Record<Theme, SoundList> = {
  desert: {
    "shot:squad:gunner": ["w_m60_sf"],
    "tail:squad:gunner": ["w_m60_rc"],
    "reload:squad:gunner": ["w_m60_rl"],
    "shot:squad:sniper": ["w_bm98_ss"],
    "reload:squad:sniper": ["w_bm98_rl"],
    "shot:hostile:assault": ["w_ak47_ss"],
    "reload:hostile:assault": ["w_ak47_rl"],
    "shot:hostile:medic": ["w_bizon9mm_ss"],
    "reload:hostile:medic": ["w_bizon9mm_rl"],
    "call:desert": ["a_boubou", "a_bbbarbet", "a_wwcliffbird"],
    ...enemies("em2", ["cough", "humming", "mutter", "sneeze", "whistling"], false),
  },
  island: {
    "shot:squad:sniper": ["w_sr25_ss"],
    "shot:hostile:assault": ["w_samopal_ss"],
    "shot:hostile:gunner": ["w_rp46_fs"],
    "tail:hostile:gunner": ["w_rp46_rc"],
    "shot:hostile:medic": ["w_mp5_ss"],
    "shot:hostile:pistol": ["w_makarov_ss"],
    "call:forest": ["e_zapatasparrow", "e_zapatawren", "e_parrots"],
    // There are no other idle sounds in this voice, and wordless ones suit any.
    ...enemies("ec1", [], false),
    idle: ["em1_cough#", "em1_humming#", "em1_sneeze#", "em1_whistling#"],
  },
};
