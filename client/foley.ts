import * as THREE from "three";
import { Dive } from "../shared/dive";
import type { GunId } from "../shared/loadout";
import { type GameMap, terrainHeight, waterDepth } from "../shared/map";
import { clamp } from "../shared/math";
import type { GrenadeRow } from "../shared/protocol";
import { Life, Stance } from "../shared/soldier";
import { STEALTH } from "../shared/stealth";
import { FOOTFALL, type Surface, surfaceAt } from "../shared/surface";
import type { SoldierState } from "./soldier-view";
import type { Range, Sound } from "./sound";
import { type Footing, type Line, SPEAKERS, type SoundName, type Speaker } from "./sound-list";

/** Someone who moved further than this since the last frame, in metres, didn't walk there. */
const JUMP = 3;
/** Speed at which footsteps are at their usual loudness, in metres per second. */
const WALK = 4;
/** Metres crawled in the time that one sound of it lasts. */
const CRAWL = 2;
/** Nobody hears bullets that pass further away than this. */
const NEAR_MISS = 3.5;
/** Seconds between two things our side says over the radio. */
const RADIO_PAUSE = 4;
/** The same between answers to orders. */
const ANSWER_PAUSE = 1.5;

const FOOTING: Record<Surface, Footing> = {
  grass: "grass", dirt: "dirt", mud: "mud", rubble: "gravel", sand: "sand", rock: "stone", snow: "snow", tarmac: "tarmac",
};
const LAND = { desert: "sand", forest: "grass", swamp: "mud", city: "tarmac" } as const satisfies Record<GameMap["biome"], Footing>;
const SOFT = new Set<Footing>(["grass", "dirt", "mud", "sand", "snow", "water"]);

/** What a bullet hit, as the server names it. */
const STRUCK: Record<string, Extract<SoundName, `hit:${string}`>> = {
  wall: "hit:stone", roof: "hit:metal", metal: "hit:metal", crate: "hit:wood", sandbag: "hit:sand", rock: "hit:stone", trunk: "hit:trunk",
  brick: "hit:stone", fence: "hit:wood", barrel: "hit:metal", glass: "hit:glass", supply: "hit:wood", flesh: "hit:flesh",
};

interface Track {
  x: number;
  z: number;
  /** Metres since the last step. */
  walked: number;
  reloading: boolean;
  up: boolean;
  stance: number;
}

interface Links {
  heardAt(at: THREE.Vector3): { distance: number; pan: number };
  hostile(id: number): boolean;
  /** What they have in their hands. */
  gun(id: number): GunId;
}

/** Sounds of what soldiers do, heard from how they are drawn. Only the original has them, so without it all this is silent. */
export class Foley {
  private readonly tracks = new Map<number, Track>();
  private readonly shells = new Map<number, { y: number; falling: boolean }>();
  private quietUntil = 0;

  constructor(
    private readonly sound: Sound,
    private readonly map: GameMap,
    private readonly links: Links,
  ) {}

  /** Forget where everyone was. */
  reset(): void {
    this.tracks.clear();
    this.shells.clear();
  }

  update(dt: number, states: readonly SoldierState[], grenades: readonly GrenadeRow[]): void {
    if (dt <= 0) return;
    states.forEach((s, id) => this.follow(dt, id, s));
    this.bounces(dt, grenades);
  }

  private follow(dt: number, id: number, s: SoldierState): void {
    if (s.hidden || s.ride) {
      this.tracks.delete(id);
      return;
    }
    const up = s.life === Life.Active && s.knock === 0 && (s.dive === Dive.None || s.dive === Dive.Vault);
    const old = this.tracks.get(id);
    const now: Track = { x: s.x, z: s.z, walked: old?.walked ?? 0, reloading: s.reloading, up, stance: s.stance };
    this.tracks.set(id, now);
    const moved = old ? Math.hypot(s.x - old.x, s.z - old.z) : 0;
    if (!old || moved > JUMP) return;

    const { distance, pan } = this.links.heardAt(new THREE.Vector3(s.x, s.y + 0.2, s.z));
    const play = (name: SoundName, range: Range, loudness?: number) => this.sound.playSmall(name, range, distance, pan, loudness);
    if (old.up && !up) play("fall", "handling");
    if (!up) return;
    if (s.reloading && !old.reloading) this.sound.reload(this.links.gun(id), this.links.hostile(id), distance, pan);
    if (s.stance !== old.stance && old.up && s.stance !== Stance.Stand) play(s.stance === Stance.Prone ? "prone" : "crouch", "handling", 0.5);

    const speed = moved / dt;
    now.walked += moved;
    const prone = s.stance === Stance.Prone;
    // Longer steps the faster they go.
    if (speed < 0.2 || now.walked < (prone ? CRAWL : 0.55 + speed * 0.17)) return;
    now.walked = 0;
    const { surface, footing } = this.under(s);
    if (prone) {
      play(SOFT.has(footing) ? "crawl:soft" : "crawl:hard", "step", 0.4);
      return;
    }
    // As far as enemies are concerned, creeping makes next to no noise, so it shouldn't sound as if it did.
    const pace = speed <= STEALTH.creep ? 0.15 : clamp(speed / WALK, 0.35, 1.4);
    play(`step:${footing}`, "step", pace * ((surface && FOOTFALL[surface]) ?? 1));
  }

  private under({ x, y, z }: THREE.Vector3Like): { surface: Surface | null; footing: Footing } {
    const { map } = this;
    if (waterDepth(map, x, z) > 0.15 && y < map.water!) return { surface: null, footing: "water" };
    // On top of something.
    if (y - terrainHeight(map, x, z, y) > 0.3) return { surface: null, footing: "stone" };
    const surface = surfaceAt(map, x, z, y);
    if (surface) return { surface, footing: FOOTING[surface] };
    const road = map.roads.some((r) => Math.abs(x - r.x) < r.w / 2 && Math.abs(z - r.z) < r.d / 2);
    return { surface, footing: road ? "tarmac" : LAND[map.biome] };
  }

  private bounces(dt: number, grenades: readonly GrenadeRow[]): void {
    const seen = new Set<number>();
    for (const [id, x, y, z] of grenades) {
      seen.add(id);
      const old = this.shells.get(id);
      const rise = old ? (y - old.y) / dt : 0;
      const falling = rise < -1.5 || (old?.falling === true && rise < -0.2);
      this.shells.set(id, { y, falling });
      if (!old?.falling || falling) continue;
      const { distance, pan } = this.links.heardAt(new THREE.Vector3(x, y, z));
      this.sound.playSmall(SOFT.has(this.under({ x, y, z }).footing) ? "bounce:soft" : "bounce:hard", "impact", distance, pan);
    }
    for (const id of this.shells.keys()) if (!seen.has(id)) this.shells.delete(id);
  }

  /** A bullet lands. `ear` is where the listener is, or null when they fired it. */
  bullet(from: THREE.Vector3, to: THREE.Vector3, hit: string, ear: THREE.Vector3 | null): void {
    const name = hit === "ground" ? this.ground(to) : STRUCK[hit];
    if (name) {
      const { distance, pan } = this.links.heardAt(to);
      this.sound.playSmall(name, "impact", distance, pan);
    }
    if (!ear) return;
    const closest = new THREE.Line3(from, to).closestPointToPoint(ear, true, new THREE.Vector3());
    // Passing by, rather than fired or stopped right here.
    if (closest.distanceTo(ear) > NEAR_MISS || closest.distanceTo(from) < 6 || closest.distanceTo(to) < 0.5) return;
    const { distance, pan } = this.links.heardAt(closest);
    this.sound.playSmall("whizz", "impact", distance, pan);
  }

  private ground(at: THREE.Vector3): SoundName {
    const { footing } = this.under(at);
    if (footing === "stone" || footing === "tarmac") return "hit:stone";
    return footing === "sand" ? "hit:sand" : "hit:dirt";
  }

  private speaker(id: number): Speaker {
    return this.links.hostile(id) ? "enemy" : SPEAKERS[id % SPEAKERS.length];
  }

  /** Someone is hit, or goes down. */
  cry(id: number, s: SoldierState | undefined, down: boolean): void {
    // Whoever is held by the throat can't.
    if (!s || s.hidden || s.life !== Life.Active || s.grip < 0) return;
    if (!down && this.sound.isSpeaking(id)) return;
    const { distance, pan } = this.links.heardAt(new THREE.Vector3(s.x, s.y + 1.5, s.z));
    this.sound.say(id, `${down ? "death" : "pain"}:${this.speaker(id)}`, "voice", distance, pan);
  }

  /** A teammate says something over the radio, unless someone just did. Answers to orders wait less. */
  radio(id: number, line: Line, now: number): void {
    if (now < this.quietUntil - (line === "order" ? RADIO_PAUSE - ANSWER_PAUSE : 0)) return;
    this.quietUntil = now + RADIO_PAUSE;
    this.sound.say(id, `${line}:${SPEAKERS[id % SPEAKERS.length]}`, "radio", 0, 0);
  }
}
