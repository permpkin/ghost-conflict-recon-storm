import type { Theme } from "../shared/level";
import type { GunId } from "../shared/loadout";
import type { Biome } from "../shared/map";
import { type VehicleKind, VEHICLES } from "../shared/vehicle";
import { ENEMY_GUN_MODELS, GUN_MODELS, type WeaponModel, WEAPONS } from "./model-list";
import { type Recording, recordingOf } from "./sound-bank";
import type { Emplacement, SoundName } from "./sound-list";

interface Voice {
  tone: number;
  length: number;
  gain: number;
}

type Voices = GunId | Emplacement;

const VOICE: Record<Voices, Voice> = {
  turret: { tone: 850, length: 0.22, gain: 0.5 },
  cannon: { tone: 240, length: 0.9, gain: 1.1 },
  autocannon: { tone: 520, length: 0.26, gain: 0.7 },
  mortar: { tone: 330, length: 0.4, gain: 0.8 },
  pistol: { tone: 2100, length: 0.11, gain: 0.24 },
  heavypistol: { tone: 1350, length: 0.16, gain: 0.32 },
  machinepistol: { tone: 2500, length: 0.08, gain: 0.2 },
  rifle: { tone: 1500, length: 0.16, gain: 0.32 },
  carbine: { tone: 1900, length: 0.13, gain: 0.28 },
  battle: { tone: 1150, length: 0.22, gain: 0.42 },
  smg: { tone: 2250, length: 0.09, gain: 0.22 },
  lightgun: { tone: 1200, length: 0.17, gain: 0.34 },
  marksman: { tone: 900, length: 0.34, gain: 0.46 },
  machinegun: { tone: 1050, length: 0.18, gain: 0.36 },
  sniper: { tone: 700, length: 0.55, gain: 0.55 },
};

/** The guns of the original that stand for one of ours, the best first. */
const makesOf = (gun: Voices, hostile: boolean): readonly (WeaponModel | Emplacement)[] =>
  gun in GUN_MODELS ? ((hostile && ENEMY_GUN_MODELS[gun as GunId]) || GUN_MODELS[gun as GunId]) : [gun as Emplacement];

/** How loud a kind of sound is, up to which distance it stays about that loud, and from where on nobody hears it. */
const RANGES = {
  shot: { gain: 0.5, near: 14, reach: 300 },
  blast: { gain: 1, near: 25, reach: 400 },
  crash: { gain: 0.45, near: 12, reach: 160 },
  impact: { gain: 0.22, near: 6, reach: 60 },
  handling: { gain: 0.2, near: 4, reach: 30 },
  step: { gain: 0.16, near: 4, reach: 35 },
  voice: { gain: 0.45, near: 8, reach: 90 },
  /** Not meant for anyone else. */
  talk: { gain: 0.25, near: 5, reach: 40 },
  /** Heard over the radio, wherever they are. */
  radio: { gain: 0.3, near: Infinity, reach: Infinity },
} as const;
export type Range = keyof typeof RANGES;

/** Small sounds are left out while this many play. */
const CROWDED = 40;
/** Seconds between two starts of the same small sound. */
const APART = 0.04;
/** Seconds that a burst goes on after its latest shot. Longer than the time between two shots. */
const BURST = 0.15;
/** Average loudness of engines and of the surroundings, from 0 to 1. */
const ENGINE_POWER = 0.11;
const BED_POWER = 0.012;
/** Rain and wind at their strongest. Steps and shots stay easy to hear. */
const RAIN_LOUD = 0.05;
const WIND_LOUD = 0.16;
/** Seconds between birds and the like. */
const CALLS = [7, 22] as const;

interface Burst {
  name: SoundName;
  source: AudioBufferSourceNode;
  gain: GainNode;
  /** When it ends unless there is another shot. */
  end: number;
  distance: number;
  pan: number;
}

interface Loop {
  source: AudioBufferSourceNode;
  gain: GainNode;
}

/** Plays the original's sounds where they were converted, and ones made from filtered noise where not. */
export class Sound {
  private context: AudioContext | null = null;
  /** Everything goes through here, so many loud sounds at once don't clip. */
  private out: AudioNode | null = null;
  private theme: Theme | null = null;
  private playing = 0;
  private readonly started = new Map<SoundName, number>();
  private readonly bursts = new Map<number, Burst>();
  private readonly speech = new Map<number, AudioBufferSourceNode>();
  private engines: { kind: VehicleKind; idle: Loop; drive: Loop; panner: StereoPannerNode } | null = null;
  private place: { key: string; beds: Loop[]; calls: SoundName; nextCall: number } | null = null;
  private noise: AudioBuffer | null = null;
  private weathering: { rain: GainNode; wind: GainNode; sources: AudioBufferSourceNode[] } | null = null;
  private motor: { tone: OscillatorNode; throb: OscillatorNode; gain: GainNode; panner: StereoPannerNode } | null = null;

  /** Must run from a click or key press, or the browser keeps audio muted. */
  unlock(): void {
    if (!this.context) {
      this.context = new AudioContext();
      this.out = new DynamicsCompressorNode(this.context, { threshold: -10, knee: 6, ratio: 12, attack: 0.002, release: 0.15 });
      this.out.connect(this.context.destination);
    }
    void this.context.resume();
    if (this.noise) return;
    this.noise = this.context.createBuffer(1, this.context.sampleRate, this.context.sampleRate);
    const data = this.noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }

  /** Use the sounds of an expansion from now on, or only the original's. */
  dress(theme: Theme | null): void {
    this.hush();
    this.theme = theme;
  }

  /** Stop everything that goes on by itself. */
  hush(): void {
    this.engine(0, 0, null, 0);
    for (const b of this.bursts.values()) b.source.onended = null;
    for (const s of [...[...this.bursts.values()].map((b) => b.source), ...this.speech.values()]) s.stop();
    this.bursts.clear();
    this.speech.clear();
    this.surround(null, false);
    this.weather(0, 0);
  }

  private find(name: SoundName, part?: number): Recording | undefined {
    return this.context ? recordingOf(name, this.theme, part) : undefined;
  }

  /** Play one of the original's sounds. Returns null when there is none, so that something else can be played. */
  play(name: SoundName, range: Range, distance: number, pan: number, loudness = 1): AudioBufferSourceNode | null {
    const found = this.find(name);
    return found ? this.start(found, range, distance, pan, loudness, true).source : null;
  }

  /** Like `play`, for sounds nobody misses when there are many. */
  playSmall(name: SoundName, range: Range, distance: number, pan: number, loudness = 1): boolean {
    const c = this.context;
    if (!c || distance > RANGES[range].reach || this.playing > CROWDED) return false;
    if (c.currentTime - (this.started.get(name) ?? -1) < APART) return false;
    this.started.set(name, c.currentTime);
    return this.play(name, range, distance, pan, loudness) !== null;
  }

  private start(found: Recording, range: Range, distance: number, pan: number, loudness: number, late: boolean): { source: AudioBufferSourceNode; gain: GainNode } {
    const c = this.context!;
    const { gain: loud, near, reach } = RANGES[range];
    const source = new AudioBufferSourceNode(c, { buffer: found.buffer });
    const gain = new GainNode(c, { gain: distance > reach ? 0 : (loud * loudness * found.room) / (1 + distance / near) });
    // Air takes the high notes first.
    const air = new BiquadFilterNode(c, { type: "lowpass", frequency: 1200 + 20_000 / (1 + distance / 30) });
    source.connect(air).connect(gain).connect(new StereoPannerNode(c, { pan: pan * 0.7 })).connect(this.out!);
    this.playing++;
    source.addEventListener("ended", () => this.playing--);
    source.start(c.currentTime + (late && range !== "radio" ? distance / 340 : 0));
    return { source, gain };
  }

  /** A burst that goes on for as long as shots keep coming, then dies away. */
  private burstOn(who: number, name: SoundName, tail: SoundName, distance: number, pan: number): void {
    const c = this.context!;
    const now = c.currentTime + distance / 340;
    const old = this.bursts.get(who);
    if (old?.name === name && c.currentTime < old.end) {
      Object.assign(old, { end: now + BURST, distance, pan });
      old.source.stop(old.end);
      return;
    }
    const found = this.find(name);
    if (!found) return;
    const { source, gain } = this.start(found, "shot", distance, pan, 1, true);
    source.loop = true;
    source.stop(now + BURST);
    const burst: Burst = { name, source, gain, end: now + BURST, distance, pan };
    source.onended = () => {
      if (this.bursts.get(who) === burst) this.bursts.delete(who);
      const end = this.find(tail);
      if (end) this.start(end, "shot", burst.distance, burst.pan, 1, false);
    };
    this.bursts.set(who, burst);
  }

  /** Someone speaks or cries out, which cuts off what they were saying. Returns whether they do. `then` runs if they get to finish. */
  say(who: number, name: SoundName, range: "voice" | "talk" | "radio", distance: number, pan: number, part?: number, then?: () => void): boolean {
    const found = distance > RANGES[range].reach ? undefined : this.find(name, part);
    if (!found) return false;
    const words = this.start(found, range, distance, pan, 1, true).source;
    this.silence(who);
    this.speech.set(who, words);
    words.onended = () => {
      if (this.speech.get(who) !== words) return;
      this.speech.delete(who);
      then?.();
    };
    return true;
  }

  silence(who: number): void {
    const words = this.speech.get(who);
    this.speech.delete(who);
    words?.stop();
  }

  isSpeaking(who: number): boolean {
    return this.speech.has(who);
  }

  private loop(name: SoundName, power: number, to: AudioNode): Loop | null {
    const found = this.find(name);
    if (!found) return null;
    const c = this.context!;
    const source = new AudioBufferSourceNode(c, { buffer: found.buffer, loop: true });
    const gain = new GainNode(c, { gain: 0 });
    source.connect(new GainNode(c, { gain: power / found.power })).connect(gain).connect(to);
    source.start(0, Math.random() * found.buffer.duration);
    return { source, gain };
  }

  private end({ source, gain }: Loop): void {
    const c = this.context!;
    gain.gain.setTargetAtTime(0, c.currentTime, 0.1);
    source.stop(c.currentTime + 0.6);
  }

  /** Wind, insects and birds. Call this every frame, with null when there is no match. */
  surround(land: Biome | null, night: boolean): void {
    const c = this.context;
    if (!c) return;
    const key = land && `${land}:${night}`;
    if (this.place && this.place.key !== key) {
      this.place.beds.forEach((b) => this.end(b));
      this.place = null;
    }
    if (!land || !key) return;
    const wait = () => c.currentTime + CALLS[0] + Math.random() * (CALLS[1] - CALLS[0]);
    if (!this.place) {
      const names: SoundName[] = night ? [`bed:${land}`, "bed:night"] : [`bed:${land}`];
      const beds = names.map((n) => this.loop(n, BED_POWER, this.out!)).filter((b) => b !== null);
      for (const b of beds) b.gain.gain.setTargetAtTime(1, c.currentTime, 1);
      this.place = { key, beds, calls: night ? "call:night" : `call:${land}`, nextCall: wait() };
    }
    if (c.currentTime < this.place.nextCall) return;
    this.place.nextCall = wait();
    this.play(this.place.calls, "impact", 15 + Math.random() * 25, Math.random() * 2 - 1);
  }

  /** Falling rain and strong wind, each from 0 to 1. Call this every frame. */
  weather(rain: number, wind: number): void {
    const c = this.context;
    if (!c) return;
    if (!this.weathering) {
      if (rain === 0 && wind === 0) return;
      // Long enough that nobody hears it start over.
      const hiss = c.createBuffer(1, c.sampleRate * 7, c.sampleRate);
      const data = hiss.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      const sources: AudioBufferSourceNode[] = [];
      const bed = (type: BiquadFilterType, frequency: number, rate: number) => {
        const source = new AudioBufferSourceNode(c, { buffer: hiss, loop: true, playbackRate: rate });
        const gain = new GainNode(c, { gain: 0 });
        source.connect(new BiquadFilterNode(c, { type, frequency, Q: 0.4 })).connect(gain).connect(this.out!);
        source.start(0, Math.random() * 7);
        sources.push(source);
        return gain;
      };
      this.weathering = { rain: bed("bandpass", 3200, 1), wind: bed("lowpass", 260, 0.7), sources };
    }
    const gusts = 0.75 + 0.25 * Math.sin(c.currentTime * 0.7) * Math.sin(c.currentTime * 0.31 + 1);
    this.weathering.rain.gain.setTargetAtTime(rain * RAIN_LOUD, c.currentTime, 0.4);
    this.weathering.wind.gain.setTargetAtTime(wind * gusts * WIND_LOUD, c.currentTime, 0.4);
    if (rain > 0 || wind > 0) return;
    for (const s of this.weathering.sources) s.stop(c.currentTime + 2);
    this.weathering = null;
  }

  /** Engine of the loudest vehicle nearby. `effort` runs from 0 (idle) to 1 (flat out). Null when there is none. */
  engine(volume: number, effort: number, kind: VehicleKind | null, pan: number): void {
    const c = this.context;
    if (!c) return;
    if (this.engines && this.engines.kind !== kind) {
      this.end(this.engines.idle);
      this.end(this.engines.drive);
      this.engines = null;
    }
    if (kind && !this.engines) {
      const panner = new StereoPannerNode(c);
      panner.connect(this.out!);
      const idle = this.loop(`idle:${kind}`, ENGINE_POWER, panner);
      const drive = this.loop(`drive:${kind}`, ENGINE_POWER, panner);
      if (idle && drive) this.engines = { kind, idle, drive, panner };
      else [idle, drive].forEach((l) => l && this.end(l));
    }
    if (!this.engines) return this.hum(volume, effort, kind !== null && VEHICLES[kind].type !== "car", pan);
    this.hum(0, 0, false, 0);
    const { idle, drive, panner } = this.engines;
    const moving = Math.min(1, effort * 6);
    idle.gain.gain.setTargetAtTime(volume * (1 - moving), c.currentTime, 0.1);
    drive.gain.gain.setTargetAtTime(volume * moving, c.currentTime, 0.1);
    drive.source.playbackRate.setTargetAtTime(0.8 + effort * 0.4, c.currentTime, 0.15);
    panner.pan.setTargetAtTime(pan * 0.6, c.currentTime, 0.1);
  }

  /** Stands in for an engine. */
  private hum(volume: number, effort: number, deep: boolean, pan: number): void {
    const c = this.context;
    if (!c) return;
    if (!this.motor) {
      if (volume === 0) return;
      const tone = c.createOscillator();
      const throb = c.createOscillator();
      tone.type = throb.type = "sawtooth";
      const filter = c.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = 420;
      const gain = c.createGain();
      gain.gain.value = 0;
      const panner = c.createStereoPanner();
      tone.connect(filter);
      throb.connect(filter);
      filter.connect(gain).connect(panner).connect(this.out!);
      tone.start();
      throb.start();
      this.motor = { tone, throb, gain, panner };
    }
    const { tone, throb, gain, panner } = this.motor;
    // Climb through three gears.
    const gear = Math.min(2, Math.floor(effort * 3));
    const pitch = (deep ? 32 : 44) + (effort * 3 - gear) * 38 + gear * 12;
    tone.frequency.setTargetAtTime(pitch, c.currentTime, 0.08);
    throb.frequency.setTargetAtTime(pitch * 0.505, c.currentTime, 0.08);
    gain.gain.setTargetAtTime(volume * 0.14, c.currentTime, 0.1);
    panner.pan.setTargetAtTime(pan * 0.6, c.currentTime, 0.1);
  }

  /** `pan` runs from -1 (left) to 1 (right). `who` shoots. Enemies carry other makes of the same guns. */
  shot(gun: Voices, who: number, hostile: boolean, distance: number, pan: number): void {
    const make = makesOf(gun, hostile).find((m) => this.find(`shot:${m}`));
    if (!make) return this.burst(VOICE[gun], distance, pan);
    if (distance > RANGES.shot.reach) return;
    if (this.find(`tail:${make}`)) this.burstOn(who, `shot:${make}`, `tail:${make}`, distance, pan);
    else this.play(`shot:${make}`, "shot", distance, pan);
  }

  /** A silenced shot: a dull thump and the action working. `reach` is how far enemies hear it, and nobody hears much past that. */
  silenced(reach: number, distance: number, pan: number): void {
    if (distance > reach * 2) return;
    this.burst({ tone: 620, length: 0.09, gain: 0.1 + reach / 200 }, distance, pan);
    this.burst({ tone: 4200, length: 0.025, gain: 0.07 }, distance, pan);
  }

  reload(gun: GunId, hostile: boolean, distance: number, pan: number): void {
    makesOf(gun, hostile).some((m) => m in WEAPONS && this.playSmall(`reload:${m as WeaponModel}`, "handling", distance, pan));
  }

  explosion(big: boolean, distance: number, pan: number): void {
    if (this.play(big ? "blast:big" : "blast:grenade", "blast", distance, pan)) return;
    this.burst({ tone: 260, length: 1.5, gain: 1.1 }, distance, pan);
    this.burst({ tone: 1400, length: 0.25, gain: 0.5 }, distance, pan);
  }

  /** A shell coming down. */
  whistle(distance: number, pan: number): void {
    if (this.play("whistle", "crash", distance, pan)) return;
    this.voice(1500, 1.2, distance, pan);
  }

  private voice(pitch: number, length: number, distance: number, pan: number): void {
    const c = this.context;
    if (!c || distance > 70) return;
    const at = c.currentTime + distance / 340;
    const tone = c.createOscillator();
    tone.type = "sawtooth";
    tone.frequency.setValueAtTime(pitch, at);
    tone.frequency.exponentialRampToValueAtTime(pitch * 0.62, at + length);
    const mouth = c.createBiquadFilter();
    mouth.type = "bandpass";
    mouth.frequency.value = 850;
    mouth.Q.value = 1.6;
    const gain = c.createGain();
    gain.gain.setValueAtTime(0.4 / (1 + distance / 12), at);
    gain.gain.exponentialRampToValueAtTime(0.0005, at + length);
    const panner = c.createStereoPanner();
    panner.pan.value = pan * 0.7;
    tone.connect(mouth).connect(gain).connect(panner).connect(this.out!);
    tone.start(at);
    tone.stop(at + length);
  }

  /** Something came apart. */
  crumble(what: "stone" | "wood" | "metal" | "trunk", distance: number, pan: number): void {
    if (this.find(`break:${what}`)) {
      this.playSmall(`break:${what}`, "crash", distance, pan);
      return;
    }
    const heavy = what === "stone" || what === "trunk";
    this.burst(heavy ? { tone: 520, length: 0.5, gain: 0.4 } : { tone: 1700, length: 0.2, gain: 0.3 }, distance, pan);
  }

  /** Something wet coming apart. */
  splat(distance: number, pan: number): void {
    this.burst({ tone: 620, length: 0.2, gain: 0.5 }, distance, pan);
    this.burst({ tone: 2600, length: 0.09, gain: 0.2 }, distance, pan);
  }

  /** A window coming down: a crack, then a tinkle. */
  glass(distance: number, pan: number): void {
    if (this.find("break:glass")) {
      this.playSmall("break:glass", "crash", distance, pan);
      return;
    }
    this.burst({ tone: 5200, length: 0.12, gain: 0.35 }, distance, pan);
    this.burst({ tone: 9000, length: 0.55, gain: 0.16 }, distance, pan);
  }

  /** A tyre popping, then the air rushing out. */
  tyre(distance: number, pan: number): void {
    this.burst({ tone: 900, length: 0.14, gain: 0.6 }, distance, pan);
    this.burst({ tone: 6500, length: 0.9, gain: 0.14 }, distance, pan);
  }

  private burst(v: Voice, distance: number, pan: number): void {
    const c = this.context;
    if (!c || !this.noise || distance > 160) return;
    const far = 1 / (1 + distance / 14);
    const source = c.createBufferSource();
    source.buffer = this.noise;
    source.playbackRate.value = 0.85 + Math.random() * 0.25;
    const filter = c.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = v.tone * (0.35 + far * 1.6);
    const gain = c.createGain();
    const length = v.length * (1 + (1 - far) * 0.8);
    const at = c.currentTime + distance / 340;
    gain.gain.setValueAtTime(v.gain * far, at);
    gain.gain.exponentialRampToValueAtTime(0.0005, at + length);
    const panner = c.createStereoPanner();
    panner.pan.value = pan * 0.7;
    source.connect(filter).connect(gain).connect(panner).connect(this.out!);
    source.loop = true;
    source.start(at, Math.random() * 0.4);
    source.stop(at + length);
  }

  /** The selector of a gun. */
  click(): void {
    this.burst({ tone: 5200, length: 0.03, gain: 0.25 }, 0, 0);
  }

  /** Two rising tones when a teammate marks a spot. */
  ping(): void {
    const c = this.context;
    if (!c) return;
    [660, 990].forEach((pitch, i) => {
      const at = c.currentTime + i * 0.11;
      const tone = c.createOscillator();
      tone.frequency.value = pitch;
      const gain = c.createGain();
      gain.gain.setValueAtTime(0.12, at);
      gain.gain.exponentialRampToValueAtTime(0.0005, at + 0.22);
      tone.connect(gain).connect(this.out!);
      tone.start(at);
      tone.stop(at + 0.24);
    });
  }
}
