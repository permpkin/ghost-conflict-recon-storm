import type { FireMode } from "../shared/loadout";
import { clamp } from "../shared/math";
import { Button, Stance, type StanceId } from "../shared/soldier";

export interface Actions {
  pickSoldier(slot: number): void;
  nextSoldier(): void;
  /** The order key went down or up. A cancelled press sends nothing. */
  orderKey(state: "down" | "up" | "cancel"): void;
  /** Say more about the last order: which way to watch, or which seat. */
  refineOrder(): void;
  scroll(direction: 1 | -1): void;
  /** The key to mark an enemy went down or up. */
  markKey(state: "down" | "up" | "cancel"): void;
  /** Those with a target shoot. */
  goCode(): void;
  /** Put silencers on or take them off. */
  silencers(): void;
  /** Take cover, or leave it. */
  coverKey(): void;
  /** Bring up the planning map. */
  openMap(): void;
  /** Command the squad from above. */
  takeCommand(): void;
  /** Turn the selector of the gun in hand. */
  nextFireMode(): void;
  /** Change between looking over the shoulder and out of the eyes. */
  switchView(): void;
  /** Show or hide what enemies see, hear and think. */
  switchDebug(): void;
  /** Leave to see the mission again, when that is on offer. */
  watchReplay(): void;
}

/** Share of normal speed while creeping, by stance. Keeps everyone under `STEALTH.creep`, even on a diagonal. */
const CREEP = [0.29, 0.52, 1] as const;

/** Keyboard and mouse state. The mouse is captured while playing. */
export class Controls {
  yaw = 0;
  pitch = 0;
  stance: StanceId = Stance.Stand;
  /** Pistol in hand. */
  sidearm = false;
  /** Torch on the gun, or headlights at the wheel. */
  torch = false;
  zoom = 1;
  /** What the selector of the gun in hand is on. */
  mode: FireMode = "auto";
  /** Looking out of the soldier's eyes. */
  firstPerson = false;
  enabled = false;
  private readonly keys = new Set<string>();
  private firing = false;
  /** A click since the last input, which may already be over. */
  private clicked = false;
  private aiming = false;
  private left = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly actions: Actions,
  ) {
    canvas.addEventListener("mousedown", (e) => {
      if (!this.enabled) return;
      if (document.pointerLockElement !== canvas) {
        this.capture();
        return;
      }
      if (e.button === 0) this.firing = this.clicked = true;
      if (e.button === 2) this.aiming = true;
      if (e.button === 1) {
        e.preventDefault();
        this.actions.refineOrder();
      }
    });
    addEventListener("mouseup", (e) => {
      if (e.button === 0) this.firing = false;
      if (e.button === 2) this.aiming = false;
    });
    canvas.addEventListener("contextmenu", (e) => e.preventDefault());
    addEventListener("mousemove", (e) => {
      if (document.pointerLockElement !== canvas) return;
      const speed = 0.0022 * this.zoom;
      this.yaw -= e.movementX * speed;
      this.pitch = clamp(this.pitch - e.movementY * speed, -1.2, 1.2);
    });
    addEventListener("keydown", (e) => this.press(e));
    addEventListener("keyup", (e) => {
      // Letting go of Alt would otherwise open the browser's menu on Windows.
      if (this.enabled && e.code === "AltLeft") e.preventDefault();
      if (e.code === "KeyF" && this.keys.has("KeyF")) this.actions.orderKey("up");
      if (e.code === "KeyN" && this.keys.has("KeyN")) this.actions.markKey("up");
      this.keys.delete(e.code);
    });
    canvas.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        if (this.enabled && e.deltaY !== 0) this.actions.scroll(e.deltaY > 0 ? 1 : -1);
      },
      { passive: false },
    );
    addEventListener("blur", () => this.release());
    document.addEventListener("pointerlockchange", () => {
      if (document.pointerLockElement !== canvas) this.release();
    });
  }

  /** Hand the mouse and keyboard to something else, and let go of everything held. */
  suspend(): void {
    this.enabled = false;
    this.release();
    document.exitPointerLock();
  }

  capture(): void {
    // Browsers refuse the lock right after Escape. The next click tries again.
    Promise.resolve(this.canvas.requestPointerLock()).catch(() => undefined);
  }

  get scoreboard(): boolean {
    return this.keys.has("KeyV");
  }

  /** Moving faster, and having those who get an order do so. */
  get hurrying(): boolean {
    return this.keys.has("ShiftLeft");
  }

  get captured(): boolean {
    return document.pointerLockElement === this.canvas;
  }

  private release(): void {
    if (this.keys.has("KeyF")) this.actions.orderKey("cancel");
    if (this.keys.has("KeyN")) this.actions.markKey("cancel");
    this.keys.clear();
    this.firing = this.clicked = this.aiming = false;
  }

  private press(e: KeyboardEvent): void {
    if (!this.enabled || e.ctrlKey || e.metaKey) return;
    if (["Tab", "Space", "AltLeft"].includes(e.code) || e.altKey) e.preventDefault();
    this.keys.add(e.code);
    if (e.repeat) return;
    const toggle = (s: StanceId) => (this.stance = this.stance === s ? Stance.Stand : s);
    switch (e.code) {
      case "KeyC":
        toggle(Stance.Crouch);
        break;
      case "KeyZ":
        toggle(Stance.Prone);
        break;
      case "KeyQ":
        this.left = true;
        break;
      case "KeyE":
        this.left = false;
        break;
      case "KeyF":
        this.actions.orderKey("down");
        break;
      case "KeyN":
        this.actions.markKey("down");
        break;
      case "KeyJ":
        this.actions.goCode();
        break;
      case "KeyK":
        this.actions.silencers();
        break;
      case "KeyM":
        this.actions.openMap();
        break;
      case "KeyO":
        this.actions.takeCommand();
        break;
      case "KeyH":
        this.actions.nextFireMode();
        break;
      case "KeyY":
        this.actions.switchView();
        break;
      case "KeyU":
        this.actions.switchDebug();
        break;
      case "KeyP":
        this.actions.watchReplay();
        break;
      case "KeyB":
        this.actions.refineOrder();
        break;
      case "KeyX":
        this.sidearm = !this.sidearm;
        break;
      case "KeyL":
        this.torch = !this.torch;
        break;
      case "Space":
        this.actions.coverKey();
        break;
      case "Tab":
        this.actions.nextSoldier();
        break;
      default: {
        const slot = /^Digit([1-4])$/.exec(e.code);
        if (slot) this.actions.pickSoldier(Number(slot[1]) - 1);
      }
    }
  }

  private axis(plus: string, minus: string): number {
    return (this.keys.has(plus) ? 1 : 0) - (this.keys.has(minus) ? 1 : 0);
  }

  /** Lean toward the side last pressed. The camera stays on that side afterwards. */
  private lean(): number {
    return this.keys.has(this.left ? "KeyQ" : "KeyE") ? Button.Lean : 0;
  }

  /** What was clicked has been acted on. */
  spend(): void {
    this.clicked = false;
  }

  read() {
    const creep = this.keys.has("AltLeft");
    const pace = creep ? CREEP[this.stance] : 1;
    const held = (code: string, flag: number) => (this.keys.has(code) ? flag : 0);
    return {
      mx: this.axis("KeyD", "KeyA") * pace,
      mz: this.axis("KeyW", "KeyS") * pace,
      yaw: this.yaw,
      pitch: this.pitch,
      stance: this.stance,
      buttons:
        (this.firing || this.clicked ? Button.Fire : 0) |
        (this.mode === "burst" ? Button.Burst : this.mode === "semi" ? Button.Single : 0) |
        (this.firstPerson ? Button.FirstPerson : 0) |
        (this.aiming ? Button.Aim : 0) |
        (this.left ? Button.LeftShoulder : 0) |
        (this.sidearm ? Button.Sidearm : 0) |
        (this.torch ? Button.Torch : 0) |
        (creep ? 0 : held("ShiftLeft", Button.Sprint)) |
        held("KeyR", Button.Reload) |
        held("KeyT", Button.Throw) |
        held("KeyG", Button.Use | Button.Ride) |
        held("Space", Button.Handbrake) |
        this.lean(),
    };
  }
}
