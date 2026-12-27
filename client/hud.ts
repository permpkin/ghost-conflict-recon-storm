import type { AlarmRow, Order, PlayerInfo, RosterEntry, SoldierRow } from "../shared/protocol";
import { FIRE_MODES, gunIn, type Outfit, type Role } from "../shared/loadout";
import { isSilenced } from "../shared/silencer";
import { type Body, fireMode, Life, type LifeId, MAX_HP } from "../shared/soldier";
import { find, make } from "./dom";
import { bySquad } from "./squads";

export const ROLE_TEXT: Record<Role, string> = { assault: "Assault", gunner: "Gunner", sniper: "Sniper", medic: "Medic" };
export const ORDER_TEXT: Record<Order, string> = { follow: "Following", hold: "Holding", go: "To marker", man: "Gun crew", ride: "Vehicle crew", grab: "Sneaking up", hide: "Hiding a body" };
const STANCE = ["Standing", "Crouched", "Prone"];

function setText(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

interface Card {
  root: HTMLElement;
  name: HTMLElement;
  role: HTMLElement;
  order: HTMLElement;
  bar: HTMLElement;
}

export class Hud {
  private readonly root = find("hud");
  private readonly reticle = find("reticle");
  private readonly hitmark = find("hitmark");
  private readonly death = find("death");
  private readonly deathHint = find("death-hint");
  private readonly deathNote = find("death-note");
  private readonly offer = find("replay-offer");
  private readonly alarm = find("alarm");
  private readonly objective = find("objective");
  private readonly score = find("score");
  private readonly link = find("link");
  private readonly feed = find("feed");
  private readonly banner = find("banner");
  private readonly prompt = find("prompt");
  private readonly squad = find("squad");
  private readonly weaponName = find("weapon-name");
  private readonly ammo = find("ammo");
  private readonly mode = find("fire-mode");
  private readonly stance = find("stance");
  private readonly stowed = find("stowed");
  private readonly grenades = find("grenades");
  private readonly ring = find<HTMLCanvasElement>("threat").getContext("2d")!;
  private readonly meter = find("stealth");
  private readonly seen = find("seen");
  private readonly noise = find("noise");
  private readonly cover = find("cover");
  private cards = new Map<number, Card>();
  private hitFade: Animation | null = null;

  show(visible: boolean): void {
    this.root.hidden = !visible;
  }

  offerReplay(offered: boolean): void {
    this.offer.hidden = !offered;
  }

  private buildSquad(squad: RosterEntry[], colorOf: (id: number) => string): void {
    this.cards.clear();
    this.squad.replaceChildren();
    const groups = bySquad(squad);
    const several = groups.length > 1;
    this.squad.classList.toggle("several", several);
    // One squad has its cards side by side. Several have a column each, under the number that picks them.
    for (const { squad: number, members } of groups) {
      const column = several ? make("div", "column", make("b", "", `${number + 1}  Squad ${number + 1}`)) : this.squad;
      if (several) this.squad.append(column);
      column.dataset.squad = String(number);
      column.style.setProperty("--squad", colorOf(members[0].id));
      this.buildCards(column, members, !several);
    }
  }

  private buildCards(parent: HTMLElement, soldiers: RosterEntry[], numbered: boolean): void {
    soldiers.forEach((r, i) => {
      const el = (cls: string, parent: HTMLElement) => {
        const d = document.createElement("div");
        d.className = cls;
        parent.append(d);
        return d;
      };
      const root = el("card", parent);
      root.dataset.id = String(r.id);
      const who = el("who", root);
      const name = document.createElement("span");
      const key = document.createElement("span");
      key.textContent = numbered ? String(i + 1) : "";
      who.append(name, key);
      const role = el("role", root);
      const order = el("order", root);
      const bar = document.createElement("i");
      el("hp", root).append(bar);
      this.cards.set(r.id, { root, name, role, order, bar });
    });
  }

  updateSquad(
    squad: RosterEntry[],
    rows: SoldierRow[],
    players: PlayerInfo[],
    mine: number | null,
    picked: (id: number) => boolean,
    orderOf: (id: number) => Order,
    colorOf: (id: number) => string,
  ): void {
    if (squad.length !== this.cards.size || squad.some((r) => !this.cards.has(r.id))) this.buildSquad(squad, colorOf);
    for (const { id, name, role } of squad) {
      const card = this.cards.get(id)!;
      const row = rows[id];
      const life = row[7];
      const human = players.find((p) => p.id === row[10]);
      setText(card.name, human?.name ?? name);
      const state = life === Life.Dead ? "Killed" : life === Life.Downed ? "Down" : ROLE_TEXT[role];
      setText(card.role, state);
      const order = human || life !== Life.Active ? null : orderOf(row[0]);
      setText(card.order, order ? ORDER_TEXT[order] : "");
      card.order.style.color = order === "go" ? colorOf(row[0]) : "";
      card.root.classList.toggle("picked", picked(row[0]));
      card.bar.style.width = `${(row[9] / MAX_HP) * 100}%`;
      card.root.classList.toggle("mine", row[0] === mine);
      card.root.classList.toggle("hurt", row[9] < 50);
      card.root.classList.toggle("down", life !== Life.Active);
    }
  }

  updateWeapon(
    guns: Outfit | null,
    body: Body | null,
    fov: number,
    aim: { x: number; y: number } | null,
    mounted: { name: string; ammo: string; hp: number; reticle: boolean; packs: boolean } | null = null,
  ): void {
    this.reticle.hidden = !body || body.knock > 0 || body.windup > 0 || body.dive !== 0;
    if (!guns || !body) {
      setText(this.ammo, "");
      setText(this.mode, "");
      setText(this.weaponName, "");
      setText(this.stowed, "");
      setText(this.stance, "");
      setText(this.grenades, "");
      return;
    }
    if (mounted) {
      this.reticle.hidden ||= !mounted.reticle;
      setText(this.weaponName, mounted.name);
      setText(this.ammo, mounted.ammo);
      setText(this.mode, "");
      setText(this.stance, `Condition ${Math.round(mounted.hp * 100)}%`);
      setText(this.grenades, "G: leave");
      setText(this.stowed, mounted.packs ? "Hold R: pack up" : "");
      this.drawReticle(body, fov, aim);
      return;
    }
    const gun = gunIn(guns, body.slot);
    const mode = fireMode(gun, body.buttons);
    setText(this.weaponName, isSilenced(guns) ? `${gun.name}, silenced` : gun.name);
    setText(this.mode, mode ? `H: ${FIRE_MODES[mode]}` : "");
    setText(this.stowed, `X: ${gunIn(guns, body.slot === 0 ? 1 : 0).name}`);
    setText(this.ammo, body.reloading > 0 ? "Reloading" : `${body.ammo} / ${body.reserve}`);
    const injured = [body.badArm > 0 && "arm hit", body.badLeg > 0 && "leg hit"].filter((t) => t !== false);
    setText(this.stance, [body.cover ? "In cover" : STANCE[body.stance], ...injured].join(", "));
    setText(this.grenades, `Grenades: ${body.grenades}`);
    this.drawReticle(body, fov, aim);
  }

  private drawReticle(body: Body, fov: number, aim: { x: number; y: number } | null): void {
    // Reticle arms sit on the edge of the actual bullet cone.
    const gap = (Math.tan(body.spread) / Math.tan((fov * Math.PI) / 360)) * (innerHeight / 2);
    this.reticle.style.translate = `${(aim?.x ?? 0).toFixed(1)}px ${(aim?.y ?? 0).toFixed(1)}px`;
    this.reticle.style.setProperty("--gap", `${Math.max(3, gap).toFixed(1)}px`);
  }

  /** The weapon panel shows the vehicle while driving. */
  updateDriving(name: string, speed: number, hp: number, flats: number): void {
    setText(this.weaponName, name);
    setText(this.ammo, `${Math.round(Math.abs(speed) * 3.6)} km/h`);
    setText(this.stance, `Condition ${Math.round(hp * 100)}%${flats ? ` · ${flats} flat ${flats > 1 ? "tyres" : "tyre"}` : ""}`);
  }

  /** The enemies' alert level in stars, which blink when it is about to fall. Null where there is none. */
  setAlarm(row: AlarmRow | null): void {
    this.alarm.hidden = !row || row[0] === 0;
    if (!row || row[0] === 0) return;
    const [level, calm] = row;
    setText(this.alarm, "★".repeat(level) + "☆".repeat(3 - level));
    this.alarm.setAttribute("aria-label", `Alert level ${level} of 3`);
    this.alarm.className = `level${level}${calm ? " calm" : ""}`;
  }

  setStatus(objective: string, score: string, link: string): void {
    setText(this.score, score);
    setText(this.objective, objective);
    setText(this.link, link);
  }

  setBanner(text: string): void {
    setText(this.banner, text);
  }

  /** Darken the screen for a player whose soldier fell. */
  setDeath(notes: { hint: string; note: string } | null): void {
    this.death.hidden = notes === null;
    if (!notes) return;
    setText(this.deathHint, notes.hint);
    setText(this.deathNote, notes.note);
  }

  setPrompt(text: string): void {
    setText(this.prompt, text);
  }

  hit(): void {
    this.hitFade?.cancel();
    this.hitFade = this.hitmark.animate([{ opacity: 1 }, { opacity: 0 }], 260);
  }

  addFeed(text: string): void {
    const li = document.createElement("li");
    li.textContent = text;
    this.feed.append(li);
    while (this.feed.children.length > 5) this.feed.firstElementChild!.remove();
    setTimeout(() => li.remove(), 6000);
  }

  /** How easy the player is to see and hear, from 0 to 1. Without `noise`, nobody is listening. */
  updateMeter(m: { seen: number; noise: number | null; hidden: boolean } | null): void {
    this.meter.hidden = !m;
    if (!m) return;
    this.meter.classList.toggle("safe", m.hidden);
    this.seen.style.transform = `scaleX(${(m.hidden ? 0 : m.seen).toFixed(2)})`;
    this.noise.style.transform = `scaleX(${(m.noise ?? 0).toFixed(2)})`;
    this.noise.parentElement!.parentElement!.hidden = m.noise === null;
    setText(this.cover, m.hidden ? "Hidden" : "");
  }

  /** Round indicator: segments light toward nearby enemies, the centre when one is very close. */
  drawThreat(self: { x: number; z: number; yaw: number } | null, enemies: { x: number; z: number; life: LifeId }[]): void {
    const g = this.ring;
    const c = 66;
    const lit = new Array<number>(8).fill(0);
    let close = 0;
    if (self) {
      for (const e of enemies) {
        const dx = e.x - self.x;
        const dz = e.z - self.z;
        const d = Math.hypot(dx, dz);
        if (d > 45 || e.life !== Life.Active) continue;
        const bearing = self.yaw - Math.atan2(-dx, -dz);
        const slot = ((Math.round(bearing / (Math.PI / 4)) % 8) + 8) % 8;
        lit[slot] = Math.max(lit[slot], 1 - d / 55);
        if (d < 12) close = 1;
      }
    }
    g.clearRect(0, 0, 132, 132);
    g.fillStyle = "rgb(8 18 26 / 0.72)";
    g.beginPath();
    g.arc(c, c, 62, 0, 7);
    g.fill();
    g.strokeStyle = "#6f97ad";
    g.lineWidth = 2;
    g.stroke();
    for (let i = 0; i < 8; i++) {
      const mid = (i * Math.PI) / 4 - Math.PI / 2;
      g.beginPath();
      g.arc(c, c, 52, mid - 0.34, mid + 0.34);
      g.arc(c, c, 27, mid + 0.34, mid - 0.34, true);
      g.closePath();
      g.fillStyle = lit[i] > 0 ? `rgb(232 197 48 / ${0.35 + lit[i] * 0.65})` : "rgb(111 151 173 / 0.2)";
      g.fill();
    }
    g.beginPath();
    g.arc(c, c, 18, 0, 7);
    g.fillStyle = close ? "#d5573b" : "rgb(111 151 173 / 0.28)";
    g.fill();
  }
}
