import {
  type Emplacement, CRATE_STOCK, crateInReach, type Gun, gunInReach, gunMuzzle, KIT_KINDS, type KitKind, KITS, lob, lobTarget,
  PACK_SECONDS, rayGun, setupSpot, type Shell, stepAside, stepGunner, stepShell,
} from "./kits";
import type { Fleet } from "./fleet";
import { type GameMap, standingHeight } from "./map";
import type { Vec3 } from "./math";
import { type ArmsState, type GameEvent, NOBODY, round, type Team } from "./protocol";
import { type Body, Button, DT, has, type Input, Life } from "./soldier";
import { outline } from "./vehicle";
import type { Blast, Soldier } from "./world";

/** More than this and the oldest unmanned one goes, so refilled crates can't fill the map. */
const MAX_GUNS = 12;
/** Vehicles faster than this flatten a gun. */
const CRUSH_SPEED = 2;

export interface Placed extends Emplacement {
  id: number;
  hp: number;
  rounds: number;
  /** Where the barrel points now. */
  aim: { yaw: number; pitch: number };
  gunner: number | null;
  /** Last side to use it, whose bullets pass by. */
  team: Team;
  /** Seconds until it can fire again. Stays with the gun when its crew changes. */
  cooldown: number;
  crate: number;
}

interface Load {
  kind: KitKind;
  rounds: number;
  /** Crate it came from, which gets it back if the carrier dies. */
  crate: number;
}

interface Hooks {
  emit(e: GameEvent): void;
  shoot(s: Soldier, view: number, gun: Gun, muzzle: Vec3): void;
  explode(at: Vec3, by: Soldier, blast: Blast): void;
  launched(s: Soldier, from: Vec3): void;
  random(): number;
}

/** Supply crates, the kits people carry, and the guns they set up. One per round. Server only. */
export class Arsenal {
  guns: Placed[] = [];
  private readonly stock: number[];
  private readonly loads = new Map<number, Load>();
  private shells: { shell: Shell; by: Soldier; blast: Blast }[] = [];
  private nextId = 1;

  constructor(
    private readonly map: GameMap,
    private readonly soldiers: readonly Soldier[],
    private readonly fleet: Fleet,
    private readonly hooks: Hooks,
  ) {
    this.stock = map.crates.map(() => CRATE_STOCK);
  }

  /** Fill every crate again, for example between waves. */
  restock(): void {
    this.stock.fill(CRATE_STOCK);
  }

  gunOf(soldier: number): Placed | null {
    return this.guns.find((g) => g.gunner === soldier) ?? null;
  }

  // -- The use key ---------------------------------------------------------------

  /** Set up what they carry, or else man the gun or open the crate in reach. AI only mans guns. */
  use(s: Soldier): void {
    const human = s.controller !== NOBODY;
    if (human && this.loads.has(s.id)) return this.setUp(s);
    const gun = gunInReach(this.guns, s.body, ({ gunner }) => {
      if (gunner === null) return true;
      // A player can always take over from an AI teammate.
      const crew = this.soldiers[gunner];
      return human && crew.team === s.team && crew.controller === NOBODY;
    });
    if (gun) return this.man(s, gun);
    if (human) this.take(s);
  }

  /** Man one particular gun, if it is free and in reach. */
  manById(s: Soldier, id: number): void {
    const gun = gunInReach(this.guns, s.body, (g) => g.id === id && g.gunner === null);
    if (gun) this.man(s, gun);
  }

  private take(s: Soldier): void {
    const crate = crateInReach(this.map, s.body);
    if (crate < 0 || this.stock[crate] === 0) return;
    this.stock[crate]--;
    const kind = this.map.crates[crate].kit;
    this.carry(s, { kind, rounds: KITS[kind].rounds, crate });
  }

  private carry(s: Soldier, load: Load): void {
    this.loads.set(s.id, load);
    s.body.load = 1;
  }

  private setUp(s: Soldier): void {
    const load = this.loads.get(s.id)!;
    const vehicles = this.fleet.vehicles.map((v) => ({ pose: v.state, kind: v.kind }));
    const { problem, ...spot } = setupSpot(this.map, s.body, load.kind, this.guns, vehicles);
    if (problem !== null) return;
    this.loads.delete(s.id);
    s.body.load = 0;
    const { hp } = KITS[load.kind];
    const gun: Placed = {
      ...spot, id: this.nextId++, hp, rounds: load.rounds, aim: { yaw: spot.yaw, pitch: 0 },
      gunner: null, team: s.team, cooldown: 0.8, crate: load.crate,
    };
    if (this.guns.length >= MAX_GUNS) {
      const spare = this.guns.findIndex((g) => g.gunner === null);
      if (spare >= 0) this.guns.splice(spare, 1);
    }
    this.guns.push(gun);
    this.hooks.emit({ k: "gun", did: "placed", kit: KIT_KINDS.indexOf(gun.kind), at: roundVec(gun) });
    this.man(s, gun);
  }

  /** Put a gun on the map with nobody at it. */
  add(kind: KitKind, { x, y, z, yaw }: Omit<Emplacement, "kind">): void {
    const { hp, rounds } = KITS[kind];
    this.guns.push({ kind, x, y, z, yaw, id: this.nextId++, hp, rounds, aim: { yaw, pitch: 0 }, gunner: null, team: 0, cooldown: 0, crate: -1 });
  }

  /** Take a gun off the map. Returns false when there is none by that id. */
  remove(id: number): boolean {
    const gun = this.guns.find((g) => g.id === id);
    if (!gun) return false;
    if (gun.gunner !== null) this.leave(this.soldiers[gun.gunner]);
    this.guns = this.guns.filter((g) => g !== gun);
    return true;
  }

  private man(s: Soldier, gun: Placed): void {
    if (gun.gunner !== null) this.leave(this.soldiers[gun.gunner]);
    gun.gunner = s.id;
    gun.team = s.team;
    s.useProgress = 0;
    Object.assign(s.body, gun.aim, { cooldown: gun.cooldown, twist: 0, tilt: 0, stagger: 0 });
  }

  leave(s: Soldier): void {
    const gun = this.gunOf(s.id);
    if (!gun) return;
    gun.gunner = null;
    s.useProgress = 0;
    s.body.cooldown = 0.3;
    if (KITS[gun.kind].fires.lob) s.body.pitch = 0;
  }

  // -- Firing --------------------------------------------------------------------

  /** Apply one input from someone manning a gun. */
  control(s: Soldier, gun: Placed, input: Input, view: number): void {
    const b = s.body;
    const fired = stepGunner(this.map, b, gun, gun.rounds, input);
    gun.aim = { yaw: b.yaw, pitch: b.pitch };
    gun.cooldown = b.cooldown;
    if (fired) this.fire(s, gun, view);
    if (!has(input.buttons, Button.Reload) || s.controller === NOBODY || this.loads.has(s.id)) {
      s.useProgress = 0;
      return;
    }
    s.useProgress += DT / PACK_SECONDS;
    if (s.useProgress < 1) return;
    this.leave(s);
    this.guns = this.guns.filter((g) => g !== gun);
    this.carry(s, { kind: gun.kind, rounds: gun.rounds, crate: gun.crate });
  }

  private fire(s: Soldier, gun: Placed, view: number): void {
    gun.rounds--;
    const { yaw, pitch } = gun.aim;
    const { fires } = KITS[gun.kind];
    const muzzle = gunMuzzle(gun, yaw, pitch);
    if (fires.gun) return this.hooks.shoot(s, view, fires.gun, muzzle);
    const to = lobTarget(this.map, gun, yaw, pitch);
    const stray = fires.lob.error * Math.hypot(to.x - gun.x, to.z - gun.z) * Math.sqrt(this.hooks.random());
    const a = this.hooks.random() * Math.PI * 2;
    const shell = lob(muzzle, { ...to, x: to.x + Math.cos(a) * stray, z: to.z + Math.sin(a) * stray });
    this.shells.push({ shell, by: s, blast: fires.lob.blast });
    this.hooks.emit({ k: "launch", id: s.id, from: roundVec(shell.p), v: roundVec(shell.v) });
    this.hooks.launched(s, muzzle);
  }

  /** Run after soldiers and vehicles have moved. */
  step(): void {
    for (const g of this.guns) {
      if (g.gunner === null) {
        g.cooldown = Math.max(0, g.cooldown - DT);
        continue;
      }
      const crew = this.soldiers[g.gunner];
      if (crew.life !== Life.Active || crew.body.knock > 0) this.leave(crew);
    }
    for (const [id, load] of this.loads) {
      if (this.soldiers[id].life !== Life.Dead) continue;
      this.loads.delete(id);
      this.stock[load.crate]++;
    }
    for (const v of this.fleet.vehicles) {
      if (Math.hypot(v.state.v.x, v.state.v.z) < CRUSH_SPEED) continue;
      for (const g of this.guns) {
        if (Math.abs(g.y - v.state.y) < 2 && outline(v.state, v.kind, g.x, g.z).gap < 0.1) this.wreck(g);
      }
    }
    const landed: [Vec3, Soldier, Blast][] = [];
    this.shells = this.shells.filter(({ shell, by, blast }) => {
      const at = stepShell(this.map, shell);
      if (at) landed.push([at, by, blast]);
      return !at;
    });
    for (const hit of landed) this.hooks.explode(...hit);
  }

  // -- Damage --------------------------------------------------------------------

  /** Nearest gun along a ray. A side's own bullets pass its guns, as they pass its soldiers. */
  raycast(o: Vec3, d: Vec3, max: number, team: Team): { t: number; gun: Placed } | null {
    let best: { t: number; gun: Placed } | null = null;
    for (const gun of this.guns) {
      if (gun.team === team) continue;
      const t = rayGun(o, d, gun, gun.aim.yaw);
      if (t < (best?.t ?? max)) best = { t, gun };
    }
    return best;
  }

  hurt(gun: Placed, damage: number): void {
    gun.hp -= damage;
    if (gun.hp <= 0) this.wreck(gun);
  }

  shock(at: Vec3, radius: number, damage: number): void {
    for (const g of this.guns) {
      const near = 1 - Math.hypot(g.x - at.x, g.y + 0.6 - at.y, g.z - at.z) / radius;
      if (near > 0) this.hurt(g, damage * near * 5);
    }
  }

  private wreck(gun: Placed): void {
    if (!this.guns.includes(gun)) return;
    if (gun.gunner !== null) this.leave(this.soldiers[gun.gunner]);
    this.guns = this.guns.filter((g) => g !== gun);
    this.hooks.emit({ k: "gun", did: "wrecked", kit: KIT_KINDS.indexOf(gun.kind), at: roundVec(gun) });
  }

  /** Whatever a gun stood on may have gone. */
  settle(): void {
    for (const g of this.guns) g.y = standingHeight(this.map, g.x, g.z, g.y);
  }

  /** Move someone on foot out of any gun they are touching. */
  keepClear(b: Body): void {
    for (const g of this.guns) stepAside(b, g);
  }

  // -- Snapshots -------------------------------------------------------------------

  /** `hides` says which soldiers the reader must not learn about. Their guns look unmanned. */
  state(hides: (soldier: number) => boolean): ArmsState {
    return {
      stock: [...this.stock],
      loads: [...this.loads].filter(([id]) => !hides(id)).map(([id, l]) => [id, KIT_KINDS.indexOf(l.kind), l.rounds]),
      guns: this.guns.map((g) => {
        const hidden = g.gunner !== null && hides(g.gunner);
        const aim = hidden ? { yaw: g.yaw, pitch: 0 } : g.aim;
        return [
          g.id, KIT_KINDS.indexOf(g.kind), round(g.x, 3), round(g.y, 3), round(g.z, 3), round(g.yaw, 4),
          round(aim.yaw, 3), round(aim.pitch, 3), round(g.hp / KITS[g.kind].hp, 2), g.rounds, hidden ? null : g.gunner,
        ];
      }),
    };
  }
}

const roundVec = (v: Vec3): Vec3 => ({ x: round(v.x, 2), y: round(v.y, 2), z: round(v.z, 2) });
