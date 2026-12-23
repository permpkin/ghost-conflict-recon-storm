import type { Role } from "../shared/soldier";

const VOICE: Record<Role, { tone: number; length: number; gain: number }> = {
  assault: { tone: 1500, length: 0.16, gain: 0.32 },
  medic: { tone: 1900, length: 0.13, gain: 0.28 },
  gunner: { tone: 1050, length: 0.18, gain: 0.36 },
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

  blast(distance: number, pan: number): void {
    this.burst({ tone: 420, length: 1.6, gain: 0.9 }, distance, pan);
  }

  /** `pan` runs from -1 (left) to 1 (right). */
  shot(role: Role, distance: number, pan: number): void {
    this.burst(VOICE[role], distance, pan);
  }

  private burst(v: { tone: number; length: number; gain: number }, distance: number, pan: number): void {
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
    source.start(at, Math.random() * 0.4, length);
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
