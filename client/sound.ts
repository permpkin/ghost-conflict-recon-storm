import type { KitKind } from "../shared/kits";
import type { GunId } from "../shared/loadout";

interface Voice {
  tone: number;
  length: number;
  gain: number;
}

type Voices = GunId | KitKind;

const VOICE: Record<Voices, Voice> = {
  turret: { tone: 850, length: 0.22, gain: 0.5 },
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

/** Placeholder gunfire made from filtered noise. */
export class Sound {
  private context: AudioContext | null = null;
  private noise: AudioBuffer | null = null;
  private motor: { tone: OscillatorNode; throb: OscillatorNode; gain: GainNode; panner: StereoPannerNode } | null = null;

  /** Must run from a click or key press, or the browser keeps audio muted. */
  unlock(): void {
    this.context ??= new AudioContext();
    void this.context.resume();
    if (this.noise) return;
    this.noise = this.context.createBuffer(1, this.context.sampleRate, this.context.sampleRate);
    const data = this.noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }

  /** Placeholder engine for the loudest vehicle nearby. `effort` runs from 0 (idle) to 1 (flat out). */
  engine(volume: number, effort: number, deep: boolean, pan: number): void {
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
      filter.connect(gain).connect(panner).connect(c.destination);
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

  /** `pan` runs from -1 (left) to 1 (right). */
  shot(gun: Voices, distance: number, pan: number): void {
    this.burst(VOICE[gun], distance, pan);
  }

  explosion(distance: number, pan: number): void {
    this.burst({ tone: 260, length: 1.5, gain: 1.1 }, distance, pan);
    this.burst({ tone: 1400, length: 0.25, gain: 0.5 }, distance, pan);
  }

  /** Placeholder for an enemy yelling to the others: two rough, falling syllables. */
  shout(distance: number, pan: number): void {
    [0, 0.2].forEach((wait, i) => this.voice(330 - i * 50, 0.17 + i * 0.1, wait, distance, pan));
  }

  /** A shell coming down. */
  whistle(distance: number, pan: number): void {
    this.voice(1500, 1.2, 0, distance, pan);
  }

  private voice(pitch: number, length: number, wait: number, distance: number, pan: number): void {
    const c = this.context;
    if (!c || distance > 70) return;
    const at = c.currentTime + wait + distance / 340;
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
    tone.connect(mouth).connect(gain).connect(panner).connect(c.destination);
    tone.start(at);
    tone.stop(at + length);
  }

  /** Short crackle from a radio in use. */
  static(distance: number, pan: number): void {
    if (distance < 40) this.burst({ tone: 5200, length: 0.22, gain: 0.16 }, distance, pan);
  }

  /** Something came apart. `heavy` things sound lower. */
  crumble(heavy: boolean, distance: number, pan: number): void {
    this.burst(heavy ? { tone: 520, length: 0.5, gain: 0.4 } : { tone: 1700, length: 0.2, gain: 0.3 }, distance, pan);
  }

  /** Something wet coming apart. */
  splat(distance: number, pan: number): void {
    this.burst({ tone: 620, length: 0.2, gain: 0.5 }, distance, pan);
    this.burst({ tone: 2600, length: 0.09, gain: 0.2 }, distance, pan);
  }

  /** A window coming down: a crack, then a tinkle. */
  glass(distance: number, pan: number): void {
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
    source.connect(filter).connect(gain).connect(panner).connect(c.destination);
    source.loop = true;
    source.start(at, Math.random() * 0.4);
    source.stop(at + length);
  }

  /** A sharp sting: an enemy in view has spotted someone. */
  alarm(pan: number): void {
    const c = this.context;
    if (!c) return;
    const at = c.currentTime;
    const gain = c.createGain();
    gain.gain.setValueAtTime(0.0005, at);
    gain.gain.exponentialRampToValueAtTime(0.16, at + 0.015);
    gain.gain.setValueAtTime(0.16, at + 0.14);
    gain.gain.exponentialRampToValueAtTime(0.0005, at + 0.7);
    const panner = c.createStereoPanner();
    panner.pan.value = pan * 0.5;
    gain.connect(panner).connect(c.destination);
    for (const pitch of [740, 1046, 1568]) {
      const tone = c.createOscillator();
      tone.type = "triangle";
      tone.frequency.setValueAtTime(pitch * 0.94, at);
      tone.frequency.exponentialRampToValueAtTime(pitch, at + 0.05);
      tone.connect(gain);
      tone.start(at);
      tone.stop(at + 0.72);
    }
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
      tone.connect(gain).connect(c.destination);
      tone.start(at);
      tone.stop(at + 0.24);
    });
  }
}
