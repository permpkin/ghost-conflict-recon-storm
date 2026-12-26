import { type Role, SQUAD_ROLES } from "../shared/loadout";
import { find, make } from "./dom";
import { ROLE_TEXT } from "./hud";

/** Who stays longest when the squad gets smaller comes last. */
const BY_USE: readonly Role[] = ["gunner", "sniper", "medic", "assault"];

/** How many soldiers the squad has and which ones, in single player. */
export class SquadPicker {
  private readonly size = find("squad-size");
  private readonly boxes: HTMLInputElement[];
  /** Whoever was picked last comes last. */
  private picked: Role[];

  constructor(roles: readonly Role[]) {
    this.picked = BY_USE.filter((r) => roles.includes(r));
    this.boxes = SQUAD_ROLES.map((role) => {
      const box = make("input", "");
      Object.assign(box, { type: "checkbox", value: role });
      box.addEventListener("change", () => this.pick(role));
      find("squad-roles").append(make("label", "pick", box, make("span", "", ROLE_TEXT[role])));
      return box;
    });
    this.size.addEventListener("change", (e) => this.resize(Number((e.target as HTMLInputElement).value)));
    this.draw();
  }

  get roles(): readonly Role[] {
    return SQUAD_ROLES.filter((r) => this.picked.includes(r));
  }

  private resize(size: number): void {
    const others = BY_USE.filter((r) => !this.picked.includes(r));
    this.picked = [...others, ...this.picked].slice(-size);
    this.draw();
  }

  /** Someone new takes the place of whoever was picked longest ago, so the size stays as chosen. */
  private pick(role: Role): void {
    if (!this.picked.includes(role)) this.picked = [...this.picked.slice(1), role];
    this.draw();
  }

  private draw(): void {
    this.size.querySelector<HTMLInputElement>(`[value="${this.picked.length}"]`)!.checked = true;
    for (const box of this.boxes) box.checked = this.picked.includes(box.value as Role);
  }
}
