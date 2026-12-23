import { clamp } from "../shared/math";
import { Button, Stance, type StanceId } from "../shared/soldier";

export interface Actions {
  pickSoldier(slot: number): void;
  nextSoldier(): void;
  toggleOrder(): void;
}

/** Keyboard and mouse state. The mouse is captured while playing. */
export class Controls {
  yaw = 0;
  pitch = 0;
  stance: StanceId = Stance.Stand;
  zoom = 1;
  enabled = false;
  private readonly keys = new Set<string>();
  private firing = false;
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
      if (e.button === 0) this.firing = true;
      if (e.button === 2) this.aiming = true;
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
    addEventListener("keyup", (e) => this.keys.delete(e.code));
    const release = () => {
      this.keys.clear();
      this.firing = this.aiming = false;
    };
    addEventListener("blur", release);
    document.addEventListener("pointerlockchange", () => {
      if (document.pointerLockElement !== canvas) release();
    });
  }

  capture(): void {
    // Browsers refuse the lock right after Escape. The next click tries again.
    Promise.resolve(this.canvas.requestPointerLock()).catch(() => undefined);
  }

  get captured(): boolean {
    return document.pointerLockElement === this.canvas;
  }

  private press(e: KeyboardEvent): void {
    if (!this.enabled || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.code === "Tab" || e.code === "Space") e.preventDefault();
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
        this.left = !this.left;
        break;
      case "KeyF":
        this.actions.toggleOrder();
        break;
      case "Tab":
        this.actions.nextSoldier();
        break;
      case "ShiftLeft":
        this.stance = Stance.Stand;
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

  read() {
    const held = (code: string, flag: number) => (this.keys.has(code) ? flag : 0);
    return {
      mx: this.axis("KeyD", "KeyA"),
      mz: this.axis("KeyW", "KeyS"),
      yaw: this.yaw,
      pitch: this.pitch,
      stance: this.stance,
      buttons:
        (this.firing ? Button.Fire : 0) |
        (this.aiming ? Button.Aim : 0) |
        (this.left ? Button.LeftShoulder : 0) |
        held("ShiftLeft", Button.Sprint) |
        held("KeyR", Button.Reload) |
        held("KeyE", Button.Use) |
        held("KeyG", Button.Ride) |
        held("Space", Button.Handbrake),
    };
  }
}
