import * as THREE from "three";
import { Dive } from "../shared/dive";
import type { GunId } from "../shared/loadout";
import { type GameMap, terrainHeight, waterDepth } from "../shared/map";
import { clamp } from "../shared/math";
import { JOBS } from "../shared/jobs";
import { type AlertRow, type GrenadeRow, type JobRow, MOODS } from "../shared/protocol";
import { Life, Stance } from "../shared/soldier";
import { STEALTH } from "../shared/stealth";
import { FOOTFALL, type Surface, surfaceAt } from "../shared/surface";
import type { SoldierState } from "./soldier-view";
import type { Range, Sound } from "./sound";
import { type Footing, type Line, SPEAKERS, type SoundName, type Speaker, TALKS } from "./sound-list";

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

/** An enemy who lost sight of us for less than this many seconds doesn't call out again. */
const SPOT_PAUSE = 3;
/** Seconds between two enemies calling out, so a group doesn't do so all at once. */
const CALL_PAUSE = 0.8;
/** Enemies this close to a grenade that lands warn the others, in metres. */
const GRENADE_FEAR = 7;
/** Seconds an enemy is silent between things said on patrol, and how close two have to be to talk. */
const CHATTER = [14, 40] as const;
const TALK_RANGE = 6;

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

/** What an enemy last knew and said. */
interface Mind {
  /** They noticed something and haven't given up yet. */
  alert: boolean;
  sinceWatching: number;
  /** Seconds until they say something, if they are still unaware of us by then. */
  chatterIn: number;
}
const pause = () => CHATTER[0] + Math.random() * (CHATTER[1] - CHATTER[0]);

interface Links {
  heardAt(at: THREE.Vector3): { distance: number; pan: number };
  hostile(id: number): boolean;
  /** Whether this enemy came for us, and so has nothing to chat about. */
  hunts(id: number): boolean;
  /** What they have in their hands. */
  gun(id: number): GunId;
}

/** Sounds of what soldiers do, heard from how they are drawn. Only the original has them, so without it all this is silent. */
export class Foley {
  private readonly tracks = new Map<number, Track>();
  private readonly shells = new Map<number, { y: number; falling: boolean }>();
  private readonly minds = new Map<number, Mind>();
  /** What each of them was last seen doing. */
  private doing = new Map<number, string>();
  private states: readonly SoldierState[] = [];
  private quietUntil = 0;
  private callIn = 0;

  constructor(
    private readonly sound: Sound,
    private readonly map: GameMap,
    private readonly links: Links,
  ) {}

  /** Forget where everyone was. */
  reset(): void {
    this.tracks.clear();
    this.shells.clear();
    this.minds.clear();
    this.doing.clear();
  }

  update(dt: number, states: readonly SoldierState[], grenades: readonly GrenadeRow[], alerts: readonly AlertRow[], jobs: readonly JobRow[] = []): void {
    if (dt <= 0) return;
    this.states = states;
    this.callIn -= dt;
    this.think(dt, alerts);
    this.speakUp(jobs);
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
      this.warn(x, y, z);
      const { distance, pan } = this.links.heardAt(new THREE.Vector3(x, y, z));
      this.sound.playSmall(SOFT.has(this.under({ x, y, z }).footing) ? "bounce:soft" : "bounce:hard", "impact", distance, pan);
    }
    for (const id of this.shells.keys()) if (!seen.has(id)) this.shells.delete(id);
  }

  /** Enemies call out when they spot someone, and chat while they know of nobody. */
  private think(dt: number, alerts: readonly AlertRow[]): void {
    const moods = new Map(alerts.map((r) => [r[0], MOODS[r[4]]]));
    this.states.forEach((s, id) => {
      if (!this.links.hostile(id)) return;
      if (!this.canSpeak(id)) {
        // Hands around the throat end any chat. Cries of pain last longer than the life of who utters them.
        if (s.grip < 0) this.sound.silence(id);
        this.minds.delete(id);
        return;
      }
      const mood = moods.get(id);
      let mind = this.minds.get(id);
      if (!mind) this.minds.set(id, (mind = { alert: false, sinceWatching: mood === "watching" ? 0 : Infinity, chatterIn: pause() }));
      mind.sinceWatching += dt;
      mind.alert = mood !== undefined;
      if (mood) mind.chatterIn = pause();
      if (mood === "watching") {
        if (mind.sinceWatching > SPOT_PAUSE && this.callIn <= 0 && this.speak(id, "spotted", "voice")) this.callIn = CALL_PAUSE;
        mind.sinceWatching = 0;
      }
      if (mood || s.ride || this.links.hunts(id)) return;
      mind.chatterIn -= dt;
      if (mind.chatterIn > 0) return;
      mind.chatterIn = pause();
      const other = this.states.findIndex((o, i) => i !== id && this.links.hostile(i) && this.canSpeak(i) && !moods.has(i) && !o.ride && Math.hypot(o.x - s.x, o.z - s.z) < TALK_RANGE);
      if (other < 0) this.speak(id, "idle", "talk");
      else {
        const their = this.minds.get(other);
        if (their) their.chatterIn = pause();
        this.talk(id, other, `talk:${1 + Math.floor(Math.random() * TALKS)}`, 0);
      }
    });
  }

  /** Orders, errands, reports and curses, in whichever of the original's lines comes closest. */
  private speakUp(jobs: readonly JobRow[]): void {
    const doing = new Map(jobs.map(([id, kind, stage, , , , other]) => [id, `${kind} ${stage} ${other}`]));
    for (const [id, kind, stage] of jobs) {
      if (this.doing.get(id) === doing.get(id) || !this.canSpeak(id)) continue;
      const calm = `talk:${1 + Math.floor(Math.random() * TALKS)}` as const;
      const job = JOBS[kind];
      if (job === "order") this.speak(id, stage === 0 ? "spotted" : calm, "voice", stage === 0 ? undefined : 0);
      else if (job === "inspect") { if (stage === 0) this.speak(id, "spotted", "voice"); }
      else if (job === "tell" || job === "report" || job === "wake") this.speak(id, calm, "voice", 0);
      else if (job === "rage") this.speak(id, "grenade", "voice");
    }
    this.doing = doing;
  }

  /** One says a part of a conversation, then the other the next. */
  private talk(id: number, other: number, name: SoundName, part: number): void {
    // Either of them may have noticed something since.
    if (![id, other].every((i) => this.canSpeak(i) && this.minds.get(i)?.alert === false)) return;
    this.speak(id, name, "talk", part, () => this.talk(other, id, name, part + 1));
  }

  /** The enemy closest to where a grenade landed warns the others. */
  private warn(x: number, y: number, z: number): void {
    const far = (s: SoldierState) => Math.hypot(s.x - x, s.y - y, s.z - z);
    const near = this.states.flatMap((s, id) => (this.links.hostile(id) && this.canSpeak(id) && far(s) < GRENADE_FEAR ? [{ id, far: far(s) }] : []));
    const [closest] = near.sort((a, b) => a.far - b.far);
    if (closest) this.speak(closest.id, "grenade", "voice");
  }

  private canSpeak(id: number): boolean {
    const s = this.states[id];
    return s !== undefined && !s.hidden && s.life === Life.Active && s.grip >= 0;
  }

  private speak(id: number, name: SoundName, range: "voice" | "talk", part?: number, then?: () => void): boolean {
    const s = this.states[id];
    const { distance, pan } = this.links.heardAt(new THREE.Vector3(s.x, s.y + 1.5, s.z));
    return this.sound.say(id, name, range, distance, pan, part, then);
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
