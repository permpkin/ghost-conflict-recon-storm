import type { WebGLRenderer } from "three";
import { CALIBRES } from "../shared/ballistics";
import { CAMOS, MODELS, type Outfit, type Outfits, packOutfits, parseOutfits, PRIMARIES, type Role, SECONDARIES, SILENCERS, type SilencerId, SQUAD_ROLES, STANDARD, TONES, type Weapon } from "../shared/loadout";
import type { Biome } from "../shared/map";
import type { Team } from "../shared/protocol";
import { find, make, makeButton } from "./dom";
import { ROLE_TEXT } from "./hud";
import { Lineup } from "./lineup";
import { originalSoldier } from "./originals";

const SAVED = "outfits";
/** Turn per pixel dragged. */
const DRAG = 0.01;

export interface GearLinks {
  /** What the squad would look like in the current match or on the map behind the menu. */
  stage(): { biome: Biome; team: Team; versus: boolean };
  /** What to say about when changes count, or nothing outside a match. */
  note(): string;
  closed(outfits: Outfits, changed: boolean): void;
}

type Field = keyof Outfit;
const nameOf = (v: string | Weapon) => (typeof v === "string" ? v : v.name);
const FIELDS: { field: Field; title: string; options: Record<string, string | Weapon> }[] = [
  { field: "primary", title: "Main weapon", options: PRIMARIES },
  { field: "secondary", title: "Sidearm", options: SECONDARIES },
  { field: "silencer", title: "Silencers", options: SILENCERS },
  { field: "model", title: "Model", options: MODELS },
  { field: "camo", title: "Camouflage", options: CAMOS },
  { field: "tone", title: "Skin tone", options: TONES },
];

/** What a gun is good at, each from 0 to 1. */
const RATINGS: [string, (w: Weapon) => number][] = [
  ["Damage", (w) => w.damage / 95],
  ["Fire rate", (w) => 1 / w.interval / 15],
  ["Accuracy", (w) => 1 - Math.sqrt(w.minSpread / 0.0125)],
  ["Control", (w) => 1 - Math.sqrt(w.kick / 0.06)],
  ["Magazine", (w) => Math.sqrt(w.magazine / 100)],
  ["Handling", (w) => 1.25 - w.draw],
];

/** The screen where a player picks guns and looks for the four soldiers of their squad. */
export class Gear {
  outfits: Outfits = parseOutfits(localStorage.getItem(SAVED)) ?? STANDARD;
  private readonly root = find("gear");
  private readonly side = find("gear-side");
  private readonly fields = find("gear-fields");
  private readonly tabs: HTMLButtonElement[];
  private lineup: Lineup | null = null;
  private role: Role = "assault";
  private before = "";

  constructor(private readonly links: GearLinks) {
    this.tabs = SQUAD_ROLES.map((role) => makeButton(ROLE_TEXT[role], () => this.choose(role)));
    find("gear-roles").replaceChildren(...this.tabs);
    find("gear-done").addEventListener("click", () => this.close());
    find("gear-all").addEventListener("click", () => {
      const { camo } = this.outfits[this.role];
      this.keep(Object.fromEntries(SQUAD_ROLES.map((r) => [r, { ...this.outfits[r], camo }])) as Outfits);
      this.lineup?.dress(this.outfits);
    });
    find("gear-reset").addEventListener("click", () => {
      this.keep({ ...this.outfits, [this.role]: STANDARD[this.role] });
      this.redress();
    });
    addEventListener("keydown", (e) => {
      if (!this.open || e.key !== "Escape") return;
      e.preventDefault();
      this.close();
    });
    this.root.addEventListener("pointerdown", (e) => {
      if (e.target === this.root) this.root.setPointerCapture(e.pointerId);
    });
    this.root.addEventListener("pointermove", (e) => {
      if (this.lineup && this.root.hasPointerCapture(e.pointerId)) this.lineup.turn += e.movementX * DRAG;
    });
  }

  get open(): boolean {
    return !this.root.hidden;
  }

  show(): void {
    if (this.open) return;
    const { biome, ...side } = this.links.stage();
    this.before = packOutfits(this.outfits);
    this.lineup = new Lineup(biome, side);
    this.lineup.dress(this.outfits);
    this.root.hidden = false;
    find("gear-note").textContent = this.links.note();
    this.choose(this.role);
    this.tabs[SQUAD_ROLES.indexOf(this.role)].focus();
  }

  close(): void {
    if (!this.open) return;
    this.root.hidden = true;
    this.lineup?.dispose();
    this.lineup = null;
    this.links.closed(this.outfits, packOutfits(this.outfits) !== this.before);
  }

  /** Put silencers on everyone's guns, or take them off. */
  silence(silencer: SilencerId): void {
    this.keep(Object.fromEntries(SQUAD_ROLES.map((r) => [r, { ...this.outfits[r], silencer }])) as Outfits);
  }

  draw(renderer: WebGLRenderer, dt: number): void {
    // On a narrow screen the panel covers everything, and there is nothing to centre on.
    const { width } = this.side.getBoundingClientRect();
    this.lineup?.draw(renderer, dt, width < innerWidth * 0.8 ? width : 0);
  }

  private choose(role: Role): void {
    this.role = role;
    if (this.lineup) Object.assign(this.lineup, { chosen: SQUAD_ROLES.indexOf(role), turn: 0, sidearm: false });
    this.fill();
  }

  private pick(field: Field, value: string): void {
    this.keep({ ...this.outfits, [this.role]: { ...this.outfits[this.role], [field]: value } });
    if (this.lineup && (field === "primary" || field === "secondary")) this.lineup.sidearm = field === "secondary";
    this.redress();
    this.fields.querySelector<HTMLButtonElement>(`[data-pick="${field}:${value}"]`)?.focus();
  }

  private redress(): void {
    this.lineup?.dress(this.outfits, SQUAD_ROLES.indexOf(this.role));
    this.fill();
  }

  private keep(outfits: Outfits): void {
    this.outfits = outfits;
    localStorage.setItem(SAVED, packOutfits(outfits));
  }

  private fill(): void {
    const outfit = this.outfits[this.role];
    this.tabs.forEach((b, i) => b.setAttribute("aria-pressed", String(SQUAD_ROLES[i] === this.role)));
    // The original's people have faces of their own.
    const originals = originalSoldier("squad:assault", "auto") !== undefined;
    this.fields.replaceChildren(
      ...FIELDS.filter(({ field }) => !(field === "tone" && originals)).map(({ field, title, options }) => {
        const box = make("fieldset", "", make("legend", "", title));
        const list = make("div", "picks");
        for (const [value, option] of Object.entries(options)) {
          const b = makeButton(nameOf(option), () => this.pick(field, value));
          b.dataset.pick = `${field}:${value}`;
          b.setAttribute("aria-pressed", String(outfit[field] === value));
          list.append(b);
        }
        box.append(list);
        const chosen = options[outfit[field]];
        if (typeof chosen !== "string") box.append(ratings(chosen));
        return box;
      }),
    );
  }
}

function ratings(w: Weapon): HTMLElement {
  const list = make("div", "ratings");
  for (const [title, rate] of RATINGS) {
    const bar = make("i", "");
    bar.style.width = `${Math.round(Math.min(1, Math.max(0.04, rate(w))) * 100)}%`;
    list.append(make("span", "", title), make("b", "", bar));
  }
  list.append(make("small", "", `${CALIBRES[w.calibre].label}, ${w.damage} damage, ${Math.round(60 / w.interval)} a minute, ${w.magazine} rounds, ${w.reload} s to reload`));
  return list;
}
