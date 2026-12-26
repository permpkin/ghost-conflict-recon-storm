import type { RosterEntry } from "../../shared/protocol";
import { TICK_RATE } from "../../shared/soldier";
import { find, make } from "../dom";
import { CAMERAS, type CameraKind, type ReplayCamera } from "./camera";
import { clock, describe, saveFile } from "./list";
import type { Replay } from "./replay";

const SPEEDS = [0.25, 0.5, 1, 2, 4];
const SKIP = 5;
/** Seconds shown before a death. */
const RUN_UP = 6;
const THOUGHTS = "replay-thoughts";
const KINDS = Object.keys(CAMERAS) as CameraKind[];

export interface PanelLinks {
  replay(): Replay | null;
  camera: ReplayCamera;
  name(id: number): string;
  /** Whether this soldier is on the map now and can be seen. */
  here(id: number): boolean;
  close(): void;
}

/** The bar under a replay: playing, moving through time, cameras and who to watch. */
export class ReplayPanel {
  private readonly root = find("replay");
  private readonly play = find<HTMLButtonElement>("replay-play");
  private readonly slider = find<HTMLInputElement>("replay-time");
  private readonly clock = find("replay-clock");
  private readonly speed = find<HTMLSelectElement>("replay-speed");
  private readonly who = find<HTMLSelectElement>("replay-who");
  private readonly death = find<HTMLButtonElement>("replay-death");
  private readonly cameras = find("replay-cameras");
  private readonly thoughts = find<HTMLButtonElement>("replay-thoughts");
  private dragging = false;
  /** Whether to show what enemies think and say over their heads. */
  showsThoughts = localStorage.getItem(THOUGHTS) !== "off";

  constructor(private readonly links: PanelLinks) {
    this.speed.append(...SPEEDS.map((n) => new Option(`${n}×`, String(n))));
    this.speed.addEventListener("change", () => this.setSpeed(Number(this.speed.value)));
    KINDS.forEach((kind, i) => {
      const b = make("button", "", CAMERAS[kind]);
      b.type = "button";
      b.dataset.kind = kind;
      b.title = `Key ${i + 1}`;
      b.addEventListener("click", () => this.choose(kind));
      this.cameras.append(b);
    });
    this.play.addEventListener("click", () => this.toggle());
    this.slider.addEventListener("input", () => (this.dragging = true));
    this.slider.addEventListener("change", () => {
      this.dragging = false;
      this.jump(Number(this.slider.value));
    });
    this.who.addEventListener("change", () => links.camera.jump());
    this.death.addEventListener("click", () => this.nextDeath());
    this.thoughts.setAttribute("aria-pressed", String(this.showsThoughts));
    this.thoughts.addEventListener("click", () => this.toggleThoughts());
    find("replay-save").addEventListener("click", () => {
      const replay = links.replay();
      if (replay) saveFile(replay.file.header, replay.file.blob);
    });
    find("replay-close").addEventListener("click", () => links.close());
    // Otherwise Space would press the button again.
    this.root.addEventListener("click", (e) => {
      if (e.detail > 0 && e.target instanceof HTMLButtonElement) e.target.blur();
    });
    addEventListener("keydown", (e) => this.press(e));
  }

  /** Who the camera is on: whoever was picked, or else the soldier the player had. */
  get watched(): number | null {
    return this.who.value === "" ? (this.links.replay()?.mine ?? null) : Number(this.who.value);
  }

  open(): void {
    const replay = this.links.replay()!;
    const { header } = replay.file;
    this.root.hidden = false;
    find("replay-title").textContent = describe(header);
    this.slider.max = String(replay.length);
    this.death.hidden = header.deaths.length === 0;
    find("replay-marks").replaceChildren(...header.deaths.map((t) => new Option("", String((t - replay.from) / TICK_RATE))));
    this.who.replaceChildren();
    this.setSpeed(1);
    this.choose("follow");
  }

  close(): void {
    this.root.hidden = true;
    this.dragging = false;
  }

  /** The soldiers in the mission changed. */
  people(roster: RosterEntry[], team: number): void {
    const was = this.who.value;
    const group = (label: string, list: RosterEntry[]) => {
      // Enemies all go by the same name.
      const names = list.map((r) => this.links.name(r.id));
      const text = (name: string, i: number) => (names.indexOf(name) === names.lastIndexOf(name) ? name : `${name} ${i + 1}`);
      const g = make("optgroup", "", ...list.map((r, i) => new Option(text(names[i], i), String(r.id))));
      g.label = label;
      return g;
    };
    this.who.replaceChildren(
      new Option("My soldier", ""),
      group("Our side", roster.filter((r) => r.team === team)),
      group("Enemies", roster.filter((r) => r.team !== team)),
    );
    this.who.value = was;
    if (this.who.selectedIndex < 0) this.who.selectedIndex = 0;
  }

  update(): void {
    const replay = this.links.replay();
    if (!replay) return;
    const text = replay.playing ? "Pause" : "Play";
    if (this.play.textContent !== text) this.play.textContent = text;
    const at = this.dragging ? Number(this.slider.value) : replay.time;
    if (!this.dragging) this.slider.value = String(at);
    const time = `${clock(at)} / ${clock(replay.length)}`;
    if (this.clock.textContent !== time) this.clock.textContent = time;
  }

  private choose(kind: CameraKind): void {
    this.links.camera.choose(kind);
    for (const b of this.cameras.children) b.setAttribute("aria-pressed", String((b as HTMLElement).dataset.kind === kind));
    this.who.disabled = kind === "free";
  }

  private setSpeed(speed: number): void {
    const replay = this.links.replay();
    if (replay) replay.speed = speed;
    this.speed.value = String(speed);
  }

  private toggle(): void {
    const replay = this.links.replay();
    if (!replay) return;
    if (!replay.playing && replay.time >= replay.length) this.jump(0);
    replay.playing = !replay.playing;
  }

  private toggleThoughts(): void {
    this.showsThoughts = !this.showsThoughts;
    localStorage.setItem(THOUGHTS, this.showsThoughts ? "on" : "off");
    this.thoughts.setAttribute("aria-pressed", String(this.showsThoughts));
  }

  private jump(seconds: number): void {
    this.links.camera.jump();
    void this.links.replay()?.jump(seconds);
  }

  /** Go to just before the next death, or back to the first one after the last. */
  private nextDeath(): void {
    const replay = this.links.replay();
    if (!replay) return;
    const starts = replay.file.header.deaths.map((t) => Math.max(0, (t - replay.from) / TICK_RATE - RUN_UP));
    this.who.value = "";
    this.jump(starts.find((t) => t > replay.time + 0.5) ?? starts[0]);
    replay.playing = true;
  }

  /** Watch the next or previous soldier who is on the map. */
  private stepWho(by: number): void {
    const { options } = this.who;
    for (let i = 0; i < options.length; i++) {
      this.who.selectedIndex = (this.who.selectedIndex + by + options.length) % options.length;
      if (this.who.value === "" || this.links.here(Number(this.who.value))) break;
    }
    this.links.camera.jump();
  }

  private press(e: KeyboardEvent): void {
    const replay = this.links.replay();
    if (!replay || e.ctrlKey || e.metaKey || e.altKey) return;
    // Those use the keys themselves.
    if (e.target instanceof HTMLSelectElement || e.target instanceof HTMLInputElement) return;
    if (e.code === "Space" && e.target instanceof HTMLButtonElement) return;
    this.links.camera.press(e.code);
    const camera = /^Digit([1-4])$/.exec(e.code);
    if (camera && !e.repeat) this.choose(KINDS[Number(camera[1]) - 1]);
    else if (e.code === "Space" && !e.repeat) this.toggle();
    else if (e.code === "ArrowLeft") this.jump(replay.time - SKIP);
    else if (e.code === "ArrowRight") this.jump(replay.time + SKIP);
    else if (e.code === "KeyN" || e.code === "KeyB") this.stepWho(e.code === "KeyN" ? 1 : -1);
    else if (e.code === "KeyT" && !e.repeat) this.toggleThoughts();
    else if (e.code === "KeyH" && !e.repeat) this.root.hidden = !this.root.hidden;
    else return;
    e.preventDefault();
  }
}
