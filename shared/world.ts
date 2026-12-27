import { Arsenal, type Placed } from "./arsenal";
import { Alarm } from "./alarm";
import { ALERT, Awareness } from "./awareness";
import { Chain } from "./chain";
import { Chores } from "./chores";
import { Vigil } from "./vigil";
import { type Difficulty, GrenadeIssue, HARDNESS } from "./difficulty";
import { Dive } from "./dive";
import { Fleet, type Vehicle, VehicleStatus } from "./fleet";
import { type Grenade, GRENADE_BLAST, stepGrenade, throwGrenade } from "./grenade";
import { canReachBody, Hauls, hidingSpot, isTuckedAway } from "./haul";
import { Grip, HAUL_SPEED, Holds, HOLD, isBehind, type Pair } from "./hold";
import { damageLeft, DEADLY, energyAt, forceAt, partHit, tearsOff, type Torn } from "./ballistics";
import { applyImpact, injure, injuries, isKnockedDown, type Push, RISE_TIME } from "./impact";
import { Feed, MAX_LAG, type Subject, type Viewpoint } from "./interest";
import {
  type Box,
  type GameMap,
  type Spawn,
  hasLineOfSight,
  MAX_WADE,
  panesBetween,
  rayBox,
  raycastWorld,
  standingHeight,
  terrainHeight,
  waterDepth,
  type WorldHit,
} from "./map";
import { clamp, distance2d, headingTo, pointAlong, turnToward, type Vec3 } from "./math";
import { jobRow, walkTicks } from "./jobs";
import { type Gun, spotProblem } from "./kits";
import { fullLoad, gunIn, type Outfit, type Outfits, type Role, SQUAD_ROLES, STANDARD } from "./loadout";
import type { Point } from "./nav";
import { footprint, isFoliage, usualItem } from "./items";
import { afterOrder, type Command, endOf, followOrder } from "./orders";
import {
  MOST_COMMANDED,
  ALONE,
  type AiInput,
  type ArmsState,
  type AlarmRow,
  type CargoRow,
  DEFAULT_SIZE,
  type GameEvent,
  type GrenadeRow,
  type Mark,
  type MatchSize,
  MAX_INPUTS,
  type Mode,
  NOBODY,
  type OrderRow,
  ORDERS,
  type OwnState,
  type HeardRow,
  type JobRow,
  type PostureRow,
  MAX_ROUNDS,
  ROUND_SECONDS,
  ROUNDS_TO_WIN,
  type Tally,
  type TargetKind,
  type TargetRow,
  mostSquads,
  SQUAD_SIZE,
  type Phase,
  type PlayerInfo,
  type RosterEntry,
  round,
  type SoldierRow,
  type Station,
  type Team,
  type WaveRow,
  type WaveTraits,
} from "./protocol";
import { covers, type PropChange, Props, type Removable, SANDBOX, type Spawnable } from "./sandbox";
import { type Break, Scenery } from "./scenery";
import { Sightings } from "./sight";
import { isSilenced, SILENCER, silencedReach } from "./silencer";
import { footNoise, isHidden, STEALTH } from "./stealth";
import {
  applyKick,
  type Body,
  bodyPoints,
  Button,
  createBody,
  DT,
  GRENADES,
  gunDirection,
  has,
  type HitZone,
  type Input,
  eyePosition,
  Life,
  type LifeId,
  MAX_HP,
  muzzlePosition,
  overCover,
  rayPockets,
  raySoldier,
  RIDER_CAMERA_RISE,
  sightOrigin,
  SQUAD_SPACING,
  Stance,
  stepBody,
  type Target,
  TICK_RATE,
  WEAPON_RANGE,
  ZONE_DAMAGE,
} from "./soldier";
import { solidsAround } from "./solids";
import { isDark } from "./sun";
import { type Party, TARGET, Targets } from "./targets";
import { type Temper, temperOf } from "./temper";
import { dutyOf, outline, type Pose, seatPoint, toWorld, VEHICLES, type VehicleState } from "./vehicle";
import { type Entries, findEntries, mostAlive, WAVE_VEHICLES, WaveDirector, waveStart } from "./waves";

const BLEED_OUT_TICKS = 60 * TICK_RATE;
const ROUND_BREAK_TICKS = 8 * TICK_RATE;
/** On top of this, those who are updated less often are seen further in the past. */
const MAX_REWIND_TICKS = 10 + MAX_INPUTS - 1;
const HISTORY_TICKS = MAX_REWIND_TICKS + MAX_LAG + 2;
const HOST_SILENCE_TICKS = 45;
const AI_INPUT_EXPIRY_TICKS = 15;
const AI_TURN_RATE = 7;
/** How often each player's movement is listened for. */
const NOISE_TICKS = 5;
const USE_RANGE = 1.8;
const REVIVE_SECONDS = { medic: 2.5, other: 6 };
const HEAL_PER_SECOND = 22;
const VEHICLE_BLAST: Blast = { radius: 8, power: 1000, damage: 160 };
const DRUM_BLAST: Blast = { radius: 6, power: 1000, damage: 150 };
/** How far a single placed enemy strolls from their spot. */
const GUARD_RADIUS = 4;
/** Every zone with company has one radio. Enemies placed one by one share them. */
const GUARDS_PER_RADIO = 4;
/** Reach of the threat ring for enemies out of sight. */
const HEARING = 44;
/** How long people see a marker meant for them. */
const MARK_TICKS = 20 * TICK_RATE;
/** Keeps clear of the map edge, which AI can't walk on. */
const MARK_MARGIN = 6;
/** A whole team told to man one gun also takes others this close to it. */
const GUN_GROUP = 12;
/** Points nearer than this to a marker say nothing about a direction. */
const MIN_FACING = 0.7;
/** How close AI soldiers and drivers pass by the places on their way. */
const PASS = { walk: 2.5, drive: 7 };
/** After getting nowhere for this long, they skip to the next place. */
const STUCK_TICKS = 12 * TICK_RATE;
/** Moving a soldier for longer than this ends the order they had. Less happens while switching through the squad. */
const STEER_TICKS = TICK_RATE / 2;
/** How close to a marker counts as there, on foot and driving. A whole squad spreads out around one. */
const THERE = 6;
const PARKED = 10;

/** Enemies in co-op per squad after the first, as a share of those on the map, and the most there can be. */
const GARRISON_SHARE = 0.5;
const MOST_ENEMIES = 64;
/** Those who come with a squad that joins later appear at least this far from players. */
const REINFORCE_RANGE = 35;
/** Why nothing more goes on the debug map. */
const IN_THE_WAY = "Something is in the way";
const FULL = "The map can't take any more. Clear it to go on";
/** Squads after the first start this far apart, beside and behind it. */
const SQUAD_AREA = { x: 9, z: 4 };
/** How far from their place in the start area someone may be put when it is blocked. */
const START_SEARCH = 30;
/** Commanders hear nothing about what happens further than this from their squad, wherever they look. */
const COMMAND_REACH = 60;

const SQUAD_NAMES = [
  ["Mercer", "Boone", "Reyes", "Hale"],
  ["Volkov", "Dragan", "Sokol", "Petrov"],
] as const;

export interface Blast {
  radius: number;
  /** Damage to scenery and to soldiers at the centre. */
  power: number;
  damage: number;
}

export interface Soldier {
  id: number;
  team: Team;
  role: Role;
  outfit: Outfit;
  name: string;
  /** Number of their squad on their side. Placed enemies and waves have none. */
  squad?: number;
  zone?: { x: number; y?: number; z: number; radius: number };
  radio?: boolean;
  route?: number;
  /** Id of the vehicle this enemy crews. No other AI may drive it. */
  crew?: number;
  wave?: WaveTraits;
  /** Placed enemies and waves have a rank and a will of their own. */
  temper?: Temper;
  /** Not on the map: a place for an enemy of a later wave. */
  gone?: boolean;
  body: Body;
  hp: number;
  life: LifeId;
  bleedOut: number;
  /** Player steering this soldier, or 0 for AI. */
  controller: number;
  useProgress: number;
  /** Standing order, used while AI steers this soldier. */
  order: Command;
  /** The order they had when a player took over. It goes on when that player leaves. */
  paused: Command | null;
  /** That order was still being carried out, so moving them doesn't end it. */
  underway: boolean;
  /** Ticks the player steering them has been moving them for. */
  steered: number;
  /** The last place they got away from while under orders, and when. */
  held: { x: number; z: number; tick: number };
  aiInput: Input | null;
  aiInputTick: number;
  /** Tick of the last shot, and of the last one with a flash, which gives a hiding soldier away. */
  firedAt: number;
  flashedAt: number;
  /** Where they were when last listened for. Someone whose connection stalls stands still but keeps their velocity. */
  trod: { x: number; z: number };
}

/** What `World` knows about a match that just ended. */
export interface Result {
  winner: Team | null;
  score: [number, number];
  seconds: number;
  /** Everyone who took part, by player id, including those who left. */
  tallies: Map<number, Tally>;
}

interface Player {
  id: number;
  name: string;
  team: Team;
  /** Side to move to when the next round starts. */
  next: Team | null;
  tally: Tally;
  soldier: number | null;
  /** Leads `squad` from above, or every squad in single player, and has no soldier. */
  commands: boolean;
  /** What a commander looks at. */
  look: { x: number; z: number } | null;
  /** What they picked for their squad. */
  outfits: Outfits;
  /** Squad they chose, which they return to. */
  home: number;
  /** Squad of the soldier they have or last had. */
  squad: number;
  queue: { input: Input; view: number }[];
  /** Inputs that arrived together last time. */
  batch: number;
  feeds: { soldiers: Feed; vehicles: Feed };
  credit: number;
  ack: number;
  joined: number;
  heardAt: number;
}

interface PlacedMark extends Omit<Mark, "via" | "fast"> {
  team: Team;
  squad: number;
  /** The order it gave. Whoever still has this very order is still sent there. */
  order: Soldier["order"];
  person: number | null;
  all: boolean;
  until: number;
}

/**
 * The authoritative match. Runs in the Durable Object and has no I/O of its own.
 * The host player only suggests AI inputs; movement, hits and health are decided here.
 */
export class World {
  readonly map: GameMap;
  readonly scenery: Scenery;
  readonly players = new Map<number, Player>();
  soldiers: Soldier[] = [];
  fleet!: Fleet;
  arsenal!: Arsenal;
  awareness!: Awareness;
  private chain: Chain | null = null;
  private chores: Chores | null = null;
  private vigil: Vigil | null = null;
  private alarm: Alarm | null = null;
  holds!: Holds<Soldier>;
  private hauls!: Hauls<Soldier>;
  private targets!: Targets;
  private waves: WaveDirector | null = null;
  /** Worked out once, because the ways in don't depend on the round. */
  private readonly entries: Entries | null;
  /** Soldiers who arrived or changed since clients last heard. */
  private readonly recruits = new Set<number>();
  /** What was put on the debug map, and what about it clients haven't heard yet. */
  private readonly props: Props;
  private propChanges: PropChange[] = [];
  /** Squads on each side this round. Both sides of a versus match have the same number. */
  private squads = 0;
  /** Where each side started this round. */
  private starts!: readonly [Spawn, Spawn];
  /** Enemies the map places, before larger squads bring more. */
  private garrison = 0;
  tick = 0;
  round = 0;
  phase: Phase = "playing";
  /** Each side's AI runs in the browser of someone on that side, so nobody controls an opponent's bots. */
  hosts: [number, number] = [NOBODY, NOBODY];
  score: [number, number] = [0, 0];
  /** The round that just ended decided the match. */
  over = false;
  /** Set when the player list changed and clients should get it again. */
  playersChanged = false;
  /** Set when only their tallies did. */
  scoresChanged = false;

  private hostSince = [0, 0];
  private hostHeardAt = [0, 0];
  private roundEndTick = 0;
  private roundStartTick = 0;
  private matchStartTick = 0;
  /** Rounds started in this match. */
  private matchRound = 0;
  private tallies = new Map<number, Tally>();
  private readonly votes = new Map<number, Set<number>>();
  private readonly sightings: Sightings;
  private marks: PlacedMark[] = [];
  private nextMark = 1;
  private events: GameEvent[] = [];
  private grenades: { id: number; by: Soldier; body: Grenade }[] = [];
  private nextGrenade = 1;
  private issue!: GrenadeIssue;
  private fuses: { tick: number; at: Vec3; by: Soldier }[] = [];
  /** Rows for each view, as text, and the tick they are from. */
  private written: { tick: number; soldiers: Map<Team | null, Subject[]>; vehicles: Subject[] } | null = null;
  private history: { tick: number; targets: Map<number, Target>; vehicles: Pose[] }[] = [];

  constructor(
    readonly mode: Mode,
    private readonly random: () => number = Math.random,
    map: GameMap,
    /** Strangers may join, so keep the number of people on each side even. */
    private readonly balanced = false,
    /** Places for players. AI takes those nobody has. */
    readonly size: MatchSize = DEFAULT_SIZE[mode],
    /** Of placed enemies and waves. Versus has neither. */
    readonly difficulty: Difficulty = "normal",
    /** Whether players may command a squad from above. */
    readonly commanders = true,
    /** Who is in each squad. */
    readonly roles: readonly Role[] = SQUAD_ROLES,
    /** Squads in single player, all of them the player's. */
    private readonly fielded = 1,
    /** The debug map: the only player commands from above and puts everything there while it runs. No round ever ends. */
    readonly sandbox = false,
  ) {
    // Damage belongs to this match, so never share the list of solids.
    this.map = { ...map };
    this.scenery = new Scenery(this.map);
    this.props = new Props(this.map, this.scenery);
    this.sightings = new Sightings(this.map, (id) => this.isHiding(this.soldiers[id]));
    this.entries = mode === "waves" ? findEntries(this.map) : null;
    this.startRound();
  }

  // -- Players ---------------------------------------------------------------

  /** Places on each side that players can take. */
  private get teamSize(): number {
    return this.mode === "versus" ? this.size / 2 : this.size;
  }

  /** People on a side once pending moves are done. */
  private headcount(team: Team, except = NOBODY): number {
    return [...this.players.values()].filter((p) => p.id !== except && (p.next ?? p.team) === team).length;
  }

  private canTake(team: Team, except = NOBODY): boolean {
    const [here, there] = [this.headcount(team, except), this.headcount(other(team), except)];
    return here < this.teamSize && (!this.balanced || here <= there);
  }

  /** `wanted` is a preference. The other side is used when there is no room. With `leads`, they get their own squad. */
  addPlayer(id: number, name: string, wanted: Team | null = null, leads = false, outfits: Outfits = STANDARD): boolean {
    if (this.players.size >= this.size) return false;
    let team: Team = 0;
    if (this.mode === "versus") {
      team = wanted !== null && this.canTake(wanted) ? wanted : this.headcount(1) < this.headcount(0) ? 1 : 0;
    }
    const tally: Tally = { name, team, kills: 0, downs: 0, revives: 0 };
    this.tallies.set(id, tally);
    this.players.set(id, {
      id,
      name,
      team,
      next: null,
      tally,
      soldier: null,
      commands: this.sandbox,
      look: null,
      outfits,
      home: this.roomySquad(team),
      squad: 0,
      queue: [],
      batch: 1,
      feeds: { soldiers: new Feed(), vehicles: new Feed() },
      credit: 0,
      ack: 0,
      joined: this.tick,
      heardAt: this.tick,
    });
    if (leads) this.chooseSquad(id, null);
    const p = this.players.get(id)!;
    if (p.soldier === null && !p.commands) this.assignFreeSoldier(p);
    this.dress(p);
    this.assignHosts();
    this.playersChanged = true;
    return true;
  }

  removePlayer(id: number): void {
    const p = this.players.get(id);
    if (!p) return;
    this.release(p);
    this.players.delete(id);
    this.votes.delete(id);
    for (const by of this.votes.values()) by.delete(id);
    this.assignHosts();
    this.playersChanged = true;
  }

  /**
   * Change sides. Waits for the next round while there are opponents over there to spy on.
   * Returns false when that side has no room.
   */
  chooseTeam(id: number, team: Team): boolean {
    const p = this.players.get(id);
    if (!p || this.mode !== "versus") return false;
    if (team === p.team) p.next = null;
    else if (!this.canTake(team, id)) return false;
    else p.next = team;
    this.playersChanged = true;
    if (p.next !== null && ![...this.players.values()].some((o) => o.team === team)) {
      this.changeSide(p);
      this.assignFreeSoldier(p);
      this.dress(p);
      this.assignHosts();
    }
    return true;
  }

  private changeSide(p: Player): void {
    if (p.next === null) return;
    this.release(p);
    p.commands = false;
    p.team = p.tally.team = p.next;
    p.next = null;
    p.home = this.roomySquad(p.team, p.id);
    this.playersChanged = true;
  }

  // -- Outfits ---------------------------------------------------------------

  /** Take over what a player picked. Returns false when some of their soldiers can only change later. */
  chooseOutfits(id: number, outfits: Outfits): boolean {
    const p = this.players.get(id);
    if (!p) return true;
    p.outfits = outfits;
    return this.dress(p);
  }

  /**
   * Give a player's soldier what they picked, and the AI around them too if they lead the squad. Whoever is already
   * fighting keeps what they have until the next round, or until the wave is over, so changing never refills a gun.
   * Returns false when that held someone back.
   */
  private dress(p: Player, resting = false): boolean {
    const squads = this.squadsOf(p);
    if (squads.length === 0) return false;
    const led = squads.filter((squad) => this.leaderOf(p.team, squad) === p);
    let done = true;
    for (const s of this.soldiers) {
      if (s.team !== p.team || (s.controller !== p.id && !(s.controller === NOBODY && s.squad !== undefined && led.includes(s.squad)))) continue;
      const outfit = p.outfits[s.role];
      if (sameOutfit(s.outfit, outfit)) continue;
      if (!resting && (s.life !== Life.Active || s.hp < MAX_HP || s.firedAt > -Infinity)) {
        // Silencers go on and off at any time, which takes a moment.
        const { silencer } = outfit;
        if (s.outfit.silencer !== silencer) {
          s.outfit = { ...s.outfit, silencer };
          s.body.swap = Math.max(s.body.swap, SILENCER.fit);
          this.recruits.add(s.id);
        }
        if (!sameOutfit(s.outfit, outfit)) done = false;
        continue;
      }
      s.outfit = outfit;
      Object.assign(s.body, fullLoad(outfit, s.body.slot), { reloading: 0, swap: 0, cooldown: 0 });
      this.recruits.add(s.id);
    }
    return done;
  }

  private dressEveryone(): void {
    for (const p of this.players.values()) this.dress(p, true);
  }

  /** Whoever has been here longest of the people fighting in a squad or commanding it. */
  private leaderOf(team: Team, squad: number): Player | undefined {
    return [...this.players.values()].find((p) => p.team === team && this.squadsOf(p).includes(squad));
  }

  /** The squads a player has a soldier in or leads from above. */
  private squadsOf(p: Player): number[] {
    return p.soldier === null ? this.ledBy(p) : [this.soldiers[p.soldier].squad ?? 0, ...this.ledBy(p)];
  }

  /**
   * Squads whose AI carries out a player's orders without them on the ground. In single player every squad is theirs, so
   * the others go on with what they were told while the player fights in one.
   */
  private ledBy(p: Player, commands = p.commands): number[] {
    if (this.size !== ALONE) return commands ? [p.squad] : [];
    return Array.from({ length: this.squads }, (_, i) => i).filter((i) => commands || i !== p.squad);
  }

  // -- Squads ----------------------------------------------------------------

  /** Squads a side has even with nobody asking for more. */
  private get usualSquads(): number {
    return this.size === ALONE ? this.fielded : Math.ceil(this.teamSize / SQUAD_SIZE);
  }

  /** People who chose each squad of a side. */
  private members(team: Team, except = NOBODY): Map<number, number> {
    const out = new Map<number, number>();
    for (const p of this.players.values()) {
      if (p.team === team && p.id !== except) out.set(p.home, (out.get(p.home) ?? 0) + 1);
    }
    return out;
  }

  private freeIn(team: Team, squad: number): Soldier[] {
    return this.soldiers.filter((s) => s.team === team && s.squad === squad && s.life === Life.Active && s.controller === NOBODY);
  }

  /** The first squad with a place for one more, and with someone up to take over if there is one. */
  private roomySquad(team: Team, except = NOBODY): number {
    const members = this.members(team, except);
    const roomy = Array.from({ length: this.squads }, (_, i) => i).filter((i) => (members.get(i) ?? 0) < SQUAD_SIZE);
    return roomy.find((i) => this.freeIn(team, i).length > 0) ?? roomy[0] ?? 0;
  }

  /** A squad nobody leads: one that is already there, or else the next new one. */
  private leaderless(team: Team, except: number): number | null {
    const members = this.members(team, except);
    const open = Array.from({ length: mostSquads(this.teamSize) }, (_, i) => i).filter((i) => !members.has(i));
    return open.find((i) => i < this.squads && this.freeIn(team, i).length > 0) ?? open.find((i) => i >= this.squads) ?? open[0] ?? null;
  }

  /**
   * Join a squad, or lead one of your own with null. New squads arrive at once, except in versus with opponents
   * around, where both sides get them next round. Returns false when that isn't possible.
   */
  chooseSquad(id: number, squad: number | null): boolean {
    const p = this.players.get(id);
    if (!p) return false;
    const members = this.members(p.team, id);
    if (squad !== null && ((squad >= this.squads && !members.has(squad)) || (members.get(squad) ?? 0) >= SQUAD_SIZE)) return false;
    // Whoever is alone in a squad leads it already. Another would only leave AI behind.
    const home = squad ?? (members.has(p.home) ? this.leaderless(p.team, id) : p.home);
    if (home === null) return false;
    p.home = home;
    if (home !== p.squad) p.commands = false;
    this.playersChanged = true;
    const opposed = this.mode === "versus" && [...this.players.values()].some((o) => o.team !== p.team);
    if (this.phase === "playing" && !opposed) while (this.squads <= home) this.fieldSquad();
    this.goHome(p);
    this.dress(p);
    return true;
  }

  /** Move a player to the squad they chose, if someone there is free. */
  private goHome(p: Player): void {
    if (p.commands) return;
    if (p.soldier !== null && this.soldiers[p.soldier].squad === p.home) return;
    if (this.freeIn(p.team, p.home).length === 0) return;
    this.release(p);
    this.assignFreeSoldier(p);
  }

  // -- Commanders ------------------------------------------------------------

  /**
   * Command the squad from above, with AI in all of its soldiers, or go back to being one of them. In single player that
   * goes for every squad. A squad has one commander at most. Other people in it keep their soldiers. Returns false when that isn't possible.
   */
  command(id: number, on: boolean): boolean {
    const p = this.players.get(id);
    if (!p) return false;
    if (p.commands === on) return true;
    if (this.sandbox) return false;
    if (on) {
      const squads = this.ledBy(p, true);
      const standing = this.soldiers.some((s) => s.team === p.team && s.squad !== undefined && squads.includes(s.squad) && s.life !== Life.Dead);
      if (!this.commanders || !standing || this.commanderOf(p.team, p.squad)) return false;
      if (p.soldier !== null) this.leaveBehind(this.soldiers[p.soldier], p, null);
      this.release(p);
      p.look = null;
    }
    p.commands = on;
    p.queue = [];
    if (!on) this.assignFreeSoldier(p, p.squad);
    this.playersChanged = true;
    return true;
  }

  /** What a commander looks at. It only decides how often they hear about what is there. */
  setLook(id: number, { x, z }: { x: number; z: number }): void {
    const p = this.players.get(id);
    if (!p) return;
    p.heardAt = this.tick;
    p.look = { x, z };
  }

  private commanderOf(team: Team, squad: number | undefined, except?: Player): Player | undefined {
    return [...this.players.values()].find((p) => p !== except && p.team === team && squad !== undefined && this.ledBy(p).includes(squad));
  }

  /** With nobody on the ground to follow, a commander's soldiers stay where they are. */
  private stepCommanders(): void {
    for (const p of this.players.values()) {
      for (const squad of this.ledBy(p)) {
        const members = this.soldiers.filter((s) => s.team === p.team && s.squad === squad);
        if (members.some((s) => s.controller !== NOBODY)) continue;
        for (const s of members) {
          if (s.order.kind !== "follow") continue;
          if (this.fleet.rideOf(s.id)) this.fleet.keepAboard(s, p.id);
          else s.order = { ...followOrder(p.id), kind: "hold" };
        }
      }
    }
  }

  /** One more squad for each side during a round, with the enemies that come with it. */
  private fieldSquad(): void {
    const before = this.soldiers.length;
    const squad = this.squads++;
    this.addSquad(0, squad);
    if (this.mode === "versus") this.addSquad(1, squad);
    if (this.mode === "coop") this.reinforce(this.soldiers.filter((s) => s.team === 1 && s.life === Life.Active), (at) => this.isRemote(at));
    for (const s of this.soldiers.slice(before)) this.recruits.add(s.id);
  }

  /** Out of sight and well away from the players' side, so that nobody sees someone appear. */
  private isRemote(at: Point): boolean {
    const eye = { x: at.x, y: terrainHeight(this.map, at.x, at.z, at.y) + 1.6, z: at.z };
    return this.soldiers.every(
      (s) => s.team !== 0 || s.life !== Life.Active || (distance2d(s.body, at) > REINFORCE_RANGE && !hasLineOfSight(this.map, eyePosition(s.body), eye)),
    );
  }

  /** As many squads as the people on the larger side ask for, numbered without gaps. */
  private settleSquads(): void {
    const chosen = ([0, 1] as const).map((team) => [...this.members(team).keys()].sort((a, b) => a - b));
    this.squads = Math.max(this.usualSquads, ...chosen.map((c) => c.length));
    for (const p of this.players.values()) {
      if (chosen[p.team].at(-1)! >= this.squads) p.home = chosen[p.team].indexOf(p.home);
    }
    this.playersChanged = true;
  }

  /** Returns true once more than half of the others, and at least two, want this player gone. */
  voteRemove(by: number, target: number): boolean {
    if (by === target || !this.players.has(by) || !this.players.has(target)) return false;
    const votes = this.votes.get(target) ?? new Set();
    votes.add(by);
    this.votes.set(target, votes);
    this.playersChanged = true;
    return votes.size >= 2 && votes.size > (this.players.size - 1) / 2;
  }

  playerList(): PlayerInfo[] {
    return [...this.players.values()].map((p) => ({
      ...p.tally,
      id: p.id,
      next: p.next,
      squad: p.home,
      commands: p.commands,
      leads: this.ledBy(p),
      votes: this.votes.get(p.id)?.size ?? 0,
    }));
  }

  /** Inputs that arrived together, oldest first. `view` is the tick on screen during the last one. */
  queueInputs(playerId: number, inputs: readonly Input[], view: number): void {
    const p = this.players.get(playerId);
    if (!p) return;
    p.batch = inputs.length;
    inputs.forEach((input, i) => this.queueInput(playerId, input, view - (inputs.length - 1 - i)));
  }

  queueInput(playerId: number, input: Input, view: number): void {
    const p = this.players.get(playerId);
    if (!p) return;
    p.heardAt = this.tick;
    const last = p.queue.at(-1)?.input.seq ?? p.ack;
    if (input.seq <= last) return;
    p.queue.push({ input, view });
    if (p.queue.length > 12) p.queue.shift();
  }

  setAiInputs(playerId: number, inputs: AiInput[]): void {
    this.hosts.forEach((host, team) => {
      if (host === playerId) this.hostHeardAt[team] = this.tick;
    });
    for (const { id, input, sees, unsure } of inputs) {
      const s = this.soldiers[id];
      if (!s || s.controller !== NOBODY || this.hosts[s.team] !== playerId) continue;
      s.aiInput = input;
      s.aiInputTick = this.tick;
      if (sees === null) continue;
      if (unsure) this.awareness.glimpsed(s, this.soldiers[sees]);
      else this.awareness.saw(s, this.soldiers[sees]);
      if (s.squad !== undefined && this.isKnown(s.team, sees)) this.targets.called(s, this.partyOf(s.team, s.squad), this.soldiers[sees]);
    }
  }

  switchSoldier(playerId: number, soldierId: number): boolean {
    const p = this.players.get(playerId);
    const s = this.soldiers[soldierId];
    if (!p || !s || this.sandbox || s.team !== p.team || s.controller !== NOBODY || s.life !== Life.Active) return false;
    if (p.soldier !== null) this.leaveBehind(this.soldiers[p.soldier], p, s);
    this.release(p);
    s.controller = p.id;
    s.aiInput = null;
    s.paused = s.order;
    s.underway = this.isUnderway(s);
    s.steered = 0;
    s.order = followOrder(p.id);
    p.soldier = s.id;
    if (p.commands || p.squad !== s.squad) this.playersChanged = true;
    p.squad = s.squad ?? 0;
    p.commands = false;
    return true;
  }

  /** Whether this soldier has yet to get where their order sends them. */
  private isUnderway({ id, body, order }: Soldier): boolean {
    const ride = this.fleet.rideOf(id);
    if (order.kind === "go") return order.later.length > 0 || distance2d(ride?.vehicle.state ?? body, order) > (ride ? PARKED : THERE);
    if (order.kind === "grab") return true;
    if (order.kind === "man") return this.arsenal.gunOf(id)?.id !== order.on;
    return order.kind === "ride" && ride?.vehicle.id !== order.on;
  }

  /** The soldier a player switches away from carries on with the order they had, or else stays put. */
  private leaveBehind(s: Soldier, p: Player, next: Soldier | null): void {
    // Whoever goes down catches up with the squad once revived.
    if (s.life !== Life.Active) return;
    const ride = this.fleet.rideOf(s.id);
    const gun = this.arsenal.gunOf(s.id);
    if (s.paused) return;
    if (gun) s.order = { ...followOrder(p.id), kind: "man", on: gun.id };
    else if (ride) this.fleet.keepAboard(s, p.id);
    else s.order = { ...followOrder(p.id), kind: "hold" };
    if (!ride || (next && ride.vehicle.seats.includes(next.id))) return;
    // Those who got in with the player wait in the vehicle too.
    for (const id of ride.vehicle.seats) {
      const mate = id === null || id === s.id ? null : this.soldiers[id];
      if (mate?.controller === NOBODY && mate.order.kind === "follow") this.fleet.keepAboard(mate, p.id);
    }
  }

  /** Whether this soldier is in the squad a player fights in, or in one they command. */
  private inSquad(p: Player, s: Soldier | undefined): boolean {
    if (s?.team !== p.team || s.squad === undefined) return false;
    return p.commands ? this.ledBy(p).includes(s.squad) : s.squad === p.squad;
  }

  /** AI squad mates an order from this player reaches. */
  private recipients(p: Player, to: number | null): Soldier[] {
    return this.soldiers.filter((s) => this.inSquad(p, s) && s.controller === NOBODY && (to === null || s.id === to));
  }

  setOrder(playerId: number, kind: "follow" | "hold", to: number | null): void {
    const p = this.players.get(playerId);
    if (!p) return;
    for (const s of this.recipients(p, to)) {
      s.order = { ...followOrder(p.id), kind };
      if (kind === "follow") this.arsenal.leave(s);
    }
    if (to === null) {
      this.marks = this.marks.filter((m) => m.by !== p.id);
      if (p.soldier !== null) this.soldiers[p.soldier].paused = null;
    }
    this.dropFinishedMarks();
  }

  /** Send AI teammates to a spot, a gun, a vehicle or an enemy to grab. People only see the marker. */
  placeMark(playerId: number, at: Vec3, to: number | null, yaw: number | null = null, station: Station | null = null, fast = false): void {
    const p = this.players.get(playerId);
    if (!p || (to !== null && !this.inSquad(p, this.soldiers[to]))) return;
    if (station) {
      const first = this.nextMark;
      if (station.kind === "man") this.sendToGuns(p, to, yaw, station.on);
      else if (station.kind === "grab") this.sendToGrab(p, to, station.on);
      else if (station.kind === "hide") this.sendToHide(p, to, station.on);
      else if (station.kind === "ride") this.sendToVehicle(p, to, station.on, station.seat);
      for (const m of this.marks) if (m.id >= first) m.order.fast = fast;
      this.dropFinishedMarks();
      return;
    }
    const { x, y, z } = this.placeFor(at);
    const order: Command = { ...followOrder(p.id), kind: "go", x, y, z, yaw, fast };
    let sent = this.recipients(p, to);
    const person = to !== null && sent.length === 0 ? to : null;
    if (to === null) {
      if (p.soldier !== null) this.soldiers[p.soldier].paused = null;
      // Whoever sits behind an AI driver stays aboard and is driven there.
      const driven = sent.filter((s) => {
        const ride = this.fleet.rideOf(s.id);
        return ride && ride.seat > 0 && sent.some((d) => d.id === ride.vehicle.seats[0]);
      });
      for (const s of driven) this.fleet.keepAboard(s, p.id);
      sent = sent.filter((s) => !driven.includes(s));
    }
    for (const s of sent) s.order = order;
    // A person sees one marker at a time from each teammate. AI markers go when their soldier's order changes.
    this.marks = this.marks.filter((m) => m.by !== p.id || (to !== null && (person === null || m.person !== person)));
    this.addMark(p, { to: sent.map((s) => s.id), x, y, z, yaw, station: null, order, person, all: to === null });
    this.dropFinishedMarks();
  }

  /** Send one AI teammate to several places in a row. The marker goes on the last one. */
  setPath(playerId: number, to: number, places: readonly Vec3[], fast = false): void {
    const p = this.players.get(playerId);
    const [s] = p ? this.recipients(p, to) : [];
    if (!p || !s || places.length === 0) return;
    const [first, ...later] = places.map((at) => this.placeFor(at));
    const end = later.at(-1) ?? first;
    // Changing the way there doesn't change what to watch once there.
    const yaw = s.order.kind === "go" && distance2d(endOf(s.order), end) < 0.05 ? s.order.yaw : null;
    s.order = { ...followOrder(p.id), kind: "go", ...first, yaw, later, fast };
    s.held = { x: s.body.x, z: s.body.z, tick: this.tick };
    this.addMark(p, { to: [s.id], ...end, yaw, station: null, order: s.order, person: null, all: false });
    this.dropFinishedMarks();
  }

  /** Where on the map a marker can stand. */
  private placeFor(at: Vec3): Vec3 {
    const edge = this.map.size / 2 - MARK_MARGIN;
    const x = round(clamp(at.x, -edge, edge), 2);
    const z = round(clamp(at.z, -edge, edge), 2);
    return { x, y: round(standingHeight(this.map, x, z, at.y), 2), z };
  }

  /** Turn soldiers with several places to go toward the next one. A player who took one over passes them too. */
  private stepPaths(): void {
    for (const s of this.soldiers) {
      const { held } = s;
      const isAi = s.controller === NOBODY;
      const order = isAi ? s.order : s.paused;
      if (!order || order.later.length === 0 || s.life !== Life.Active) continue;
      const ride = this.fleet.rideOf(s.id);
      // Passengers get out first.
      if (ride && ride.seat > 0) continue;
      const at = ride ? ride.vehicle.state : s.body;
      if (!isAi || distance2d(held, at) > 1 || s.useProgress > 0) Object.assign(held, { x: at.x, z: at.z, tick: this.tick });
      const there = distance2d(at, order) < (ride ? PASS.drive : PASS.walk) && Math.abs(at.y - (order.y ?? at.y)) < 2;
      if (!there && this.tick - held.tick < STUCK_TICKS) continue;
      Object.assign(order, order.later.shift());
      held.tick = this.tick;
    }
  }

  /** Have soldiers who were sent to a spot or a gun watch toward a point from there. */
  setFacing(playerId: number, at: { x: number; z: number }, to: number | null): void {
    const p = this.players.get(playerId);
    if (!p) return;
    for (const s of this.recipients(p, to)) {
      const { order } = s;
      if ((order.kind !== "go" && order.kind !== "man") || distance2d(endOf(order), at) < MIN_FACING || this.fleet.rideOf(s.id)) continue;
      order.yaw = round(headingTo(endOf(order), at), 2);
      for (const m of this.marks) if (m.order === order) m.yaw = order.yaw;
    }
  }

  private addMark(p: Player, mark: Omit<PlacedMark, "id" | "by" | "team" | "squad" | "until">): void {
    this.marks.push({ ...mark, id: this.nextMark++, by: p.id, team: p.team, squad: p.squad, until: this.tick + MARK_TICKS });
  }

  /** Give one soldier a station, and mark it. A person only sees the marker. */
  private station(p: Player, s: Soldier, at: Vec3, yaw: number | null, station: Station): void {
    const [x, y, z] = [round(at.x, 2), round(at.y, 2), round(at.z, 2)];
    const seat = station.kind === "ride" ? station.seat : null;
    const order: Command = { kind: station.kind, by: p.id, x, z, yaw, on: station.on, seat, later: [] };
    const human = s.controller !== NOBODY;
    if (human) this.marks = this.marks.filter((m) => m.by !== p.id || m.person !== s.id);
    else s.order = order;
    this.addMark(p, { to: human ? [] : [s.id], x, y, z, yaw, station, order, person: human ? s.id : null, all: false });
  }

  /** The one soldier who was picked, or every AI teammate fit to go, nearest first. Nobody goes with their hands full. */
  private crewFor(p: Player, to: number | null, at: { x: number; z: number }): Soldier[] {
    if (to !== null) return this.soldiers[to].life === Life.Dead || this.holds.involves(to) ? [] : [this.soldiers[to]];
    return this.recipients(p, null)
      .filter((s) => s.life === Life.Active && !this.holds.involves(s.id))
      .sort((a, b) => distance2d(a.body, at) - distance2d(b.body, at));
  }

  /** One soldier mans the gun. The whole team also takes any free guns close by. */
  private sendToGuns(p: Player, to: number | null, yaw: number | null, id: number): void {
    const open = (g: Placed) => g.rounds > 0 && (g.gunner === null || this.isTeammateAi(g.gunner, p.team));
    const first = this.arsenal.guns.find((g) => g.id === id && open(g));
    if (!first) return;
    const near = (g: Placed) => distance2d(g, first);
    const others = this.arsenal.guns.filter((g) => g !== first && g.gunner === null && open(g) && near(g) < GUN_GROUP);
    const guns = to === null ? [first, ...others.sort((a, b) => near(a) - near(b))] : [first];
    const crew = this.crewFor(p, to, first);
    for (const gun of guns) {
      // Whoever is on it already stays, unless somebody else was picked by name.
      const s = crew.find((c) => c.id === gun.gunner) ?? crew.sort((a, b) => distance2d(a.body, gun) - distance2d(b.body, gun))[0];
      if (!s) return;
      crew.splice(crew.indexOf(s), 1);
      if (s.controller === NOBODY) {
        for (const o of this.soldiers) {
          if (o === s || o.team !== p.team || o.controller !== NOBODY) continue;
          if (gun.gunner !== o.id && !(o.order.kind === "man" && o.order.on === gun.id)) continue;
          this.arsenal.leave(o);
          o.order = followOrder(p.id);
        }
      }
      this.station(p, s, gun, yaw, { kind: "man", on: gun.id });
    }
  }

  /** One soldier takes a seat, or the team fills the free ones. */
  private sendToVehicle(p: Player, to: number | null, id: number, seat: number | null): void {
    const v = this.fleet.vehicles[id];
    if (!v || !this.fleet.isOpenTo(v, p.team)) return;
    const at = v.state;
    if (to !== null) {
      const [s] = this.crewFor(p, to, at);
      const holder = seat === null ? undefined : v.seats[seat];
      // The seat doesn't exist, or a person has it.
      if (!s || (seat !== null && (holder === undefined || (holder !== null && holder !== s.id && !this.isTeammateAi(holder, p.team))))) return;
      this.station(p, s, at, null, { kind: "ride", on: id, seat });
      if (s.controller !== NOBODY || seat === null) return;
      for (const { order } of this.soldiers) if (order !== s.order && order.on === id && order.seat === seat) order.seat = null;
      this.fleet.changeSeat(s, v, seat);
      return;
    }
    const crew = this.crewFor(p, null, at);
    const aboard = crew.filter((s) => v.seats.includes(s.id));
    for (const s of aboard) if (s.order.kind !== "ride") this.fleet.keepAboard(s, p.id);
    const free = v.seats.filter((held) => held === null).length;
    for (const s of crew.filter((c) => !aboard.includes(c)).slice(0, free)) {
      this.station(p, s, at, null, { kind: "ride", on: id, seat: null });
    }
  }

  /** Marks are for one squad, or in single player for all of them. */
  private partyOf(team: Team, squad: number): Party {
    return { team, squad: this.size === ALONE ? -1 : squad };
  }

  /** Whether a side may know where this enemy is. Only versus keeps that from anyone. */
  private isKnown(team: Team, id: number): boolean {
    return this.mode !== "versus" || this.sightings.sees(team, id, this.tick);
  }

  /**
   * Mark an enemy for the squad, or unmark them with null. To have them killed, whoever has the fewest targets so far gets
   * them, and of those the nearest. With everyone busy that means one after another. Without anyone they are the player's own.
   */
  markTarget(playerId: number, on: number, kind: TargetKind | null, among: readonly number[] | null = null): void {
    const p = this.players.get(playerId);
    const enemy = this.soldiers[on];
    if (!p || !enemy || this.phase !== "playing") return;
    const party = this.partyOf(p.team, p.squad);
    if (kind === null) return this.targets.clear(party, on);
    if (enemy.team === p.team || enemy.life !== Life.Active || !this.isKnown(p.team, on)) return;
    const { targets } = this;
    const crew = kind !== "kill" ? [] : this.crewFor(p, null, enemy.body)
      .filter((s) => (among === null || among.includes(s.id)) && this.isWithinReach(s))
      .sort((a, b) => targets.load(a.id) - targets.load(b.id));
    targets.mark(party, enemy, kind, p.id, p.soldier, crew.slice(0, 1).map((s) => s.id));
  }

  giveGoCode(playerId: number): void {
    this.targets.go(playerId);
  }

  /** One soldier sneaks up on an enemy. Said again once they have them, it means kill them. */
  private sendToGrab(p: Player, to: number | null, id: number): void {
    const prey = this.soldiers[id];
    if (!prey || prey.team === p.team || prey.life !== Life.Active) return;
    // Orders mustn't tell where someone out of sight is.
    if (this.viewOf(p.id) !== null && !this.sightings.sees(p.team, id, this.tick)) return;
    const pair = this.holds.byPrisoner(id);
    if (pair) {
      if (this.inSquad(p, pair.holder) && pair.holder.controller === NOBODY) pair.finish = true;
      return;
    }
    const [s] = this.crewFor(p, to, prey.body);
    if (!s || !this.isWithinReach(prey) || this.isOnto(prey)) return;
    if (s.controller === NOBODY) {
      for (const o of this.soldiers) if (o !== s && o.team === p.team && o.order.kind === "grab" && o.order.on === id) o.order = followOrder(p.id);
    }
    this.station(p, s, prey.body, null, { kind: "grab", on: id });
  }

  /** One soldier drags a dead enemy out of sight, and then goes back to what they were doing. */
  private sendToHide(p: Player, to: number | null, id: number): void {
    const dead = this.soldiers[id];
    if (!dead || dead.team === p.team || !this.canBeHidden(dead)) return;
    const holder = this.hauls.all.find(({ body }) => body === dead)?.by;
    if (holder && (holder.controller !== NOBODY || !this.inSquad(p, holder))) return;
    const crew = this.crewFor(p, to, dead.body);
    // Those already moving a body finish that first, if anyone else can go.
    const s = crew.find(({ order }) => order.kind !== "hide" || order.on === id) ?? crew[0];
    if (!s) return;
    if (s.controller !== NOBODY) return this.station(p, s, dead.body, null, { kind: "hide", on: id });
    const spot = hidingSpot(this.map, (x, z) => this.isOpen(x, z), dead.body);
    if (!spot) return;
    if (holder && holder !== s) this.hauls.drop(holder.id);
    for (const o of this.soldiers) if (o !== s && o.team === p.team && o.order.kind === "hide" && o.order.on === id) o.order = afterOrder(o.order);
    const before = s.order.kind === "hide" || s.order.kind === "grab" ? afterOrder(s.order) : s.order;
    const { x, y, z } = s.body;
    const stays = before.kind === "hold" || (before.kind === "follow" && p.commands);
    const then: Command = stays ? { ...followOrder(p.id), kind: "go", ...this.placeFor({ x, y, z }) } : before.by === NOBODY ? followOrder(p.id) : before;
    this.station(p, s, dead.body, null, { kind: "hide", on: id });
    Object.assign(s.order, this.placeFor(spot), { then });
  }

  /** A dead enemy who still lies in the open. */
  private canBeHidden({ life, gone, body }: Soldier): boolean {
    return life === Life.Dead && !gone && !isTuckedAway(this.map, body);
  }

  /** On foot, and not behind a mounted gun. */
  private isWithinReach(s: Soldier): boolean {
    return !this.fleet.rideOf(s.id) && !this.arsenal.gunOf(s.id);
  }

  /** Someone who has noticed the squad, or is shooting, can't be crept up on. */
  private isOnto(s: Soldier): boolean {
    return this.awareness.watching(s.id) || this.tick - s.firedAt < TICK_RATE;
  }

  private isTeammateAi(id: number, team: Team): boolean {
    return this.soldiers[id].team === team && this.soldiers[id].controller === NOBODY;
  }

  /**
   * Orders about a gun or vehicle that is gone, empty or taken by somebody else turn back into following. So do those
   * to grab an enemy who has noticed or got away. Whoever has hidden a body goes back to the order before that.
   */
  private dropDeadOrders(): void {
    for (const s of this.soldiers) {
      const { kind, on, by } = s.order;
      if (kind === "man") {
        const gun = this.arsenal.guns.find((g) => g.id === on);
        if (!gun || gun.rounds === 0 || (gun.gunner !== null && gun.gunner !== s.id)) s.order = followOrder(by);
      } else if (kind === "ride") {
        const v = this.fleet.vehicles[on!];
        const holder = s.order.seat === null ? null : v.seats[s.order.seat];
        const room = v.seats.some((held) => held === null || held === s.id) || (holder !== null && this.isTeammateAi(holder, s.team));
        if (!room || !this.fleet.isOpenTo(v, s.team)) s.order = followOrder(by);
      } else if (kind === "grab") {
        const prey = this.soldiers[on!];
        if (prey.life !== Life.Active || this.holds.involves(prey.id) || !this.isWithinReach(prey) || this.isOnto(prey)) s.order = followOrder(by);
      } else if (kind === "hide") {
        const load = this.hauls.of(s.id);
        if (load ? this.isDelivered(s, load.until) : !this.canBeHidden(this.soldiers[on!]) || this.hauls.isDragged(on!)) s.order = afterOrder(s.order);
      }
      // Whoever is told to do something else leaves the body where it is.
      if (s.controller === NOBODY && s.order.kind !== "hide") this.hauls.drop(s.id);
    }
  }

  /** Whether a teammate has dragged a body to where they were to take it, or has tried for long enough. */
  private isDelivered({ body, order }: Soldier, until: number): boolean {
    return distance2d(body, order) < 0.7 || this.tick > until;
  }

  /** AI soldiers keep their marker until their order changes. People see theirs for a while. */
  private dropFinishedMarks(): void {
    this.marks = this.marks.filter((m) => {
      if (!this.players.has(m.by)) return false;
      m.to = m.to.filter((id) => {
        const { order, paused, life } = this.soldiers[id];
        return (order === m.order || paused === m.order) && life !== Life.Dead;
      });
      return m.to.length > 0 || this.showsPeople(m);
    });
  }

  private showsPeople(m: PlacedMark): boolean {
    if (this.tick >= m.until) return false;
    if (m.person !== null) return this.soldiers[m.person].controller !== NOBODY;
    return m.all && [...this.players.values()].some((p) => p.id !== m.by && isFor(m, p));
  }

  private release(p: Player): void {
    if (p.soldier !== null) {
      const s = this.soldiers[p.soldier];
      s.controller = NOBODY;
      if (s.paused) s.order = s.paused;
      s.paused = null;
      s.useProgress = 0;
    }
    p.soldier = null;
  }

  private assignFreeSoldier(p: Player, squad = p.home): void {
    const own = this.freeIn(p.team, squad);
    const free = own.length > 0 ? own : this.soldiers.filter((s) => s.team === p.team && s.life === Life.Active && s.controller === NOBODY);
    // Leave those with something to do to it.
    const next = free.find((s) => s.order.kind === "follow") ?? free[0];
    if (!next) return;
    this.switchSoldier(p.id, next.id);
    // Nobody told this one to follow, so there is nothing to go back to.
    if (next.paused?.kind === "follow") next.paused = null;
  }

  // -- AI host ---------------------------------------------------------------

  private setHost(team: Team, id: number): void {
    this.hosts[team] = id;
    this.hostSince[team] = this.tick;
    this.hostHeardAt[team] = this.tick;
  }

  /** Who may run a side's AI: that side's own players, or anyone while it has none. */
  private candidates(team: Team): Player[] {
    const all = [...this.players.values()];
    const own = all.filter((p) => p.team === team);
    return this.mode === "versus" && own.length > 0 ? own : all;
  }

  private assignHosts(): void {
    for (const team of [0, 1] as const) {
      const pool = this.candidates(team);
      if (!pool.some((p) => p.id === this.hosts[team])) this.setHost(team, this.pickHost(pool));
    }
  }

  /** Longest-connected player who is still sending input, ignoring `except` when possible. */
  private pickHost(pool: Player[], except = NOBODY): number {
    const ranked = pool.sort((a, b) => {
      const quiet = (p: Player) =>
        (p.id === except ? 2 : 0) + (this.tick - p.heardAt > HOST_SILENCE_TICKS ? 1 : 0);
      return quiet(a) - quiet(b) || a.joined - b.joined || a.id - b.id;
    });
    return ranked[0]?.id ?? NOBODY;
  }

  private checkHost(): void {
    // A hidden browser tab stops sending AI, so hand the job to someone who is still active.
    for (const team of [0, 1] as const) {
      const pool = this.candidates(team);
      const silent = this.tick - this.hostHeardAt[team] > HOST_SILENCE_TICKS;
      if (!silent || pool.length < 2 || this.tick - this.hostSince[team] <= HOST_SILENCE_TICKS) continue;
      this.setHost(team, this.pickHost(pool, this.hosts[team]));
    }
  }

  // -- Rounds ----------------------------------------------------------------

  private startMatch(): void {
    this.score = [0, 0];
    this.over = false;
    this.matchRound = 0;
    this.matchStartTick = this.tick;
    this.tallies.clear();
    for (const p of this.players.values()) {
      p.tally = { name: p.name, team: p.team, kills: 0, downs: 0, revives: 0 };
      this.tallies.set(p.id, p.tally);
    }
    this.playersChanged = true;
  }

  private startRound(): void {
    if (this.over) this.startMatch();
    this.round++;
    this.matchRound++;
    this.roundStartTick = this.tick;
    for (const p of this.players.values()) this.changeSide(p);
    this.settleSquads();
    this.assignHosts();
    this.sightings.reset();
    this.phase = "playing";
    this.soldiers = [];
    this.history = [];
    this.written = null;
    for (const p of this.players.values()) this.forget(p);
    // Leftover breaks belong to the scenery of the old round.
    this.events = [];
    this.fuses = [];
    this.grenades = [];
    this.scenery.reset();
    // Vehicles with an enemy crew belong to the co-op mission.
    const parked = this.entries ? this.map.vehicles.filter((v) => !v.crew) : this.map.vehicles;
    this.fleet = new Fleet(this.map, this.soldiers, {
      hurt: (s, amount, by, push) => this.damage(s, amount, "body", by, push),
      ram: (box, at, velocity, mass, by) => this.ram(box, at, velocity, mass, by),
      explode: (at, by) => this.explode(at, by, VEHICLE_BLAST),
    }, parked, this.entries ? WAVE_VEHICLES : 0);
    this.arsenal = new Arsenal(this.map, this.soldiers, this.fleet, {
      emit: (e) => this.events.push(e),
      shoot: (s, view, gun, muzzle) => this.shoot(s, view, { gun, muzzle }),
      explode: (at, by, blast) => this.explode(at, by, blast),
      launched: (s, from) => {
        s.firedAt = s.flashedAt = this.tick;
        this.awareness.heard(s.team, from, ALERT.hearing, undefined, "shot");
      },
      random: this.random,
    });
    this.awareness = new Awareness(this.soldiers, this.map, this.random, (e) => this.events.push(e), 1 / HARDNESS[this.difficulty].reaction);
    this.holds = new Holds(this.map, {
      killed: (prisoner, by) => this.fall(prisoner, by, "body"),
      freed: (prisoner, from) => this.awareness.saw(prisoner, from),
    });
    this.hauls = new Hauls(this.map);
    this.targets = new Targets(this.soldiers, {
      sees: ({ team, squad }, enemy) => {
        const near = this.soldiers.filter((s) => s.team === team && s.squad !== undefined && (squad < 0 || s.squad === squad) && distance2d(s.body, enemy.body) < TARGET.range * this.map.sight);
        return this.sightings.inView(near, enemy);
      },
      isHeld: (id) => this.holds.byPrisoner(id) !== undefined,
    });
    this.marks = [];
    this.waves = null;
    this.chain = this.chores = this.vigil = this.alarm = null;
    // Sides swap ends every round, because maps aren't symmetrical.
    const end = (team: Team) => this.map.spawns[(team + this.matchRound - 1) % 2];
    this.starts = [this.entries ? waveStart(this.map) : end(0), end(1)];
    if (!this.sandbox) for (let i = 0; i < this.squads; i++) this.addSquad(0, i);
    if (this.mode === "versus") for (let i = 0; i < this.squads; i++) this.addSquad(1, i);
    else {
      this.issue = new GrenadeIssue(HARDNESS[this.difficulty], this.random);
      if (this.entries) this.waves = this.prepareWaves(this.entries);
      else this.addEnemies();
      const isOpen = (x: number, z: number) => this.isOpen(x, z);
      const isBusy = (id: number) => this.fleet.rideOf(id) !== null || this.arsenal.gunOf(id) !== null || this.holds.involves(id);
      if (!this.entries) {
        const alarm = new Alarm(this.soldiers, this.fleet, this.awareness, this.map, isOpen, (id) => this.arsenal.gunOf(id) !== null || this.holds.involves(id));
        this.alarm = alarm;
        this.vigil = new Vigil(this.soldiers, this.awareness, alarm, this.map, {
          isBusy: (id) => isBusy(id) || alarm.jobs.has(id) || isKnockedDown(this.soldiers[id].body),
          isAsleep: (id) => this.chores?.jobs.get(id)?.kind === "doze",
        }, this.tick);
        this.chores = new Chores(this.soldiers, this.fleet, this.awareness, this.map, isOpen, {
          isWary: (id) => alarm.posture(id) > 0,
          hasJob: (id) => alarm.jobs.has(id) || (this.vigil?.jobs.has(id) ?? false),
        }, this.tick);
      }
      this.chain = new Chain(this.soldiers, this.awareness, this.map, isOpen, {
        emit: (e) => this.events.push(e),
        isBusy: (id) => isBusy(id) || (this.alarm?.jobs.has(id) ?? false),
        keepsSearching: (id) => this.alarm?.keepsSearching(id) ?? false,
        cleared: (by) => {
          this.vigil?.cleared(by);
          this.chores?.cleared(by);
        },
      });
    }
    for (const p of this.players.values()) {
      p.soldier = null;
      p.squad = p.home;
      if (p.commands && this.commanderOf(p.team, p.squad, p)) p.commands = false;
      if (!p.commands) this.assignFreeSoldier(p);
    }
    this.dressEveryone();
    // The roster of the new round has everyone.
    this.recruits.clear();
  }

  private addSoldier(team: Team, role: Role, name: string, spawn: Spawn): Soldier {
    const s = this.createSoldier(this.soldiers.length, team, role, name, spawn);
    this.soldiers.push(s);
    return s;
  }

  private createSoldier(id: number, team: Team, role: Role, name: string, { x, y, z, yaw }: Spawn): Soldier {
    const outfit = STANDARD[role];
    return {
      id,
      team,
      role,
      outfit,
      name,
      body: createBody(outfit, x, terrainHeight(this.map, x, z, y), z, yaw),
      hp: MAX_HP,
      life: Life.Active,
      bleedOut: 0,
      controller: NOBODY,
      useProgress: 0,
      order: followOrder(NOBODY),
      paused: null,
      underway: false,
      steered: 0,
      held: { x: 0, z: 0, tick: 0 },
      aiInput: null,
      aiInputTick: 0,
      firedAt: -Infinity,
      flashedAt: -Infinity,
      trod: { x: 0, z: 0 },
    };
  }

  /** The first squad stands right at the start of its side, the others beside and behind it in rows of three. */
  private addSquad(team: Team, squad: number): void {
    const spawn = this.starts[team];
    const back = Math.cos(spawn.yaw) < 0 ? -1 : 1;
    const column = [0, -1, 1][squad % 3] * SQUAD_AREA.x;
    const row = Math.floor(squad / 3) * SQUAD_AREA.z * back;
    this.roles.forEach((role, i) => {
      const place = { x: spawn.x + column + (i - (this.roles.length - 1) / 2) * SQUAD_SPACING, z: spawn.z + row };
      // Every playable map has room for the first squad.
      const at = squad === 0 && !this.map.level ? place : this.startNear(place, spawn, 3 + squad);
      const name = SQUAD_NAMES[team][SQUAD_ROLES.indexOf(role)] + (squad === 0 ? "" : ` ${squad + 1}`);
      this.addSoldier(team, role, name, { ...at, yaw: spawn.yaw }).squad = squad;
    });
  }

  /** The closest free spot that isn't walled off from the start. Levels have floors, so there it is any within `radius`. */
  private startNear(place: Point, start: Spawn, radius: number): Point {
    if (this.map.level) {
      let at = this.openSpot(start, radius);
      for (let i = 0; i < 20 && this.soldiers.some((s) => distance2d(s.body, at) < 0.8); i++) at = this.openSpot(start, radius);
      return at;
    }
    const above = (p: Point) => ({ x: p.x, y: terrainHeight(this.map, p.x, p.z) + 1.6, z: p.z });
    for (let r = 0; r <= START_SEARCH; r++) {
      const turns = Math.max(1, Math.ceil(r * 5));
      for (let i = 0; i < turns; i++) {
        const a = (i / turns) * Math.PI * 2;
        const at = { x: place.x + Math.cos(a) * r, z: place.z + Math.sin(a) * r };
        const taken = this.soldiers.some((s) => distance2d(s.body, at) < 1.2);
        const parked = this.fleet.vehicles.some((v) => distance2d(v.state, at) < 4.5);
        if (!taken && !parked && this.isOpen(at.x, at.z) && hasLineOfSight(this.map, above(start), above(at))) return at;
      }
    }
    return this.openSpot(start, START_SEARCH);
  }

  private addEnemies(): void {
    for (const { x, z, radius, count, route } of this.map.zones) {
      for (let i = 0; i < count; i++) {
        const at = this.openSpot({ x, z }, radius);
        const s = this.addEnemy({ ...at, yaw: this.random() * Math.PI * 2 });
        s.zone = { x, z, radius };
        s.radio = i === 0 && count > 1;
        s.route = route;
      }
    }
    this.map.guards.forEach(({ x, y, z, yaw, route }, i) => {
      const s = this.addEnemy({ x, y, z, yaw });
      s.zone = { x, y, z, radius: GUARD_RADIUS };
      s.radio = i % GUARDS_PER_RADIO === 0;
      s.route = route;
    });
    this.map.vehicles.forEach(({ x, y, z, yaw, route, crew = 0 }, id) => {
      for (let i = 0; i < crew; i++) {
        const s = this.addEnemy({ x, y, z, yaw });
        s.zone = { x, y, z, radius: GUARD_RADIUS };
        s.radio = i === 0 && crew > 1;
        s.route = route;
        s.crew = id;
        this.fleet.man(s);
      }
    });
    const placed = this.soldiers.filter((s) => s.team === 1);
    this.garrison = placed.length;
    for (const s of placed) s.body.grenades = this.issue.next();
    this.reinforce(placed);
  }

  /** More squads meet more enemies, in the same places as those in `placed`. */
  private reinforce(placed: Soldier[], suits: (at: Point) => boolean = () => true): void {
    const wanted = Math.min(MOST_ENEMIES, Math.round(this.garrison * (1 + GARRISON_SHARE * (this.squads - 1))));
    const posts = placed.filter((s) => s.crew === undefined && suits(s.zone!));
    for (let i = this.soldiers.filter((s) => s.team === 1).length; i < wanted && posts.length > 0; i++) {
      const { zone, route } = posts[i % posts.length];
      const spot = this.openSpot(zone!, zone!.radius);
      const at = suits(spot) ? spot : zone!;
      const s = this.addEnemy({ x: at.x, y: at.y, z: at.z, yaw: this.random() * Math.PI * 2 });
      s.zone = zone;
      s.route = route;
      s.body.grenades = this.issue.next();
    }
  }

  // -- Sandbox ---------------------------------------------------------------

  /** Put something on the debug map. Returns what is in the way, or null once it is there. */
  spawn(by: number, what: Spawnable, { x, z, yaw }: { x: number; z: number; yaw: number }): string | null {
    const p = this.players.get(by);
    if (!this.sandbox || !p) return "Only the debug map allows that";
    const edge = this.map.size / 2 - MARK_MARGIN;
    const at = { x: round(clamp(x, -edge, edge), 2), z: round(clamp(z, -edge, edge), 2), yaw };
    switch (what.as) {
      case "foe":
        return this.spawnFoes(1) ?? this.post(this.addSoldier(1, what.role, "Hostile", this.roomAt(at)), what.radio);
      case "mate":
        return this.spawnMate(p, what.role, at);
      case "vehicle": {
        const { kind, crew } = what;
        if (this.fleet.vehicles.filter((v) => v.status !== VehicleStatus.Gone).length >= SANDBOX.vehicles) return `${SANDBOX.vehicles} vehicles is the most at once`;
        if (this.fleet.vehicles.length >= SANDBOX.cars) return FULL;
        const { x: wide, z: long } = VEHICLES[kind].hull.half;
        if (!this.isFree(at, wide, long)) return IN_THE_WAY;
        const full = this.spawnFoes(crew);
        if (full) return full;
        const { id } = this.fleet.add(kind, at, crew > 0 ? 1 : 0);
        for (let i = 0; i < crew; i++) {
          const s = this.addSoldier(1, "assault", "Hostile", at);
          s.crew = id;
          this.fleet.man(s);
          this.post(s, i === 0);
        }
        return null;
      }
      case "gun": {
        if (this.arsenal.guns.length >= SANDBOX.guns) return `${SANDBOX.guns} guns is the most at once`;
        const spot = { ...at, y: standingHeight(this.map, at.x, at.z, terrainHeight(this.map, at.x, at.z)) };
        const problem = spotProblem(this.map, spot, { ...spot, kind: what.kind }, this.arsenal.guns, this.fleet.vehicles.map((v) => ({ pose: v.state, kind: v.kind })));
        if (problem) return problem;
        this.arsenal.add(what.kind, spot);
        return null;
      }
      case "prop": {
        const item = usualItem(what.kind, at.x, at.z, what.turn);
        if (this.props.all.size >= SANDBOX.props) return `${SANDBOX.props} props is the most at once`;
        if (this.scenery.pieces.length >= SANDBOX.pieces) return FULL;
        if (!isFoliage(item.kind)) {
          const { w, d } = footprint(item);
          const near = (v: Vehicle) => outline(v.state, v.kind, item.x, item.z).gap < Math.hypot(w, d) / 2;
          if (this.props.collides(item) || this.fleet.vehicles.some(near) || this.arsenal.guns.some((g) => covers(item, g, 0.5))) return IN_THE_WAY;
          if (this.soldiers.some((s) => !s.gone && covers(item, s.body, 0.5))) return "Someone is standing there";
        }
        this.props.add(item);
        this.propChanges.push({ add: item });
        return null;
      }
    }
  }

  /** Take something off the debug map again. */
  unspawn(kind: Removable, id: number): void {
    if (!this.sandbox) return;
    if (kind === "prop") {
      if (this.props.remove(id)) this.propChanges.push({ remove: id });
    } else if (kind === "gun") {
      this.arsenal.remove(id);
    } else if (kind === "soldier") {
      if (this.soldiers[id] && !this.soldiers[id].gone) this.takeAway(this.soldiers[id]);
    } else {
      const v = this.fleet.vehicles[id];
      if (!v || v.status === VehicleStatus.Gone) return;
      for (const s of this.soldiers) {
        if (v.seats.includes(s.id)) this.fleet.eject(s);
        if (s.crew !== id) continue;
        s.crew = undefined;
        this.recruits.add(s.id);
      }
      this.fleet.retire(v);
    }
  }

  /** Empty the debug map and start again. */
  clearSandbox(): void {
    if (!this.sandbox) return;
    this.props.clear();
    this.propChanges = ["clear"];
    this.squads = 0;
    this.startRound();
  }

  takePropChanges(): PropChange[] {
    const changes = this.propChanges;
    this.propChanges = [];
    return changes;
  }

  /** What keeps this many more enemies from being added, or null. */
  private spawnFoes(count: number): string | null {
    if (count === 0) return null;
    if (this.soldiers.length + count > SANDBOX.soldiers) return FULL;
    const alive = this.soldiers.filter((s) => s.team === 1 && s.life !== Life.Dead).length;
    return alive + count > SANDBOX.foes ? `${SANDBOX.foes} enemies is the most at once` : null;
  }

  /** Have a new enemy guard the spot they stand on. */
  private post(s: Soldier, radio: boolean): null {
    const { x, z } = s.body;
    s.temper = temperOf(s.id, this.random());
    s.zone = { x, z, radius: GUARD_RADIUS };
    s.radio = radio;
    s.body.grenades = this.issue.next();
    this.recruits.add(s.id);
    return null;
  }

  /** A new soldier joins the first squad with room. The dead make way. */
  private spawnMate(p: Player, role: Role, at: Spawn): string | null {
    if (this.soldiers.length >= SANDBOX.soldiers) return FULL;
    const members = (squad: number) => this.soldiers.filter((s) => s.team === p.team && s.squad === squad);
    const squad = Array.from({ length: MOST_COMMANDED }, (_, i) => i).find((i) => members(i).filter((s) => s.life !== Life.Dead).length < SQUAD_SIZE);
    if (squad === undefined) return `${MOST_COMMANDED * SQUAD_SIZE} squad mates is the most at once`;
    const fallen = members(squad).filter((s) => s.life === Life.Dead);
    if (members(squad).length >= SQUAD_SIZE) this.takeAway(fallen[0]);
    const taken = members(squad).map((s) => s.name);
    const name = SQUAD_NAMES[p.team].map((n) => n + (squad === 0 ? "" : ` ${squad + 1}`)).find((n) => !taken.includes(n))!;
    const s = this.addSoldier(p.team, role, name, this.roomAt(at));
    s.squad = squad;
    this.squads = Math.max(this.squads, squad + 1);
    this.recruits.add(s.id);
    this.dress(p);
    this.playersChanged = true;
    return null;
  }

  private takeAway(s: Soldier): void {
    this.fleet.eject(s);
    this.arsenal.leave(s);
    this.holds.drop(s.id);
    this.awareness.drop(s.id);
    s.life = Life.Dead;
    s.gone = true;
    s.squad = undefined;
    this.recruits.add(s.id);
  }

  /** The place itself when someone can stand there, or else one close by. */
  private roomAt(at: Spawn): Spawn {
    const free = ({ x, z }: Point) => this.isOpen(x, z) && !this.soldiers.some((s) => !s.gone && distance2d(s.body, { x, z }) < 0.7);
    if (free(at)) return at;
    for (let i = 0; i < 30; i++) {
      const spot = this.openSpot(at, 3);
      if (free(spot)) return { ...spot, yaw: at.yaw };
    }
    return at;
  }

  /** Whether a vehicle this wide and long to each side of its middle has room here. */
  private isFree({ x, z, yaw }: Spawn, wide: number, long: number): boolean {
    const [sin, cos] = [Math.sin(yaw), Math.cos(yaw)];
    for (let a = -wide; a <= wide + 0.01; a += wide / 2) {
      for (let b = -long; b <= long + 0.01; b += long / 4) {
        const at = { x: x + a * cos + b * sin, z: z - a * sin + b * cos };
        if (!this.isOpen(at.x, at.z) || this.soldiers.some((s) => !s.gone && distance2d(s.body, at) < 0.7)) return false;
        if (this.fleet.vehicles.some((v) => outline(v.state, v.kind, at.x, at.z).gap < 0.4) || this.arsenal.guns.some((g) => distance2d(g, at) < 0.9)) return false;
      }
    }
    return true;
  }

  // -- Waves -----------------------------------------------------------------

  private prepareWaves(entries: Entries): WaveDirector {
    // Enough for squads that join later.
    const slots = Array.from({ length: mostAlive(mostSquads(this.size) * SQUAD_SIZE) }, () => {
      const s = this.addSoldier(1, "assault", "Hostile", { x: 0, z: 0, yaw: 0 });
      s.life = Life.Dead;
      s.gone = true;
      return s.id;
    });
    return new WaveDirector(this.map, entries, this.soldiers, slots, this.random, {
      fleet: this.fleet,
      awareness: this.awareness,
      // AI in the squads after the first counts too, because nobody asked for easier waves.
      people: () => Math.max(this.players.size, (this.squads - 1) * this.roles.length + 1),
      missing: () => SQUAD_SIZE - this.roles.length,
      mostAlive: () => mostAlive(this.squads * SQUAD_SIZE),
      enlist: (id, role, at, traits, crew) => this.enlist(id, role, at, traits, crew),
      dismiss: (id) => {
        const s = this.soldiers[id];
        this.fleet.eject(s);
        this.arsenal.leave(s);
        this.awareness.drop(id);
        s.life = Life.Dead;
        s.gone = true;
      },
      resupply: () => this.resupply(),
    });
  }

  private enlist(id: number, role: Role, at: Point, wave: WaveTraits, crew?: number): void {
    const { x, y, z } = crew === undefined ? this.openSpot(at, 5) : at;
    const s = this.createSoldier(id, 1, role, "Hostile", { x, y, z, yaw: headingTo(at, waveStart(this.map)) });
    s.zone = { x: at.x, y: at.y, z: at.z, radius: GUARD_RADIUS };
    s.wave = wave;
    s.temper = temperOf(id, this.tick);
    s.body.grenades = Math.min(wave.grenades, this.issue.next());
    this.soldiers[id] = s;
    if (crew !== undefined) {
      s.crew = crew;
      this.fleet.man(s);
    }
    this.recruits.add(s.id);
  }

  /** Between waves the whole squad is back on its feet, with full health, ammunition and supply crates. */
  private resupply(): void {
    this.arsenal.restock();
    const start = waveStart(this.map);
    for (const s of this.soldiers) {
      if (s.team !== 0) continue;
      if (s.life === Life.Dead) {
        s.body = createBody(s.outfit, 0, 0, 0, start.yaw);
        const { x, y, z } = this.openSpot(start, 3);
        Object.assign(s.body, { x, z, y: terrainHeight(this.map, x, z, y) });
        s.order = followOrder(NOBODY);
        s.paused = null;
        this.recruits.add(s.id);
      } else if (s.life === Life.Downed) {
        s.body.stance = Stance.Crouch;
        s.body.knock = RISE_TIME;
      }
      s.life = Life.Active;
      s.hp = MAX_HP;
      s.body.reserve = gunIn(s.outfit, s.body.slot).reserve;
      s.body.stowedReserve = gunIn(s.outfit, s.body.slot === 0 ? 1 : 0).reserve;
      s.body.grenades = GRENADES;
    }
    for (const p of this.players.values()) this.goHome(p);
    this.dressEveryone();
  }

  /** Who joined or changed their outfit since the last call. Players need to know before the next snapshot. */
  takeRecruits(): RosterEntry[] {
    const r = [...this.recruits].map((id) => rosterEntry(this.soldiers[id]));
    this.recruits.clear();
    return r;
  }

  /** What enemies are busy with, and anyone who drags a body. */
  jobRows(): JobRow[] {
    const hauls = this.hauls.all.map(({ by, body, until }) => [by.id, { x: body.body.x, y: body.body.y, z: body.body.z, kind: "drag", stage: 1, other: body.id, until }] as const);
    return [...(this.chain?.jobs ?? []), ...(this.vigil?.jobs ?? []), ...(this.alarm?.jobs ?? []), ...(this.chores?.jobs ?? []), ...hauls].map(([id, job]) => jobRow(this.map, id, job));
  }

  /** Enemies who aren't at ease. */
  postureRows(): PostureRow[] {
    return this.alarm?.postures() ?? [];
  }

  alarmRow(): AlarmRow | null {
    return this.alarm?.row() ?? null;
  }

  cargoRows(): CargoRow[] {
    return this.chores?.cargoRows() ?? [];
  }

  waveRow(): WaveRow | null {
    return this.waves?.row() ?? null;
  }

  private addEnemy(at: Spawn): Soldier {
    const roll = this.random();
    const role = roll < 0.65 ? "assault" : roll < 0.85 ? "gunner" : "sniper";
    const s = this.addSoldier(1, role, "Hostile", at);
    s.temper = temperOf(s.id, roll);
    return s;
  }

  private openSpot(middle: Point, radius: number): Point {
    const { x: cx, z: cz } = middle;
    for (let i = 0; i < 60; i++) {
      const a = this.random() * Math.PI * 2;
      const r = Math.sqrt(this.random()) * radius;
      const x = cx + Math.cos(a) * r;
      const z = cz + Math.sin(a) * r;
      if (!this.isOpen(x, z)) continue;
      const { level } = this.map;
      if (!level) return { x, z };
      // On the same floor, and not behind a wall.
      const y = level.placeAt(x, z, middle.y);
      if (y !== null && hasLineOfSight(this.map, { x: cx, y: (middle.y ?? y) + 1.2, z: cz }, { x, y: y + 1.2, z })) return { x, y, z };
    }
    return middle;
  }

  /** Room to stand, on the map and out of deep water. */
  private isOpen(x: number, z: number): boolean {
    const edge = this.map.size / 2 - MARK_MARGIN;
    if (Math.abs(x) > edge || Math.abs(z) > edge || waterDepth(this.map, x, z) > MAX_WADE / 2) return false;
    return !solidsAround(this.map, x, z, 0.6).some(
      (b) => b.kind !== "roof" && Math.abs(x - b.x) < b.hx + 0.6 && Math.abs(z - b.z) < b.hz + 0.6,
    );
  }

  roster(): RosterEntry[] {
    return this.soldiers.map(rosterEntry);
  }

  // -- Simulation ------------------------------------------------------------

  step(): void {
    this.tick++;
    if (this.phase !== "playing" && this.tick >= this.roundEndTick) this.startRound();
    this.checkHost();

    for (const p of this.players.values()) {
      // Whoever goes down stays with that soldier until they choose another or are brought back.
      if (p.soldier === null && !p.commands) this.assignFreeSoldier(p);
      this.stepPlayer(p);
    }
    this.stepCommanders();
    this.stepPaths();
    for (const s of this.soldiers) {
      if (s.controller === NOBODY) this.stepAi(s);
      if (s.life === Life.Downed && this.phase === "playing" && --s.bleedOut <= 0) {
        s.life = Life.Dead;
        this.events.push({ k: "down", id: s.id, by: s.id, dead: true, zone: "body" });
      }
    }
    this.holds.step();
    this.hauls.step();
    this.fleet.step();
    this.arsenal.step();
    this.stepGrenades();
    this.burnFuses();
    this.dropDeadOrders();
    this.dropFinishedMarks();
    this.targets.step(this.tick);
    if (this.phase === "playing") {
      this.stepNoise();
      this.awareness.step(this.tick);
      this.alarm?.step(this.tick);
      this.chain?.step(this.tick);
      this.vigil?.step(this.tick);
      this.chores?.step(this.tick);
      this.waves?.step();
      if (this.waves) this.score[0] = this.waves.number;
    }
    this.remember();
    if (this.mode === "versus") this.sightings.update(this.soldiers, this.tick);
    if (this.phase === "playing") this.checkRoundEnd();
  }

  private isHiding(s: Soldier): boolean {
    const { body } = s;
    const flashed = this.tick - s.flashedAt < STEALTH.flash * TICK_RATE || (has(body.buttons, Button.Torch) && isDark(this.map));
    return !this.fleet.rideOf(s.id) && isHidden(this.map, body, body.stance, Math.hypot(body.vx, body.vz), flashed);
  }

  /** Only placed enemies listen, and those exist only in co-op. */
  private noise(by: Soldier, at: Vec3, reach: number, sort?: "blast"): void {
    if (this.mode === "coop") this.awareness.heard(by.team, at, reach, undefined, sort);
  }

  /** Footsteps and engines. AI squad mates tread as quietly as whoever leads them, so theirs only count under a commander. */
  private stepNoise(): void {
    for (const s of this.soldiers) {
      if ((this.tick + s.id) % NOISE_TICKS !== 0 || s.life !== Life.Active) continue;
      if (s.controller === NOBODY && !(s.squad !== undefined && this.commanderOf(s.team, s.squad))) continue;
      const ride = this.fleet.rideOf(s.id);
      if (!ride) {
        const reach = distance2d(s.trod, s.body) > 0.05 ? footNoise(this.map, s.body) : 0;
        s.trod = { x: s.body.x, z: s.body.z };
        if (reach > 1) this.noise(s, s.body, reach);
      } else if (ride.seat === 0) {
        const { x, z } = ride.vehicle.state.v;
        this.noise(s, s.body, STEALTH.engine + Math.hypot(x, z) * STEALTH.engineSpeed);
      }
    }
  }

  private stepPlayer(p: Player): void {
    // One input per tick on average. Saved credit lets a late burst catch up without
    // letting a modified client run faster than real time.
    p.credit = Math.min(p.credit + 1, 8);
    let budget = p.queue.length > Math.max(2, p.batch) ? 2 : 1;
    while (budget-- > 0 && p.credit >= 1 && p.queue.length > 0) {
      const { input, view } = p.queue.shift()!;
      p.credit--;
      p.ack = input.seq;
      const s = p.soldier === null ? null : this.soldiers[p.soldier];
      // Inputs still on their way from the last round would turn the soldier away from where the new one starts.
      if (s?.life !== Life.Active || view < this.roundStartTick) continue;
      this.applyInput(s, input, view);
      if (input.mx !== 0 || input.mz !== 0) s.steered++;
      if (has(input.buttons, Button.Ride) || (!s.underway && (s.steered > STEER_TICKS || has(input.buttons, Button.Handbrake)))) s.paused = null;
    }
  }

  private stepAi(s: Soldier): void {
    if (s.life !== Life.Active) return;
    const b = s.body;
    const fresh = s.aiInput && this.tick - s.aiInputTick <= AI_INPUT_EXPIRY_TICKS;
    const want = fresh ? s.aiInput! : idleInput(b);
    this.applyInput(
      s,
      {
        ...want,
        yaw: turnToward(b.yaw, want.yaw, AI_TURN_RATE * DT),
        pitch: b.pitch + clamp(want.pitch - b.pitch, -AI_TURN_RATE * DT, AI_TURN_RATE * DT),
      },
      this.tick,
    );
    // AI soldiers always keep one spare magazine, so a long fight can't stall with everyone empty.
    b.reserve = Math.max(b.reserve, gunIn(s.outfit, b.slot).magazine);
    b.stowedReserve = Math.max(b.stowedReserve, gunIn(s.outfit, b.slot === 0 ? 1 : 0).magazine);
  }

  private applyInput(s: Soldier, input: Input, view: number): void {
    const captive = this.holds.byPrisoner(s.id);
    // Placed enemies never get loose. In versus, everyone tries to.
    if (captive) return this.holds.struggle(captive, s.zone === undefined && (s.controller === NOBODY || has(input.buttons, Button.Use)));
    const pair = this.holds.byHolder(s.id);
    if (pair) return this.stepHolder(s, pair, input, view);
    const load = this.hauls.of(s.id);
    if (load && this.hauls.letsGo(load, input)) {
      this.hauls.drop(s.id);
      // The same press mustn't pick it up again.
      s.body.buttons |= input.buttons & Button.Ride;
    }
    const down = isKnockedDown(s.body) || s.body.dive !== Dive.None;
    const pressed = has(input.buttons & ~s.body.buttons, Button.Ride) && !down;
    const gun = this.arsenal.gunOf(s.id);
    if (gun && !pressed) return this.arsenal.control(s, gun, input, view);
    if (gun) this.arsenal.leave(s);
    else if (pressed && !this.takeStation(s) && !this.canRevive(s) && !this.grab(s) && !this.fleet.toggle(s) && !this.takeBody(s, input.buttons)) this.arsenal.use(s);
    const ride = this.fleet.rideOf(s.id);
    if (ride) {
      s.useProgress = 0;
      if (this.fleet.control(s, ride, input)) this.shoot(s, view);
      return;
    }
    const busy = has(input.buttons, Button.Use) && !down && !this.hauls.of(s.id) && this.stepUse(s);
    if (!busy) s.useProgress = 0;
    const applied = busy ? { ...input, mx: 0, mz: 0, buttons: input.buttons & ~Button.Fire } : input;
    const falling = -s.body.vy;
    const { fired, thrown } = stepBody(this.map, s.body, s.outfit, applied, this.fleet.covers);
    if (falling > STEALTH.hardLanding && s.body.vy === 0) this.noise(s, s.body, falling * STEALTH.landing);
    this.fleet.keepClear(s.body);
    this.arsenal.keepClear(s.body);
    if (fired) this.shoot(s, view);
    if (thrown === null) return;
    const from = overCover(this.map, s.body, this.fleet.covers);
    const body = throwGrenade(this.map, from, thrown);
    this.breakGlass(eyePosition(from), body.p, s);
    this.grenades.push({ id: this.nextGrenade++, by: s, body });
    this.events.push({ k: "throw", id: s.id });
  }

  /** Get hold of the nearest enemy who has their back turned and hasn't noticed. */
  private grab(s: Soldier): boolean {
    if (s.body.load === 1 || s.body.stance === Stance.Prone || this.fleet.rideOf(s.id)) return false;
    const reach = HOLD.reach + HOLD.lagReach;
    const [prey] = this.soldiers
      .filter((o) => o.team !== s.team && o.life === Life.Active && isBehind(this.map, s.body, o.body, reach))
      .filter((o) => o.body.dive === Dive.None && !isKnockedDown(o.body) && this.isWithinReach(o) && !this.holds.involves(o.id) && !this.isOnto(o))
      .sort((a, b) => distance2d(a.body, s.body) - distance2d(b.body, s.body));
    if (!prey) return false;
    this.holds.grab(s, prey);
    // Cuts off a radio call as well.
    this.awareness.drop(prey.id);
    if (s.controller !== NOBODY) {
      if (s.paused?.kind === "grab") s.paused = null;
    } else if (s.order.kind === "grab") {
      s.order = { ...followOrder(s.order.by), kind: "hold" };
    }
    return true;
  }

  /** Take hold of the nearest dead enemy, or of one in particular, to drag them away. */
  private takeBody(s: Soldier, buttons: number, only: number | null = null): boolean {
    if (s.body.load === 1) return false;
    const [dead] = this.soldiers
      .filter((o) => o.team !== s.team && o.life === Life.Dead && !o.gone && o.body.hold === Grip.None && !this.chores?.isDragging(o.id))
      .filter((o) => (only === null || o.id === only) && canReachBody(this.map, s.body, o.body))
      .sort((a, b) => distance2d(a.body, s.body) - distance2d(b.body, s.body));
    if (!dead) return false;
    const { order } = s;
    this.hauls.take(s, dead, buttons, this.tick + walkTicks(order.kind === "hide" ? distance2d(dead.body, order) : 0, HAUL_SPEED));
    s.useProgress = 0;
    return true;
  }

  /** Someone with a prisoner: walk them about, shoot past them, or kill them. */
  private stepHolder(s: Soldier, pair: Pair<Soldier>, input: Input, view: number): void {
    const busy = this.holds.control(pair, input);
    const applied = busy ? { ...input, mx: 0, mz: 0, buttons: input.buttons & ~Button.Fire } : input;
    const { fired } = stepBody(this.map, s.body, s.outfit, applied, this.fleet.covers);
    this.fleet.keepClear(s.body);
    this.arsenal.keepClear(s.body);
    const holds = this.holds.byHolder(s.id) === pair;
    if (holds) this.holds.follow(pair);
    if (!fired) return;
    // The pistol is at the prisoner's head until they aim it at something else.
    if (holds && !has(input.buttons, Button.Aim)) this.execute(s, pair.prisoner);
    else this.shoot(s, view);
  }

  private execute(s: Soldier, prisoner: Soldier): void {
    const from = muzzlePosition(s.body);
    const { head } = bodyPoints(prisoner.body);
    const dir = normalize({ x: head.x - from.x, y: head.y - from.y, z: head.z - from.z });
    const gun = gunIn(s.outfit, s.body.slot);
    const quiet = this.quietReach(s);
    this.events.push({ k: "shot", id: s.id, from: tuple(from), to: tuple(head), hit: "flesh", ...(quiet !== null && { quiet }) });
    applyKick(s.body, s.outfit);
    s.firedAt = this.tick;
    if (quiet === null) s.flashedAt = this.tick;
    this.awareness.heard(s.team, from, quiet ?? ALERT.hearing, undefined, "shot");
    const push = { at: head, dir, force: forceAt(gun.calibre, 0) * (quiet === null ? 1 : SILENCER.damage) };
    this.damage(prisoner, Math.max(prisoner.hp, gun.damage * ZONE_DAMAGE.head), "head", s, push, { part: "head", joules: quiet === null ? energyAt(gun.calibre, 0) : 0 });
  }

  /** How far shots from the gun in this soldier's hands can be heard, or null without a silencer. */
  private quietReach({ outfit, body }: Soldier): number | null {
    return isSilenced(outfit) ? silencedReach(gunIn(outfit, body.slot).calibre) : null;
  }

  /** AI with orders for one gun or vehicle uses that and nothing else, however close other things are. */
  private takeStation(s: Soldier): boolean {
    const { kind, on, seat } = s.order;
    if (s.controller !== NOBODY || on === null || this.fleet.rideOf(s.id)) return false;
    if (kind === "grab") this.grab(s);
    else if (kind === "hide") this.takeBody(s, s.body.buttons | Button.Ride, on);
    else if (kind === "man") this.arsenal.manById(s, on);
    else this.fleet.boardById(s, on, seat);
    return true;
  }

  /** Helping a downed teammate comes before getting into a vehicle. */
  private canRevive(s: Soldier): boolean {
    return this.soldiers.some(
      (o) => o.team === s.team && o.life === Life.Downed && distance2d(o.body, s.body) <= USE_RANGE,
    );
  }

  /** Revive or heal the nearest teammate in reach. Returns true while doing so. */
  private stepUse(s: Soldier): boolean {
    let patient: Soldier | null = null;
    for (const o of this.soldiers) {
      if (o === s || o.team !== s.team || distance2d(o.body, s.body) > USE_RANGE) continue;
      if (Math.abs(o.body.y - s.body.y) > 1.5) continue;
      const needsHeal = o.life === Life.Active && o.hp < MAX_HP && s.role === "medic";
      if (o.life !== Life.Downed && !needsHeal) continue;
      if (!patient || (o.life === Life.Downed && patient.life !== Life.Downed)) patient = o;
    }
    if (!patient) return false;
    if (patient.life === Life.Active) {
      patient.hp = Math.min(MAX_HP, patient.hp + HEAL_PER_SECOND * DT);
      // Patched up, so the limbs work again too.
      if (patient.hp === MAX_HP) patient.body.badArm = patient.body.badLeg = 0;
      s.useProgress = patient.hp / MAX_HP;
      return true;
    }
    s.useProgress += DT / (s.role === "medic" ? REVIVE_SECONDS.medic : REVIVE_SECONDS.other);
    if (s.useProgress >= 1) {
      s.useProgress = 0;
      patient.life = Life.Active;
      patient.hp = s.role === "medic" ? 70 : 35;
      patient.body.stance = Stance.Crouch;
      patient.body.knock = RISE_TIME;
      this.events.push({ k: "revived", id: patient.id, by: s.id });
      this.count(s, "revives");
    }
    return true;
  }

  /** Fire the soldier's own weapon, the gun they are manning, or the turret they sit in. */
  private shoot(s: Soldier, view: number, manned?: { gun: Gun; muzzle: Vec3 }): void {
    const { targets, vehicles } = this.rewind(view, s.controller);
    const b = s.body;
    // Riders see their vehicle where it was drawn, so shoot from there too.
    const ride = this.fleet.rideOf(s.id);
    const seat = ride && vehicles[ride.vehicle.id];
    if (seat) Object.assign(b, seatPoint(seat, ride.vehicle.kind, ride.seat));
    const turret = ride && dutyOf(ride.vehicle.kind, ride.seat).turret;
    // A long barrel may reach through a wall, so shots start where it turns.
    const mounted = turret ? { gun: turret.gun, muzzle: toWorld(seat ?? ride.vehicle.state, turret.at) } : manned;
    const muzzle = mounted?.muzzle ?? muzzlePosition(b);
    let dir = gunDirection(b);
    if (s.controller !== NOBODY) {
      // Players aim along the camera line, so converge the bullet on what the reticle covers.
      const eye = sightOrigin(this.map, b, undefined, ride || mounted ? RIDER_CAMERA_RISE : undefined);
      const sight = this.trace(eye, dir, s, targets, vehicles);
      // Glass doesn't stop the sight line, but a window under the reticle is what they mean to hit.
      const reach = sight.soldier ? sight.t : this.glassAhead(eye, dir, sight.t, vehicles);
      const point = pointAlong(eye, dir, Math.max(reach, 1.5));
      dir = normalize({ x: point.x - muzzle.x, y: point.y - muzzle.y, z: point.z - muzzle.z });
    }
    dir = this.scatter(dir, b.spread);
    if (mounted) b.spread += mounted.gun.kick;
    else applyKick(b, s.outfit);

    const hit = this.trace(muzzle, dir, s, targets, vehicles);
    const end = pointAlong(muzzle, dir, hit.t);
    const from = turret ? pointAlong(muzzle, dir, Math.min(turret.reach, hit.t)) : muzzle;
    const quiet = mounted ? null : this.quietReach(s);
    this.events.push({
      k: "shot",
      id: s.id,
      from: [round(from.x, 2), round(from.y, 2), round(from.z, 2)],
      to: [round(end.x, 2), round(end.y, 2), round(end.z, 2)],
      hit: hit.grenade ? "metal" : hit.soldier ? "flesh" : hit.gun ? "metal" : hit.vehicle ? (hit.vehicle.wheel === null ? "metal" : "tyre") : (hit.world?.kind ?? "none"),
      ...(mounted && { mounted: true as const }),
      ...(quiet !== null && { quiet }),
    });
    s.firedAt = this.tick;
    if (quiet === null) {
      s.flashedAt = this.tick;
      this.awareness.heard(s.team, muzzle, ALERT.hearing, end);
    } else this.awareness.heardSilenced(s.team, muzzle, quiet, end, hit.soldier?.id ?? null);
    this.fleet.pierce(muzzle, dir, hit.t, vehicles);
    const weapon = mounted?.gun ?? gunIn(s.outfit, b.slot);
    // Standing at a window, the muzzle already pokes through it.
    this.breakGlass(eyePosition(b), muzzle, s);
    this.breakGlass(muzzle, end, s);
    if (hit.soldier && hit.grenade) {
      // All of them go off together, which does more than the bullet would have.
      hit.soldier.body.grenades = 0;
      this.explode(hit.grenade, s, GRENADE_BLAST);
    } else if (hit.soldier) {
      const { calibre } = weapon;
      const amount = weapon.damage * (quiet === null ? 1 : SILENCER.damage) * damageLeft(calibre, hit.t) * ZONE_DAMAGE[hit.zone];
      const push = { at: end, dir, force: forceAt(calibre, hit.t) * (quiet === null ? 1 : SILENCER.damage) };
      this.damage(hit.soldier, amount, hit.zone, s, push, { part: partHit(hit.zone, hit.aside), joules: quiet === null ? energyAt(calibre, hit.t) : 0 });
    } else if (hit.gun) {
      this.arsenal.hurt(hit.gun, weapon.damage * 0.5);
    } else if (hit.vehicle) {
      this.fleet.shot(hit.vehicle, weapon.damage, s, mounted?.gun.pierces);
    } else if (hit.world?.box) {
      this.report(this.scenery.hit(hit.world.box, end, dir, weapon.damage), s);
      this.arsenal.settle();
    }
    if (turret?.blast && hit.t < WEAPON_RANGE) this.explode(pointAlong(muzzle, dir, Math.max(0, hit.t - 0.2)), s, turret.blast);
  }

  // -- Scenery ---------------------------------------------------------------

  /**
   * Distance to the first window under the reticle, or `max`. Glass right in front of the shooter doesn't count:
   * they are aiming out through it.
   */
  private glassAhead(eye: Vec3, dir: Vec3, max: number, vehicles: readonly Pose[]): number {
    const near = [
      this.fleet.glassAhead(eye, dir, max, vehicles),
      ...panesBetween(this.map, eye, pointAlong(eye, dir, max)).map((pane) => rayBox(eye, dir, pane, max)),
    ].filter((t) => t > 3);
    return Math.min(max, ...near);
  }

  /** Shatter every window between two points on a bullet's or grenade's path. */
  private breakGlass(from: Vec3, to: Vec3, by: Soldier): void {
    const panes = panesBetween(this.map, from, to);
    if (panes.length === 0) return;
    const dir = normalize({ x: to.x - from.x, y: to.y - from.y, z: to.z - from.z });
    for (const pane of panes) this.report(this.scenery.hit(pane, pane, dir, 34), by);
  }

  /** Drive something heavy into a solid. Take `loss` m/s off its speed and carry on when it broke. */
  ram(box: Box, at: Vec3, velocity: Vec3, mass: number, by: Soldier): { broke: boolean; loss: number } {
    const { broke, loss, breaks } = this.scenery.ram(box, at, velocity, mass);
    this.report(breaks, by);
    if (!broke && box.piece !== undefined) {
      this.events.push({ k: "bump", piece: box.piece, at: roundVec(at), push: roundVec(velocity) });
    }
    return { broke, loss };
  }

  explode(at: Vec3, by: Soldier, blast: Blast = DRUM_BLAST): void {
    this.noise(by, at, STEALTH.explosion, "blast");
    this.events.push({ k: "blast", at: roundVec(at), radius: blast.radius, by: by.id });
    const caught: [Soldier, number][] = [];
    for (const s of this.soldiers) {
      if (s.life !== Life.Active || this.fleet.isShut(s.id)) continue;
      const chest = { x: s.body.x, y: s.body.y + 0.6, z: s.body.z };
      const d = Math.hypot(chest.x - at.x, chest.y - at.y, chest.z - at.z);
      if (d >= blast.radius) continue;
      // Solid cover takes most of the blast, judged before that cover breaks.
      const open = hasLineOfSight(this.map, { ...at, y: at.y + 0.4 }, chest);
      caught.push([s, (1 - d / blast.radius) * (open ? 1 : 0.2)]);
    }
    this.report(this.scenery.blast(at, blast.radius, blast.power), by);
    const rows = this.scenery.dig(at, blast.radius);
    if (rows.length > 0) this.events.push({ k: "dig", rows });
    for (const [s, share] of caught) {
      const { x, y, z } = s.body;
      const dir = normalize({ x: x - at.x, y: 0.5, z: z - at.z });
      const chest = { x: x - dir.x * 0.2, y: y + 1, z: z - dir.z * 0.2 };
      this.damage(s, blast.damage * share, "body", by, { at: chest, dir, force: 6 * share });
    }
    this.fleet.shock(at, blast.radius, blast.damage, by);
    this.arsenal.shock(at, blast.radius, blast.damage);
    this.arsenal.settle();
    // The fallen don't move on their own, so set them down on the new ground.
    for (const { life, body: b } of this.soldiers) {
      if (life !== Life.Active) b.y = Math.min(b.y, standingHeight(this.map, b.x, b.z, b.y));
    }
    this.marks = this.marks.map((m) => ({ ...m, y: Math.min(m.y, round(standingHeight(this.map, m.x, m.z, m.y), 2)) }));
  }

  private report(breaks: Break[], by: Soldier): void {
    for (const b of breaks) {
      this.events.push({ k: "break", ...b, push: roundVec(b.push), origin: b.origin && roundVec(b.origin) });
      const { x, y, z, kind } = this.scenery.pieces[b.piece].whole;
      this.noise(by, { x, y, z }, STEALTH.breaking);
      if (kind !== "barrel") continue;
      // Drums set off by another explosion follow a moment later.
      this.fuses.push({ tick: this.tick + (b.origin ? 4 : 0), at: { x, y, z }, by });
    }
  }

  private stepGrenades(): void {
    for (const g of this.grenades) {
      const from = { ...g.body.p };
      stepGrenade(this.map, g.body, this.fleet.vehicles);
      this.breakGlass(from, g.body.p, g.by);
    }
    const due = this.grenades.filter((g) => g.body.fuse <= 0);
    this.grenades = this.grenades.filter((g) => g.body.fuse > 0);
    for (const g of due) this.explode(g.body.p, g.by, GRENADE_BLAST);
  }

  grenadeRows(): GrenadeRow[] {
    return this.grenades.map(({ id, body: { p } }) => [id, round(p.x, 2), round(p.y, 2), round(p.z, 2)]);
  }

  private burnFuses(): void {
    const due = this.fuses.filter((f) => f.tick <= this.tick);
    this.fuses = this.fuses.filter((f) => f.tick > this.tick);
    for (const f of due) this.explode(f.at, f.by);
  }

  private trace(o: Vec3, d: Vec3, shooter: Soldier, targets: Map<number, Target>, vehicles: Pose[]) {
    const world: WorldHit | null = raycastWorld(this.map, o, d, WEAPON_RANGE);
    let t = world?.t ?? WEAPON_RANGE;
    const metal = this.fleet.raycast(o, d, t, shooter, vehicles);
    if (metal) t = metal.t;
    const armour = this.arsenal.raycast(o, d, t, shooter.team);
    if (armour) t = armour.t;
    let soldier: Soldier | null = null;
    /** A grenade they carry, which is what the bullet meets. */
    let grenade: Vec3 | null = null;
    let zone: HitZone = "body";
    let aside = 0;
    const own = this.holds.byHolder(shooter.id)?.prisoner;
    for (const other of this.soldiers) {
      // Bullets pass teammates, but not one who is held up as a shield. Holders shoot past their own.
      if (other === own || other === shooter || other.life !== Life.Active) continue;
      if (other.team === shooter.team && !this.holds.byPrisoner(other.id)) continue;
      const target = targets.get(other.id) ?? targetOf(other);
      const hit = raySoldier(o, d, target);
      // Seats cover them.
      const pocket = this.fleet.rideOf(other.id) ? null : rayPockets(o, d, target, other.body.grenades);
      const near = Math.min(hit?.t ?? Infinity, pocket?.t ?? Infinity);
      if (near < t && !this.fleet.isShut(other.id)) {
        t = near;
        soldier = other;
        grenade = pocket?.at ?? null;
        zone = hit?.zone ?? "body";
        aside = hit?.aside ?? 0;
      }
    }
    return { t, world, soldier, grenade, zone, aside, gun: soldier ? null : (armour?.gun ?? null), vehicle: soldier || armour ? null : metal };
  }

  private scatter(d: Vec3, spread: number): Vec3 {
    const a = this.random() * Math.PI * 2;
    const r = Math.sqrt(this.random()) * Math.tan(spread);
    const flat = Math.hypot(d.x, d.z) || 1e-6;
    const right = { x: -d.z / flat, z: d.x / flat };
    const up = { x: -right.z * d.y, y: right.z * d.x - right.x * d.z, z: right.x * d.y };
    const sx = Math.cos(a) * r;
    const sy = Math.sin(a) * r * Math.sign(up.y || 1);
    return normalize({
      x: d.x + right.x * sx + up.x * sy,
      y: d.y + up.y * sy,
      z: d.z + right.z * sx + up.z * sy,
    });
  }

  private damage(s: Soldier, amount: number, zone: HitZone, by: Soldier, push: Push, bullet?: { part: Torn | null; joules: number }): void {
    if (this.phase !== "playing") return;
    const { part, joules } = bullet ?? { part: null, joules: 0 };
    // A bullet to the head kills anyone, whatever fired it. Otherwise those who can be revived keep their limbs, and are hurt no
    // more than by any other hit there.
    const headshot = part === "head";
    const outright = headshot || s.zone !== undefined;
    const hurt = Math.round(amount);
    const torn = outright && part !== null && tearsOff(part, joules, headshot || hurt >= s.hp) ? part : undefined;
    const dmg = headshot || (outright && joules >= DEADLY) ? Math.max(hurt, s.hp) : hurt;
    const { at, dir, force } = push;
    s.hp = Math.max(0, s.hp - dmg);
    this.events.push({
      k: "hit",
      id: s.id,
      by: by.id,
      zone,
      dmg,
      at: [round(at.x, 2), round(at.y, 2), round(at.z, 2)],
      dir: [round(dir.x, 2), round(dir.y, 2), round(dir.z, 2)],
      force: round(force, 2),
      ...(torn && { torn }),
    });
    // In a seat there is nowhere to fall.
    const riding = this.fleet.rideOf(s.id) !== null;
    applyImpact(s.body, zone === "legs" && riding ? "body" : zone, push, gunIn(s.outfit, s.body.slot).maxSpread);
    if (part === "arm" || (part === "leg" && !riding)) injure(s.body, part, push);
    if (s.hp > 0) return;
    this.fall(s, by, zone, outright);
  }

  /** Someone has lost their last health. Squad members can be revived unless they were shot in the head. Garrison enemies can't. */
  private fall(s: Soldier, by: Soldier, zone: HitZone, dead = s.zone !== undefined): void {
    s.hp = 0;
    s.life = dead ? Life.Dead : Life.Downed;
    s.bleedOut = BLEED_OUT_TICKS;
    s.useProgress = 0;
    this.holds.drop(s.id);
    this.hauls.drop(s.id);
    this.fleet.eject(s);
    this.awareness.drop(s.id);
    Object.assign(s.body, { vx: 0, vz: 0, buttons: s.body.buttons & (Button.Sidearm | Button.Torch), lean: 0, twist: 0, tilt: 0, stagger: 0, badArm: 0, badLeg: 0, knock: 0, dive: 0, diveTime: 0, windup: 0, cover: 0, peek: 0, rise: 0, coverX: 0, coverZ: 0 });
    this.events.push({ k: "down", id: s.id, by: by.id, dead, zone });
    this.count(s, "downs");
    if (by.team !== s.team) this.count(by, "kills");
  }

  private count(s: Soldier, what: "kills" | "downs" | "revives"): void {
    // What the AI does under a commander is the commander's doing.
    const p = this.players.get(s.controller) ?? (s.squad === undefined ? undefined : this.commanderOf(s.team, s.squad));
    if (!p) return;
    p.tally[what]++;
    this.scoresChanged = true;
  }

  private remember(): void {
    this.history.push({
      tick: this.tick,
      targets: new Map(this.soldiers.map((s) => [s.id, targetOf(s)])),
      vehicles: this.fleet.poses(),
    });
    if (this.history.length > HISTORY_TICKS) this.history.shift();
  }

  /**
   * Soldiers and vehicles as the shooter saw them, up to four tenths of a second ago. Those the shooter gets fewer updates
   * about were drawn further in the past, so they are looked up there.
   */
  private rewind(view: number, shooter: number): { targets: Map<number, Target>; vehicles: Pose[] } {
    const now = this.history.at(-1);
    if (!now) return { targets: new Map(), vehicles: [] };
    const wanted = clamp(view, this.tick - MAX_REWIND_TICKS, this.tick);
    const at = (tick: number) => this.history[clamp(Math.round(tick) - this.history[0].tick, 0, this.history.length - 1)];
    const feeds = this.players.get(shooter)?.feeds;
    if (!feeds) return at(wanted);
    // Whatever was only just put on the map is where it is now.
    const vehicles = now.vehicles.map((v, id) => at(wanted - feeds.vehicles.lagOf(id, wanted)).vehicles[id] ?? v);
    const targets = new Map<number, Target>();
    for (const { id } of this.soldiers) {
      // Riders are drawn where their vehicle is.
      const ride = this.fleet.rideOf(id);
      const lag = ride ? feeds.vehicles.lagOf(ride.vehicle.id, wanted) : feeds.soldiers.lagOf(id, wanted);
      const target = at(wanted - lag).targets.get(id);
      if (target) targets.set(id, target);
    }
    return { targets, vehicles };
  }

  private checkRoundEnd(): void {
    if (this.sandbox) return;
    const standing = (t: Team) => this.soldiers.filter((s) => s.team === t && s.life === Life.Active).length;
    const [a, b] = [standing(0), standing(1)];
    // Waves go on until the squad falls.
    if (a > 0 && (this.waves || (b > 0 && this.secondsLeft() !== 0))) return;
    this.roundEndTick = this.tick + ROUND_BREAK_TICKS;
    if (this.mode !== "versus") {
      this.phase = a > 0 ? "won0" : "won1";
      this.over = true;
      return;
    }
    // When time runs out, the side with more soldiers standing takes the round.
    this.phase = a > b ? "won0" : b > a ? "won1" : "draw";
    if (a !== b) this.score[a > b ? 0 : 1]++;
    this.over = Math.max(...this.score) >= ROUNDS_TO_WIN || this.matchRound >= MAX_ROUNDS;
  }

  /** Seconds left in the round, or null when it isn't timed. */
  secondsLeft(): number | null {
    if (this.mode !== "versus") return null;
    return Math.max(0, ROUND_SECONDS - Math.floor((this.tick - this.roundStartTick) / TICK_RATE));
  }

  /** The finished match, while its last round's banner is showing. */
  result(): Result | null {
    if (!this.over) return null;
    const [a, b] = this.score;
    const winner = this.mode !== "versus" ? (this.phase === "won0" ? 0 : 1) : a === b ? null : a > b ? 0 : 1;
    const tallies = new Map(
      [...this.tallies].filter(([id, t]) => this.players.has(id) || t.kills + t.downs + t.revives > 0),
    );
    return { winner, score: [a, b], seconds: Math.round((this.tick - this.matchStartTick) / TICK_RATE), tallies };
  }

  // -- Snapshots -------------------------------------------------------------

  takeEvents(): GameEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }

  /** The side a player's view is limited to, or null for someone who may see everything. */
  viewOf(playerId: number): Team | null {
    const team = this.players.get(playerId)?.team;
    if (this.mode !== "versus" || team === undefined) return null;
    // Running the other side's AI takes a full view. That only happens while nobody plays on that side.
    return this.hosts[other(team)] === playerId ? null : team;
  }

  /** Start over with a player, whose browser forgot everything too. */
  private forget(p: Player): void {
    p.feeds.soldiers.reset();
    p.feeds.vehicles.reset();
  }

  /** Where a player's view is from: their soldier, what they look at as a commander, or the teammate they watch without either. */
  viewpoint(playerId: number): Viewpoint {
    const p = this.players.get(playerId);
    // There may be nobody at all. The view goes anywhere, and the browser runs the AI of whoever is there.
    if (p && this.sandbox) return { ...(p.look ?? { x: 0, z: 0 }), yaw: 0, team: p.team, aiming: false, hosting: true };
    const mates = this.soldiers.filter((s) => s.team === p?.team && (!p?.commands || this.inSquad(p, s)) && s.life !== Life.Dead);
    const s = p && p.soldier !== null ? this.soldiers[p.soldier] : (mates[0] ?? this.soldiers[0]);
    const { x, z, yaw, buttons } = s.body;
    const hosting = this.soldiers.some((o) => o.controller === NOBODY && o.life === Life.Active && this.hosts[o.team] === playerId);
    if (p?.commands) return { ...this.lookOf(p, mates, { x, z }), yaw: 0, team: p.team, aiming: false, hosting };
    return { x, z, yaw, team: p?.team ?? null, aiming: has(buttons, Button.Aim) || this.arsenal.gunOf(s.id) !== null, hosting };
  }

  /** What a commander looks at, or the place closest to it that is still near soldiers of theirs. */
  private lookOf({ look }: Player, squad: Soldier[], usual: { x: number; z: number }): { x: number; z: number } {
    if (!look || squad.length === 0) return usual;
    const near = squad.map((s) => s.body).reduce((a, b) => (distance2d(b, look) < distance2d(a, look) ? b : a));
    const share = Math.min(1, COMMAND_REACH / Math.max(0.01, distance2d(near, look)));
    return { x: near.x + (look.x - near.x) * share, z: near.z + (look.z - near.z) * share };
  }

  /** Soldier and vehicle rows due for this player now, as JSON lists. Call it once per snapshot. */
  rowsDue(playerId: number, eye: Viewpoint): { s: string; v: string } {
    const { feeds } = this.players.get(playerId)!;
    const { soldiers, vehicles } = this.write(this.viewOf(playerId));
    return { s: feeds.soldiers.due(soldiers, eye, this.tick), v: feeds.vehicles.due(vehicles, eye, this.tick) };
  }

  /** Rows are the same for everyone with the same view, so they are written once per tick. */
  private write(view: Team | null): { soldiers: Subject[]; vehicles: Subject[] } {
    if (this.written?.tick !== this.tick) {
      const vehicles = this.fleet.rows().map((row) => ({
        id: row[0], team: null, x: row[2], z: row[4], text: rowText(row), urgent: `${row[11]},${row[12]}`, blank: false,
      }));
      this.written = { tick: this.tick, soldiers: new Map(), vehicles };
    }
    const { soldiers, vehicles } = this.written;
    let known = soldiers.get(view);
    if (!known) {
      known = this.rows(view).map((row) => ({
        id: row[0], team: this.soldiers[row[0]].team, x: row[1], z: row[3], text: rowText(row), urgent: `${row[7]},${row[10]},${row[21]},${row[25]}`, blank: row[21] === 0,
      }));
      soldiers.set(view, known);
    }
    return { soldiers: known, vehicles };
  }

  /** Every soldier, with enemies that `view` can't see blanked out. */
  rows(view: Team | null = null): SoldierRow[] {
    return this.soldiers.map((s) =>
      !s.gone && (view === null || s.team === view || s.life !== Life.Active || this.sightings.sees(view, s.id, this.tick))
        ? this.fullRow(s)
        : [s.id, 0, 0, 0, 0, 0, 0, s.life, 0, 0, s.controller, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    );
  }

  /** Enemies near a player but out of sight, as roughly as the threat ring shows them. */
  heardBy(playerId: number): HeardRow[] {
    const view = this.viewOf(playerId);
    const mine = this.players.get(playerId)?.soldier ?? null;
    if (view === null || mine === null) return [];
    const me = this.soldiers[mine].body;
    const out: HeardRow[] = [];
    for (const s of this.soldiers) {
      if (s.team === view || s.life !== Life.Active || this.sightings.sees(view, s.id, this.tick)) continue;
      const d = distance2d(s.body, me);
      if (d > HEARING || this.isHiding(s)) continue;
      const turn = Math.atan2(me.x - s.body.x, me.z - s.body.z) / (Math.PI / 4);
      out.push([(Math.round(turn) + 8) % 8, Math.ceil(d / 11) * 11]);
    }
    return out;
  }

  /** Crates, carried kits and guns, without giving away who in hiding mans or carries one. */
  arms(view: Team | null = null): ArmsState {
    return this.arsenal.state((id) => {
      const s = this.soldiers[id];
      return view !== null && s.team !== view && !this.sightings.sees(view, id, this.tick);
    });
  }

  private fullRow(s: Soldier): SoldierRow {
    return [
      s.id,
      round(s.body.x, 3),
      round(s.body.y, 3),
      round(s.body.z, 3),
      round(s.body.yaw, 3),
      round(s.body.pitch, 3),
      s.body.stance,
      s.life,
      s.body.buttons,
      Math.ceil(s.hp),
      s.controller,
      s.body.reloading > 0 ? 1 : 0,
      round(s.useProgress, 2),
      round(s.body.lean, 2),
      round(s.body.twist, 3),
      round(s.body.tilt, 3),
      round(s.body.stagger, 2),
      round(s.body.knock, 2),
      round(s.body.fall, 2),
      round(s.body.coverX, 2),
      round(s.body.coverZ, 2),
      1,
      s.body.dive,
      round(s.body.diveTime, 2),
      round(s.body.rise, 2),
      this.holds.row(s.id),
      injuries(s.body),
      s.body.grenades,
    ];
  }

  carState(playerId: number): VehicleState | null {
    const soldier = this.players.get(playerId)?.soldier ?? null;
    return soldier === null ? null : this.fleet.carOf(soldier);
  }

  /** Orders a player should know about: their squad's, and those of any side whose AI they run. */
  orderRows(playerId: number): OrderRow[] {
    const p = this.players.get(playerId);
    const out: OrderRow[] = [];
    for (const s of this.soldiers) {
      const { kind, by, x, y, z, yaw, on, seat, later, fast } = s.order;
      if (kind === "follow" && by === NOBODY) continue;
      if ((p && this.inSquad(p, s)) || playerId === this.hosts[s.team]) out.push([s.id, ORDERS.indexOf(kind), by, x, z, yaw, on, seat, y ?? null, later.map((l) => [l.x, l.y, l.z]), fast ? 1 : 0]);
    }
    return out;
  }

  /** Markers meant for this player, plus their own. */
  marksFor(playerId: number): Mark[] {
    const p = this.players.get(playerId);
    // On the ground, markers of the other squads in single player would only be in the way.
    const elsewhere = p && !p.commands ? this.ledBy(p) : [];
    const waiting = (id: number) => {
      const { controller, paused, underway, squad } = this.soldiers[id];
      if (squad !== undefined && elsewhere.includes(squad)) return false;
      return controller === NOBODY || (paused !== null && underway);
    };
    return this.marks
      .filter((m) => (m.by === playerId && (m.to.length === 0 || m.to.some(waiting))) || (p !== undefined && isFor(m, p) && this.showsPeople(m) && (m.all || m.person === p.soldier)))
      .map(({ id, by, to, person, x, y, z, yaw, station, order }) => ({
        id, by, to: person === null ? to.filter(waiting) : [person], x, y, z, via: viaOf(order), yaw, station, fast: order.fast === true,
      }));
  }

  /** Marked enemies a player should know about: their squad's, and those of any side whose AI they run. */
  targetRows(playerId: number): TargetRow[] {
    const p = this.players.get(playerId);
    const own = p && this.partyOf(p.team, p.squad);
    return this.targets.rows(({ team, squad }) => (own?.team === team && own.squad === squad) || this.hosts[team] === playerId);
  }

  ownState(playerId: number): OwnState | null {
    const p = this.players.get(playerId);
    if (!p || p.soldier === null) return null;
    return { ...this.soldiers[p.soldier].body, id: p.soldier, ack: p.ack };
  }
}

const rosterEntry = ({ id, team, role, outfit, name, squad, zone, radio, route, crew, wave, body }: Soldier): RosterEntry => ({
  id, team, role, outfit, name, squad, zone, radio, route, crew, wave,
  grenades: zone && body.grenades,
});

const sameOutfit = (a: Outfit, b: Outfit) => (Object.keys(a) as (keyof Outfit)[]).every((k) => a[k] === b[k]);

const rowText = (row: readonly unknown[]) => JSON.stringify(row).slice(0, -1);

/** The places an order passes before its last. */
function viaOf({ x, y, z, later }: Command): Vec3[] {
  return later.length === 0 ? [] : [{ x, y: y ?? 0, z }, ...later.slice(0, -1)];
}

const isFor = (m: PlacedMark, p: Player) => m.team === p.team && m.squad === p.squad;

const other = (team: Team): Team => (team === 0 ? 1 : 0);

const targetOf = (s: Soldier): Target => ({
  x: s.body.x,
  y: s.body.y,
  z: s.body.z,
  yaw: s.body.yaw,
  stance: s.body.stance,
  life: s.life,
  lean: s.body.lean,
  rise: s.body.rise,
  knock: s.body.knock,
  fall: s.body.fall,
  dive: s.body.dive,
  diveTime: s.body.diveTime,
});

const idleInput = (b: Body): Input => ({
  seq: 0,
  mx: 0,
  mz: 0,
  yaw: b.yaw,
  pitch: b.pitch,
  buttons: b.buttons & (Button.LeftShoulder | Button.Sidearm | Button.Cover | Button.Torch),
  stance: b.stance,
});

const tuple = (v: Vec3): [number, number, number] => [round(v.x, 2), round(v.y, 2), round(v.z, 2)];

const roundVec = (v: Vec3): Vec3 => ({ x: round(v.x, 2), y: round(v.y, 2), z: round(v.z, 2) });

function normalize(v: Vec3): Vec3 {
  const len = Math.hypot(v.x, v.y, v.z) || 1;
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}
