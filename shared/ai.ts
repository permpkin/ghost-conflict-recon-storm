import { ALERT } from "./awareness";
import { catches, COVER_LEAN, coverSpot, type CoverSolid, findFace, hasRoom, OVER_TOP, riseFor, solidsNear, STAND_TOP } from "./cover";
import { closeForWalkers, Driver, roadsOf } from "./driver";
import { Dive, type DiveKind } from "./dive";
import { BOARD_RANGE, poseOf, VehicleStatus } from "./fleet";
import { type Difficulty, HARDNESS } from "./difficulty";
import { FULL_WINDUP, GRENADE_BLAST, GRENADE_GRAVITY, THROW_LIFT, throwSpeed } from "./grenade";
import { HOLD, isBehind } from "./hold";
import { type Job, type JobKind, JOBS } from "./jobs";
import { type Emplacement, KIT_KINDS, KITS, lobAim, REACH } from "./kits";
import { PRIMARIES } from "./loadout";
import { type GameMap, hasLineOfSight, type Route, standingHeight } from "./map";
import { isDark } from "./sun";
import { aimAngles, angleDelta, clamp, distance2d, headingTo, lerp, type Vec3 } from "./math";
import { dropPassed, type Nav, navFor, type Point, type Waypoint } from "./nav";
import { type Command, endOf, followOrder } from "./orders";
import {
  type AiInput,
  type AlertRow,
  type GunRow,
  type GameEvent,
  type GrenadeRow,
  type JobRow,
  MOODS,
  type PostureRow,
  type OrderRow,
  type PlayerInfo,
  ORDERS,
  type RosterEntry,
  isTargetOf,
  TARGET_KINDS,
  type TargetRow,
  type SoldierRow,
  type Team,
  type VehicleRow,
} from "./protocol";
import { headingOf } from "./quat";
import { joinRoute, type Leg, nextLeg } from "./route";
import type { Area } from "./scenery";
import { isSilenced } from "./silencer";
import { type Puff, SMOKE, smokeBetween } from "./smoke";
import { foliageBetween, isHidden, standsOut, STEALTH, underTorch } from "./stealth";
import { bodyPoints, Button, eyeHeight, eyePosition, GUN_SIDE, type Input, Life, moveDirection, rayCapsule, rightOf, slotOf, SPEED, Stance, type StanceId } from "./soldier";
import { dutyOf, isOverturned, outline, type Pose, rayVehicle, roomFor, toWorld, type Turret, VEHICLE_KINDS, vehicleCover, type VehicleKind, VEHICLES } from "./vehicle";

/** The AI thinks ten times a second. The server repeats the last input in between. */
export const AI_INTERVAL = 0.1;

interface Unit extends RosterEntry {
  /** False for an enemy our side has lost sight of. The rest of the unit is blank then. */
  seen: boolean;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  stance: StanceId;
  life: number;
  hp: number;
  /** Player steering this soldier, or 0. */
  human: number;
  reloading: boolean;
  /** Grenades they have left. */
  carried: number;
  /** Holding the pistol. */
  sidearm: boolean;
  /** Their torch is on, or the lights of what they drive. */
  torch: boolean;
  lean: number;
  rise: number;
  /** Locked to cover. */
  covered: boolean;
  /** Direction to what they are locked to, growing to full length as they settle. */
  coverX: number;
  coverZ: number;
  knock: number;
  fall: number;
  /** Metres per second, smoothed over a few thoughts. */
  speed: number;
  dive: DiveKind;
  diveTime: number;
  /** Has a prisoner, or is one. */
  holding: boolean;
  held: boolean;
}

interface Car {
  id: number;
  kind: VehicleKind;
  pose: Pose;
  usable: boolean;
  seats: (number | null)[];
  /** Metres moved since the last thought. */
  moved: number;
  flat: boolean;
}

/** A gun somebody set up. */
interface Post extends Emplacement {
  id: number;
  gunner: number | null;
  rounds: number;
}

const NO_ORDER = followOrder(0);

/** A drive to a marker, by the squad's own AI. */
interface Trip {
  to: Command;
  route: Route;
  driver: Driver;
  /** Until then, wait for teammates on their way to a seat. */
  waitUntil: number;
}

/** A place in cover, and how to shoot from it: over the top, or round the left or right end. */
interface Nook extends Point {
  /** Unit direction into the cover. */
  nx: number;
  nz: number;
  peek: "over" | -1 | 1;
  /** High enough to stand behind. */
  tall: boolean;
}

interface Look {
  range: number;
  hidden: boolean;
}

interface Brain {
  path: Waypoint[];
  goal: Point | null;
  replanAt: number;
  target: number | null;
  /** Who the target was before losing sight of them. */
  lastTarget: number | null;
  /** How sure they are of having seen someone, up to 1, and who it is. */
  notice: number;
  suspect: number | null;
  /** Someone they were nearly sure of a moment ago. */
  glimpse: number | null;
  /** When the target was last in view. */
  seenAt: number;
  /** Whom they last had in their sights on command, and when. */
  contractOn: number | null;
  laidAt: number;
  spottedAt: number;
  /** Last known enemy position, and when it was known. Placed enemies get theirs from the server. */
  lead: Point | null;
  leadAt: number;
  /** How sure they are of what they know, from 0 to 1. Squads always are. */
  sure: number;
  /** Shot at since this time, without any idea where from. */
  confusedSince: number | null;
  /** How long they take to react to the target. */
  think: number;
  /** Go to the lead, rather than just watch that way. */
  chase: boolean;
  /** Busy with a radio call. */
  calling: boolean;
  /** The lead this soldier has reached and is searching around. */
  searching: Point | null;
  burstUntil: number;
  nextBurstAt: number;
  cover: Nook | null;
  /** In position at the cover spot. */
  settled: boolean;
  coverCheckAt: number;
  /** Cover to wait in while under orders, and what it was picked for. */
  rest: { key: string; until: number; nook: Nook | null } | null;
  /** The stance they had when they got the order they are under, which they keep on the way. */
  bearing: { key: string; stance: StanceId } | null;
  duckUntil: number;
  /** Closing the distance until this time. */
  pushUntil: number;
  wanderAt: number;
  lookYaw: number | null;
  /** Progress on the route, or null while off it. `done` is the far end of a one-way route. */
  leg: (Leg & { giveUpAt: number; pauseUntil: number }) | "done" | null;
  /** Direction last walked along the route, for joining it again. */
  wentBy: Leg | null;
  /** Last place on the route. Alerted soldiers don't stray far from it. */
  post: Point | null;
  /** Running at full speed since. */
  ranSince: number | null;
  /** Running for this cover, ending in a roll. */
  dash: Nook | null;
  dashUntil: number;
  /** Staying flat until this time. */
  proneUntil: number;
  /** Shot at from this way, and turned toward it until then. */
  alarmYaw: number;
  alarmUntil: number;
  /** Was shot at since they last knew of nobody. */
  underFire: boolean;
  /** Pistol in hand, and the earliest time to draw it again. */
  sidearm: boolean;
  nextDrawAt: number;
  wobble: number;
  /** Last press of the get in or out key, which needs a release in between. */
  rideAt: number;
  /** A driver waits for the rest of the crew until this time. */
  waitUntil: number;
  grenades: number;
  nextThrowAt: number;
  /** A throw being wound up. */
  throwing: { from: number; until: number; yaw: number; pitch: number } | null;
  /** Last time the gun they man had something to do, and the earliest time to man one again. */
  gunBusyAt: number;
  nextGunAt: number;
  /** Behind a gun at the last thought. */
  manning: boolean;
  /** On an errand at the last thought. */
  onErrand: boolean;
}

interface Skill {
  sight: number;
  reaction: number;
  /** Aim wobble in radians. */
  error: number;
  /** How quickly they notice someone. */
  alertness: number;
}

const SQUAD: Skill = { sight: 75, reaction: 0.45, error: 0.014, alertness: 3 };
const GARRISON: Skill = { sight: 62, reaction: 0.9, error: 0.037, alertness: 1 };
/** The first and the best enemies in wave mode. */
const RAW: Skill = { sight: 58, reaction: 1.6, error: 0.052, alertness: 0.9 };
const ELITE: Skill = { sight: 75, reaction: 0.45, error: 0.016, alertness: 2.5 };
/** How close to the marker a squad driver stops. */
const STOP_WITHIN = 2.5;
/** Wave crews drive up to this close to the squad, each vehicle to its own distance. */
const DROP_OFF = [20, 26, 32] as const;

const usualOf = ({ wave }: Pick<RosterEntry, "wave">, key: keyof Skill): number => (wave ? lerp(RAW[key], ELITE[key], wave.skill) : GARRISON[key]);
/** The one thing that doesn't depend on the difficulty. */
const sightOf = (u: Pick<RosterEntry, "zone" | "wave">): number => (u.zone ? usualOf(u, "sight") : SQUAD.sight);

/** Only placed enemies and waves depend on the difficulty. */
function skillOf(u: Unit, difficulty: Difficulty): Skill {
  if (!u.zone) return SQUAD;
  const usual = (key: keyof Skill) => usualOf(u, key);
  const { reaction, error, alertness } = HARDNESS[difficulty];
  return {
    sight: sightOf(u),
    reaction: usual("reaction") * reaction,
    error: usual("error") * error,
    alertness: usual("alertness") * alertness,
  };
}
/** How far to each side of straight ahead enemies see, in radians: usually, and while they know or suspect that someone is there. */
export const FIELD_OF_VIEW = { usual: 1.15, wary: 1.9 };
/**
 * Enemies only see at their best this many radians to each side of where they look. Further to the side they see this share as far,
 * and notice someone at this share of the pace. Once they know someone, they see them just as well anywhere.
 */
export const FOCUS = { side: 0.22, edge: { sight: 0.6, notice: 0.5 } };
/** What knowing or suspecting that someone is there adds to how far they see. */
const LOOKOUT = { unaware: 1, wary: 1.15, known: 1.25 };
/** Squads notice things straight ahead twice as fast as things further to the side than this. */
const AHEAD = 0.6;
/** Metres at which an enemy sees someone who stands out fully, in clear air and with nothing in between. */
export const enemySight = (map: GameMap, { zone, wave }: Pick<RosterEntry, "zone" | "wave">, posture: 0 | 1 | 2, mind: keyof typeof LOOKOUT): number =>
  sightOf({ zone, wave }) * SENSES[wave ? 1 : posture].sight * map.sight * LOOKOUT[mind];
/** Someone lost for a moment is recognised again at once. */
const RECOGNISE = 1.5;
/** Seconds after the last shots before a squad goes back to holding its fire for a crouching leader. */
const CALM_DOWN = 8;
/** Enemies this close are fair game even before anyone has fired. */
const FIRST_SHOT_RANGE = 25;
const HEARING = 48;
const PISTOL_RANGE = 14;
/** Cover further than this is worth sprinting for. The roll starts this far short of it. */
const DASH_RANGE = 5.5;
const ROLL_LENGTH = 3;
/** A soldier told to watch one way turns for shots passing this close, from enemies no further than this. */
const NEAR_MISS = 2.5;
const NEARBY = 40;
const LEAD_MEMORY = 14;
/** A shot passing this close to the middle of a teammate held as a shield isn't taken. */
const SPARE = 0.34;
/** Go round to someone's back at this distance, and creep up over the last few metres. */
const ROUND = { least: 7, most: 12 };
const CREEP_UP = 6;
/** Within this distance hurrying would give them away. */
const EARSHOT = 12;
/** Stoop on the way to an enemy to grab from here on. */
const STOOP = 30;
/** This close to a marker nobody hurries any more. */
const SLOW_DOWN = 3;
/** Close enough to a place in cover to lock on to it, and how far from a marker to look for one. */
const NOOK_REACH = 0.5;
const NOOK_SEARCH = 1.5;
/** How long to stay in cover, looking out now and then, after losing sight of the enemy. */
const COVER_PATIENCE = 6;
/** Placed enemies who come under fire run this far for cover, and those told of a fight elsewhere come this close by themselves. */
const COVER_REACH = 22;
const APPROACH = 25;
/** How sure they have to be of someone to go and look, once this little is left of it. */
const GLIMPSE = { sure: 0.55, gone: 0.35 };
/** How well enemies notice things while doing something else. A sleeper only wakes to noises, or to someone right in front of them. */
const NOTICE: Partial<Record<JobKind, number>> = { chat: 0.55, smoke: 0.65, relieve: 0.4, fetch: 0.7, doze: 0.05 };
/**
 * How far guards see, how quickly they notice someone and how long they take to react: at ease, wary once something happened,
 * and on alert. Share of the usual.
 */
const SENSES = [
  { sight: 0.72, notice: 0.55, reaction: 1.2 },
  { sight: 1, notice: 1, reaction: 1 },
  { sight: 1.15, notice: 1.8, reaction: 0.65 },
] as const;
/** Share of the usual walking speed: guards who are at ease, about 1 m/s, and anyone taking it slowly. */
const PACE = { atEase: 0.25, slow: 0.45 };
/** What even guards at ease don't dawdle over. */
const PRESSING: ReadonlySet<JobKind> = new Set(["inspect", "check", "drag", "drive"]);
/** Out in the open with a player further off than this, some lie down. Closer than `near` they stay on their feet. */
const LOW = { prone: 20, near: 7 };
/** Guards on alert keep watch from behind something this close to where they would stand. */
const WATCH_COVER = 6;
/** Someone who runs for help only stops to fight a player this close. */
const RUN_PAST = 9;
/** Only so many go to look where a noise came from. The others keep watch behind them, if they heard it within this distance. */
const CURIOUS = { go: 2, together: 25 };
/** Seconds between two looks over the shoulder on a walk, usually and after an alarm, and how long one takes. */
const BACKWARD = { every: 23, onEdge: 9, lasts: 1.4 };
/** They fire at where a shooter they can't see must be for this long. */
const SUPPRESS = 4;
/** Enemies this sure shoot at, and throw grenades to, a place where they see nobody. */
const FIRM = 0.45;
/** Without any idea of what is going on, they take this much longer to shoot at someone they see, and aim this much worse. */
const DOUBT = 1;
const UNSTEADY = 0.6;
/** Seconds that a shot out of nowhere has them frozen. */
const STARTLED = 0.8;
/** A shot counts as felt, rather than heard, this close to where it lands. */
const STRUCK = 1;
/** Told to kill someone, they aim at the head of a target this close who stands still, and at the chest otherwise. */
const HEADSHOT_RANGE = 28;
/** Silenced rounds take several hits to the chest, so with those they go for the head from further away. */
const SILENCED_HEADSHOT_RANGE = 45;
/** Share of the usual wobble that is left when they have had time to aim. */
const STEADY = 0.1;
/** Seconds they keep aiming on command after losing their shot. */
const PATIENCE = 1.5;
/** How far a teammate with a target lets the leader walk ahead before catching up. */
const TETHER = 14;
/** A teammate takes hold of a body this close. The server allows a little more. */
const HAUL_FROM = 1.2;
const FORMATION: readonly Point[] = [
  { x: -2.6, z: 2.4 },
  { x: 2.6, z: 2.8 },
  { x: 0.4, z: 5 },
  { x: -4.4, z: 5.2 },
];

const headOf = (u: Unit): Vec3 => bodyPoints(u).head;
const chestOf = (u: Unit): Vec3 => bodyPoints(u).chest;

/** Enemies who fight for a place of their own wait for orders to leave cover. Waves are on the attack anyway. */
const isPlaced = (u: Unit): boolean => u.zone !== undefined && !u.wave;

/** Runs in a host player's browser and produces inputs for soldiers without a human, on the sides it is asked to run. */
export class AiDirector {
  private readonly nav: Nav;
  private readonly brains = new Map<number, Brain>();
  private units: Unit[] = [];
  private given = new Map<number, Command>();
  /** What the server has enemies do, by soldier. */
  private jobs = new Map<number, Omit<Job, "until">>();
  /** Placed enemies who aren't at ease: 1 for wary, 2 for on alert. */
  private postures: ReadonlyMap<number, 1 | 2> = new Map();
  private cars: Car[] = [];
  private posts: Post[] = [];
  /** By vehicle id, for vehicles with an enemy crew. */
  private readonly drivers = new Map<number, Driver>();
  /** By vehicle id, for squad mates told to drive somewhere. */
  private readonly trips = new Map<number, Trip>();
  /** Same as `nav` with room for a vehicle. Built when somebody first drives. */
  private readonly driveNavs = new Map<number, Nav>();
  private grenades: readonly GrenadeRow[] = [];
  /** Last shot of each soldier, and last time each side was in a fight. */
  private readonly firedAt = new Map<number, number>();
  private foughtAt: [number, number] = [-Infinity, -Infinity];
  /** How visible each soldier is, worked out at most once per thought. */
  private readonly looks = new Map<number, Look>();
  private now = 0;
  /** Enemies a teammate is creeping up on, whom nobody should shoot. */
  private prey = new Set<number>();
  /** Marked enemies nobody should shoot before the go code, or for as long as they are only watched. */
  private spared = new Map<number, TargetRow[]>();
  /** Who each soldier is to kill, and whether the go code was given. */
  private contracts = new Map<number, { on: number; go: boolean }>();
  private plansLeft = 0;
  private commanders: readonly Pick<PlayerInfo, "team" | "leads">[] = [];
  private carCovers: CoverSolid[] | null = null;
  private readonly dark: boolean;
  private smoke: readonly Puff[] = [];

  constructor(
    private readonly map: GameMap,
    private readonly random: () => number = Math.random,
    private readonly difficulty: Difficulty = "normal",
  ) {
    this.nav = navFor(map, undefined, undefined, true);
    this.dark = isDark(map);
  }

  /** The way someone we steer is about to go, for showing. Empty when they stay where they are. */
  wayOf(id: number): readonly Point[] {
    const riding = this.cars.find((c) => c.seats[0] === id);
    if (riding) return (this.trips.get(riding.id)?.driver ?? this.drivers.get(riding.id))?.way ?? [];
    return this.brains.get(id)?.path ?? [];
  }

  reset(): void {
    this.brains.clear();
    this.firedAt.clear();
    this.foughtAt = [-Infinity, -Infinity];
    this.drivers.clear();
    this.trips.clear();
    this.units = [];
    this.cars = [];
    this.posts = [];
  }

  /** Something broke: paths may have opened, and cover there may be gone. */
  mapChanged(area: Area): void {
    this.nav.refresh(area);
    for (const nav of this.driveNavs.values()) nav.refresh(area);
    for (const b of this.brains.values()) {
      b.rest = null;
      const c = b.cover;
      if (!c || c.x < area.minX - 2 || c.x > area.maxX + 2 || c.z < area.minZ - 2 || c.z > area.maxZ + 2) continue;
      this.dropCover(b);
    }
  }

  private dropCover(b: Brain): void {
    b.cover = b.dash = null;
    b.coverCheckAt = 0;
  }

  /** Gunfire tells squads in earshot, or near the impact, roughly where the shooter is. */
  hear(events: readonly GameEvent[]): void {
    for (const e of events) {
      if (e.k !== "shot" && e.k !== "launch") continue;
      const from = e.k === "shot" ? { x: e.from[0], y: e.from[1], z: e.from[2] } : e.from;
      const impact = e.k === "shot" ? { x: e.to[0], z: e.to[2] } : from;
      const shooter = this.units[e.id];
      const team = shooter?.team;
      // A silenced shot has no flash, is only heard close by, and doesn't start a fight unless it is noticed.
      const quiet = e.k === "shot" ? e.quiet : undefined;
      const hearing = quiet ?? HEARING;
      const beside = quiet === undefined ? 7 : STRUCK;
      if (quiet === undefined) {
        this.firedAt.set(e.id, this.now);
        if (shooter?.human) this.foughtAt[shooter.team] = this.now;
      }
      const near = this.units.some((u) => u.team !== team && (distance2d(u, from) < hearing || distance2d(u, impact) < beside));
      if (shooter && near) this.foughtAt[shooter.team === 0 ? 1 : 0] = this.now;
      const shotAt = this.units.filter(
        (u) => u.team !== team && ((distance2d(u, from) < Math.min(NEARBY, hearing) && passes(from, impact, u) < NEAR_MISS) || (isPlaced(u) && distance2d(u, impact) <= (quiet === undefined ? ALERT.nearMiss : STRUCK))),
      );
      for (const u of shotAt) {
        const brain = this.brains.get(u.id);
        if (brain) Object.assign(brain, { alarmYaw: headingTo(u, from), alarmUntil: this.now + 5, underFire: true });
      }
      for (const u of this.units) {
        const brain = this.brains.get(u.id);
        if (!brain || u.zone || u.team === team) continue;
        const range = distance2d(u, from);
        if (range > hearing && distance2d(u, impact) > beside) continue;
        const blur = range * 0.15;
        this.setLead(brain, {
          x: from.x + (this.random() - 0.5) * blur,
          y: from.y,
          z: from.z + (this.random() - 0.5) * blur,
        });
      }
    }
  }

  think(
    dt: number,
    roster: readonly RosterEntry[],
    rows: readonly SoldierRow[],
    orders: readonly OrderRow[],
    vehicles: readonly VehicleRow[] = [],
    grenades: readonly GrenadeRow[] = [],
    teams: readonly Team[] = [0, 1],
    alerts: readonly AlertRow[] = [],
    arms: readonly GunRow[] = [],
    players: readonly Pick<PlayerInfo, "team" | "leads">[] = [],
    smoke: readonly Puff[] = [],
    jobs: readonly JobRow[] = [],
    postures: readonly PostureRow[] = [],
    targets: readonly TargetRow[] = [],
  ): AiInput[] {
    this.postures = new Map(postures);
    this.takeTargets(targets);
    this.smoke = smoke;
    this.jobs = new Map(jobs.map(([id, kind, stage, x, z, y, other]) => [id, { kind: JOBS[kind], stage, x, y: y ?? undefined, z, other }]));
    this.commanders = players;
    this.now += dt;
    this.plansLeft = 3 + Math.floor(rows.length / 16);
    this.looks.clear();
    const before = this.units;
    this.units = rows.map((r) => ({
      ...roster[r[0]],
      x: r[1],
      y: r[2],
      z: r[3],
      yaw: r[4],
      pitch: r[5],
      stance: r[6],
      life: r[7],
      hp: r[9],
      human: r[10],
      reloading: r[11] === 1,
      carried: r[27],
      sidearm: slotOf(r[8]) === 1,
      torch: (r[8] & Button.Torch) !== 0,
      lean: r[13],
      rise: r[24],
      covered: (r[8] & Button.Cover) !== 0,
      coverX: r[19],
      coverZ: r[20],
      knock: r[17],
      fall: r[18],
      dive: r[22],
      diveTime: r[23],
      seen: r[21] === 1,
      holding: r[25] > 0,
      held: r[25] < 0,
      speed: paceOf(before[r[0]], r, dt),
    }));
    this.posts = arms.map(([id, kind, x, y, z, yaw, , , , rounds, gunner]) => ({ id, kind: KIT_KINDS[kind], x, y, z, yaw, rounds, gunner }));
    this.trackCars(vehicles);
    this.carCovers = null;
    this.grenades = grenades;
    this.given = new Map(orders.map(([id, kind, by, x, z, yaw, on, seat, y, later, fast]) => [id, {
      kind: ORDERS[kind], by, x, y: y ?? undefined, z, on, seat, fast: fast === 1,
      // What to watch is for the last place. The ones before are only passed.
      yaw: later.length > 0 ? null : yaw,
      later: later.map(([lx, ly, lz]) => ({ x: lx, y: ly, z: lz })),
    }]));
    this.prey = new Set([...this.given.values()].flatMap((o) => (o.kind === "grab" && o.on !== null ? [o.on] : [])));
    const known = new Map(alerts.map((a) => [a[0], a]));
    const out: AiInput[] = [];
    for (const u of this.units) {
      if (u.human || u.life !== Life.Active || u.held || !teams.includes(u.team)) {
        this.brains.delete(u.id);
        continue;
      }
      const b = this.brainOf(u);
      if (u.zone) this.recall(b, known.get(u.id), u.wave !== undefined);
      if (b.cover && !this.stillStands(u, b.cover)) this.dropCover(b);
      const order = this.given.get(u.id) ?? NO_ORDER;
      this.noteBearing(u, b, order);
      const input = this.control(u, order);
      if (goesOver(u, b, input)) input.buttons |= Button.Vault;
      this.pickGun(u, b);
      // Putting it away would let the prisoner go.
      if (b.sidearm || u.holding) input.buttons |= Button.Sidearm;
      if (this.wantsTorch(u, b)) input.buttons |= Button.Torch;
      b.ranSince = input.buttons & Button.Sprint ? (b.ranSince ?? this.now) : null;
      const glimpse = this.glimpseOf(u, b);
      out.push(glimpse === null ? { id: u.id, input, sees: b.seenAt === this.now ? b.target : null } : { id: u.id, input, sees: glimpse, unsure: true });
    }
    return out;
  }

  /** Whom a placed enemy nearly recognised and then lost sight of, once. That is worth a look. */
  private glimpseOf(u: Unit, b: Brain): number | null {
    if (!isPlaced(u) || b.lead || b.confusedSince !== null || b.target !== null) b.glimpse = null;
    else if (b.suspect !== null && b.notice > GLIMPSE.sure) b.glimpse = b.suspect;
    else if (b.glimpse !== null && b.suspect === null && b.notice < GLIMPSE.gone) {
      const who = b.glimpse;
      b.glimpse = null;
      return who;
    }
    return null;
  }

  private takeTargets(rows: readonly TargetRow[]): void {
    this.spared = new Map();
    this.contracts = new Map();
    for (const row of rows) {
      const [on, kind, , , , , , , , , go, to] = row;
      if (TARGET_KINDS[kind] === "spotted") continue;
      if (!go) this.spared.set(on, [...(this.spared.get(on) ?? []), row]);
      if (TARGET_KINDS[kind] !== "kill") continue;
      // One after another, but those with the go code first.
      for (const id of to) if (!this.contracts.has(id) || (go && !this.contracts.get(id)!.go)) this.contracts.set(id, { on, go: go === 1 });
    }
  }

  /** Whether a side is in the middle of a fight. */
  private isFighting(team: Team): boolean {
    return this.now - this.foughtAt[team] < CALM_DOWN;
  }

  /** Whether this soldier's squad has marked an enemy whom they are to leave alone for now. A fight ends that. */
  private spares(u: Unit, o: Unit): boolean {
    return this.spared.size > 0 && !this.isFighting(u.team) && (this.spared.get(o.id)?.some((row) => isTargetOf(row, u)) ?? false);
  }

  /** Some guards patrol the dark with a torch, and all of them search with one. Squad mates do as their leader does. */
  private wantsTorch(u: Unit, b: Brain): boolean {
    if (!this.dark) return false;
    if (u.squad !== undefined) return this.leaderOf(u, 0)?.torch ?? false;
    return u.id % 3 === 0 || (b.lead !== null && b.chase) || this.cars.some((c) => c.seats[0] === u.id);
  }

  private trackCars(rows: readonly VehicleRow[]): void {
    this.cars = rows.map((r) => {
      const pose = poseOf(r);
      const before = this.cars.find((c) => c.id === r[0]);
      return {
        id: r[0],
        kind: VEHICLE_KINDS[r[1]],
        pose,
        usable: r[11] === VehicleStatus.Fine,
        seats: r[12],
        moved: before ? distance2d(before.pose, pose) : 0,
        flat: r[13] !== 0,
      };
    });
    // A new vehicle in the same place gets a new driver.
    for (const r of rows) if (r[11] === VehicleStatus.Gone) this.drivers.delete(r[0]);
    closeForWalkers(this.nav, this.cars.filter((c) => c.moved < 0.1), this.posts);
  }

  private brainOf(u: Unit): Brain {
    let b = this.brains.get(u.id);
    if (!b) {
      b = {
        path: [],
        goal: null,
        replanAt: 0,
        target: null,
        lastTarget: null,
        notice: 0,
        suspect: null,
        glimpse: null,
        seenAt: -Infinity,
        contractOn: null,
        laidAt: 0,
        spottedAt: 0,
        lead: null,
        leadAt: -Infinity,
        sure: u.zone && !u.wave ? 0 : 1,
        confusedSince: null,
        think: 0,
        chase: false,
        calling: false,
        searching: null,
        burstUntil: 0,
        nextBurstAt: 0,
        cover: null,
        settled: false,
        coverCheckAt: 0,
        rest: null,
        bearing: null,
        duckUntil: 0,
        pushUntil: 0,
        wanderAt: this.now + this.random() * 6,
        lookYaw: null,
        leg: null,
        wentBy: null,
        post: null,
        ranSince: null,
        dash: null,
        dashUntil: 0,
        proneUntil: 0,
        alarmYaw: 0,
        alarmUntil: 0,
        underFire: false,
        sidearm: false,
        nextDrawAt: 0,
        wobble: this.random() * 100,
        rideAt: -Infinity,
        waitUntil: 0,
        grenades: u.grenades ?? 2,
        nextThrowAt: this.now + 4 + this.random() * 8,
        throwing: null,
        gunBusyAt: 0,
        nextGunAt: 0,
        manning: false,
        onErrand: false,
      };
      this.brains.set(u.id, b);
    }
    return b;
  }

  private setLead(b: Brain, at: Point): void {
    b.lead = at;
    b.leadAt = this.now;
  }

  /** Take over what the server remembers for a placed enemy. Without a row they have given up. */
  private recall(b: Brain, row: AlertRow | undefined, wave: boolean): void {
    if (row) {
      const [, x, z, age, mood, call, y, sure] = row;
      b.sure = sure;
      if (MOODS[mood] === "confused") {
        b.confusedSince ??= this.now;
        b.lead = null;
        return;
      }
      b.confusedSince = null;
      b.lead = { x, y: y ?? undefined, z };
      b.leadAt = this.now - age;
      b.chase = MOODS[mood] !== "curious";
      b.calling = call !== null;
    } else if (b.lead || b.confusedSince !== null) {
      b.lead = b.confusedSince = null;
      if (!wave) b.sure = 0;
      b.calling = false;
      b.underFire = false;
      b.searching = null;
      b.goal = null;
      b.path = [];
      b.wanderAt = this.now + 1 + this.random() * 2;
    }
  }

  /** Remember the stance someone is in when an order comes. Fighting on the way may change it for a while. */
  private noteBearing(u: Unit, b: Brain, order: Command): void {
    const end = order.kind === "hold" ? null : endOf(order);
    const key = order.kind === "follow" ? null : `${order.kind} ${order.on} ${end?.x} ${end?.z}`;
    if (key === null) b.bearing = null;
    else if (b.bearing?.key !== key) {
      // Seats and mounted guns decide how people sit at them, which says nothing about how to walk away.
      const seated = this.cars.some((c) => c.seats.includes(u.id)) || this.posts.some((p) => p.gunner === u.id);
      b.bearing = { key, stance: seated ? Stance.Stand : u.stance };
    }
  }

  /** The stance to keep under orders, or lower than standing when there is reason to be careful. */
  private bearingOf(b: Brain, careful: boolean): StanceId {
    const stance = b.bearing?.stance ?? Stance.Stand;
    return careful && stance === Stance.Stand ? Stance.Crouch : stance;
  }

  /** How to go where an order leads: in the same stance as before, and faster only when told to hurry. */
  private march(u: Unit, b: Brain, order: Command, gap: number): { sprint: boolean; stance: StanceId } {
    return { sprint: order.fast === true && (gap > SLOW_DOWN || order.later.length > 0), stance: this.bearingOf(b, this.isQuiet(u, order)) };
  }

  private control(u: Unit, order: Command): Input {
    const b = this.brainOf(u);
    const skill = skillOf(u, this.difficulty);
    // Nobody sees or shoots much while flat on the ground.
    if (u.knock > 0) return input(STILL, u.yaw, 0, Stance.Stand, 0);
    if (u.holding) return this.escort(u, b, skill, order);
    const car = this.cars.find((c) => c.seats.includes(u.id));
    if (car) {
      b.throwing = null;
      const job = this.jobs.get(u.id);
      if ((job?.kind === "drive" || job?.kind === "flank") && job.other === car.id) return this.rideOn(u, b, car, job, skill);
      return u.crew === car.id ? this.crewAboard(u, b, car) : this.rideAlong(u, b, car, skill, order);
    }
    if (u.dive !== Dive.None) {
      // Nothing to do but land, ready to face the enemy.
      const yaw = b.lead ? headingTo(u, b.lead) : u.yaw;
      const stance = u.dive === Dive.Slide ? Stance.Prone : u.dive === Dive.Roll ? Stance.Crouch : Stance.Stand;
      return input(STILL, yaw, 0, stance, 0);
    }
    const escape = this.flee(u, b);
    const manned = this.posts.find((p) => p.gunner === u.id);
    // Told to follow, so don't go straight back.
    if (b.manning && !manned && !u.zone && order.kind === "follow") b.nextGunAt = this.now + 8;
    b.manning = manned !== undefined;
    if (manned) return escape ? this.quitGun(u, b, manned) : this.manGun(u, b, manned, skill, order);
    if (escape) {
      b.throwing = null;
      return escape;
    }
    if (b.throwing) {
      const { from, until, yaw, pitch } = b.throwing;
      if (this.now < until) return input(STILL, yaw, pitch, Stance.Stand, this.now >= from ? Button.Throw : 0);
      b.throwing = null;
      return input(STILL, yaw, pitch, Stance.Stand, 0);
    }
    const contract = this.contracts.get(u.id);
    const act = contract && this.carryOut(u, b, contract, skill, order);
    if (act) return act;
    const prey = order.kind === "grab" ? this.units[order.on!] : undefined;
    if (prey?.seen && prey.life === Life.Active) return this.stalk(u, b, prey, order);
    const lift = order.kind === "ride" ? this.cars.find((c) => c.id === order.on && c.usable) : order.kind === "follow" ? this.findLift(u) : null;
    if (lift) return this.climbIn(u, b, lift, order.kind === "ride" ? this.march(u, b, order, distance2d(u, lift.pose)) : { sprint: true });
    const station = order.kind === "man" ? this.posts.find((p) => p.id === order.on && p.gunner === null) : undefined;
    if (station) return this.goToPost(u, b, station, order);
    const low = this.isQuiet(u, order);
    const post = order.kind === "go" && order.yaw !== null ? this.postOf(u, order) : null;
    if (post && distance2d(u, post) < 3) {
      const gun = low ? null : this.findPost(u, b, null, order);
      return gun ? this.goToPost(u, b, gun, order) : this.watch(u, b, skill, order, post);
    }
    const enemy = this.spot(u, b, skill);
    const task = this.jobs.get(u.id);
    if ((task?.kind === "run" || task?.kind === "flank") && !(enemy && distance2d(u, enemy) < RUN_PAST)) {
      this.dropCover(b);
      return this.advance(u, b, task, { sprint: true });
    }
    if (b.dash) return this.dashOn(u, b, b.dash);
    const mark = enemy ?? b.lead;
    const quiet = low || (enemy !== null && this.waitsForLeader(u, enemy, order));
    const gun = low || order.kind === "hide" || b.confusedSince !== null ? null : this.findPost(u, b, enemy, order);
    if (gun) return this.goToPost(u, b, gun, order);
    if (mark && !quiet && (enemy || b.sure >= FIRM) && b.nextThrowAt < this.now && this.windUp(u, b, mark)) {
      return input(STILL, b.throwing!.yaw, b.throwing!.pitch, Stance.Stand, 0);
    }
    if (enemy && !quiet) return this.fight(u, b, enemy, skill, order);
    if (b.confusedSince !== null) return this.lookAbout(u, b, this.now - b.confusedSince);
    const dead = order.kind === "hide" ? this.units[order.on!] : undefined;
    if (dead?.life === Life.Dead && !this.pickPatient(u, 12)) return this.hideBody(u, b, dead, order);
    if (b.lead && b.chase && isPlaced(u)) return this.awaitOrders(u, b, b.lead, skill);
    if (b.cover && b.lead && shields(b.cover, b.lead) && this.now - b.leadAt < COVER_PATIENCE && distance2d(u, b.cover) < 1) {
      const stale = this.now - b.leadAt > 2 && this.shouldPush(u, b, distance2d(u, b.lead), order);
      if (!stale) return this.waitInCover(u, b, b.cover, b.lead);
      b.pushUntil = this.now + 3;
    }
    // The next enemy may come from anywhere, so look for new cover then.
    this.dropCover(b);
    if (!u.zone && b.lead && this.now - b.leadAt > LEAD_MEMORY) b.lead = null;
    return u.zone ? this.patrol(u, b) : this.support(u, b, order);
  }

  /**
   * Stay at the marker looking the way the player chose. Enemies elsewhere are left alone until one nearby shoots
   * at this soldier. Once that stops, go back to watching.
   */
  private watch(u: Unit, b: Brain, skill: Skill, order: Command, post: Point): Input {
    const alarmed = this.now < b.alarmUntil;
    const yaw = alarmed ? b.alarmYaw : order.yaw!;
    b.cover = b.dash = null;
    b.settled = false;
    b.pushUntil = 0;
    // Take the last steps carefully, already looking the right way. After that only move when pushed off the spot.
    const nook = this.restNook(u, b, order, order, order.yaw);
    const spot = nook ?? post;
    const closing = distance2d(u, spot) > (nook ? NOOK_REACH : b.goal ? 0.3 : 0.9);
    if (!closing) {
      b.path = [];
      b.goal = null;
    }
    const step = (facing: number) => (closing ? this.moveTo(u, b, spot, facing) : STILL);
    // Look over low cover rather than at it.
    const seesPast = (y: number) =>
      hasLineOfSight(this.map, { x: u.x, y: u.y + y, z: u.z }, { x: u.x - Math.sin(yaw) * 4, y: u.y + y, z: u.z - Math.cos(yaw) * 4 });
    const careful = alarmed || b.lead !== null || this.isQuiet(u, order);
    const kept = this.bearingOf(b, !closing && (careful || nook !== null));
    const over = kept === Stance.Prone && (nook || !seesPast(0.36)) ? Stance.Crouch : kept;
    const stance = closing ? kept : over === Stance.Crouch && !seesPast(1.05) && seesPast(1.6) ? Stance.Stand : over;
    const enemy = this.spot(u, b, skill, yaw);
    if (enemy && !this.isQuiet(u, order)) {
      if (alarmed) b.alarmUntil = Math.max(b.alarmUntil, this.now + 2);
      b.coverCheckAt = Infinity;
      const act = this.fight(u, b, enemy, skill, order);
      b.coverCheckAt = this.now;
      if (nook && !closing) return this.tuckIn(u, act, nook, this.ducks(u, b));
      return { ...act, ...step(act.yaw), stance };
    }
    // Look out over the cover until somebody shoots back.
    if (nook && !closing) return this.tuckIn(u, input(STILL, yaw, 0, stance, Button.Aim), nook, u.reloading || (alarmed && this.lookingDown(b)));
    return input(step(yaw), yaw, 0, stance, Button.Aim);
  }

  /** Has been sprinting long enough to dive. */
  private running(b: Brain): boolean {
    return b.ranSince !== null && this.now - b.ranSince > 0.5;
  }

  /** Sprint to cover and roll in behind it. */
  private dashOn(u: Unit, b: Brain, cover: Nook): Input {
    const gap = distance2d(u, cover);
    const rolling = gap < ROLL_LENGTH && this.running(b);
    if (rolling || gap < 1 || this.now > b.dashUntil) {
      b.dash = null;
      return input(rolling ? { mx: 0, mz: 1 } : STILL, headingTo(u, cover), 0, Stance.Crouch, 0);
    }
    return this.advance(u, b, cover, { sprint: true });
  }

  // -- Marked targets ----------------------------------------------------------

  /**
   * Aim at the enemy this soldier is to kill, and shoot once the go code came. Until then they keep to their orders when those
   * take them elsewhere, or when nothing can be hit from here. After it they go and find a clear shot. Null leaves them to it.
   */
  private carryOut(u: Unit, b: Brain, { on, go }: { on: number; go: boolean }, skill: Skill, order: Command): Input | null {
    const enemy = this.units[on];
    if (!enemy?.seen || enemy.life !== Life.Active || enemy.held) return null;
    const fighting = this.isFighting(u.team);
    if (!go && (fighting || this.isWantedElsewhere(u, b, order))) return null;
    const shot = this.clearShot(u, enemy, skill);
    if (!shot) {
      // Someone who walks behind a bush comes out again, so don't lower the gun at once.
      if (b.contractOn === on && this.now - b.laidAt < PATIENCE) {
        const { yaw, pitch } = aimAngles({ x: u.x, y: u.y + eyeHeight(u.stance) - 0.12, z: u.z }, chestOf(enemy));
        return input(STILL, yaw, pitch, u.stance, Button.Aim);
      }
      if (!go || fighting) return null;
      this.dropCover(b);
      return this.advance(u, b, enemy, { stance: this.isQuiet(u, order) ? Stance.Crouch : Stance.Stand });
    }
    this.dropCover(b);
    b.path = [];
    b.goal = null;
    if (b.target !== on) b.spottedAt = this.now;
    b.think = skill.reaction;
    b.target = b.lastTarget = b.contractOn = on;
    b.seenAt = b.laidAt = this.now;
    this.setLead(b, { x: enemy.x, z: enemy.z });
    // From where the gun is, because a head is no wider than its distance from the eye.
    const side = rightOf(headingTo(u, shot.at));
    const aim = aimAngles({ x: shot.from.x + side.x * GUN_SIDE, y: shot.from.y, z: shot.from.z + side.z * GUN_SIDE }, shot.at);
    const wobble = skill.error * STEADY;
    const yaw = aim.yaw + Math.sin(this.now * 2.3 + b.wobble) * wobble;
    const pitch = aim.pitch + Math.sin(this.now * 3.1 + b.wobble * 2) * wobble;
    this.pace(u, b, distance2d(u, enemy));
    const laid = Math.abs(angleDelta(u.yaw, yaw)) < 0.02 && Math.abs(u.pitch - pitch) < 0.02 && u.stance === shot.stance;
    const fire = go && laid && !u.reloading && this.now < b.burstUntil;
    return input(STILL, yaw, pitch, shot.stance, Button.Aim | (fire ? Button.Fire : 0));
  }

  /** On the way somewhere, or falling behind. */
  private isWantedElsewhere(u: Unit, b: Brain, order: Command): boolean {
    if (order.kind === "go") return order.later.length > 0 || distance2d(u, this.stationOf(u, b, order)) > 2;
    if (order.kind !== "follow") return order.kind !== "hold";
    const leader = this.leaderOf(u, order.by);
    return leader !== undefined && distance2d(u, leader) > TETHER;
  }

  /** How to stand, and where to aim, to hit an enemy from right here. */
  private clearShot(u: Unit, enemy: Unit, skill: Skill): { stance: StanceId; from: Vec3; at: Vec3 } | null {
    if (distance2d(u, enemy) > skill.sight * this.map.sight * 1.4) return null;
    const still = enemy.speed < 0.3 && distance2d(u, enemy) < (isSilenced(u.outfit) ? SILENCED_HEADSHOT_RANGE : HEADSHOT_RANGE);
    for (const stance of new Set([u.stance, Stance.Crouch, Stance.Stand])) {
      const from = { x: u.x, y: u.y + eyeHeight(stance) - 0.12, z: u.z };
      for (const at of still ? [headOf(enemy), chestOf(enemy)] : [chestOf(enemy)]) {
        if (this.sees(u, enemy, from, at) && smokeBetween(this.smoke, from, at) < SMOKE.opaque && !this.wouldHitHeld(u, from, enemy)) return { stance, from, at };
      }
    }
    return null;
  }

  // -- Holds -----------------------------------------------------------------

  /** Creep up on an enemy from behind, going round them first when they look this way. */
  private stalk(u: Unit, b: Brain, prey: Unit, order: Command): Input {
    this.dropCover(b);
    if (isBehind(this.map, u, prey)) return input(STILL, headingTo(u, prey), 0, Stance.Stand, this.pressRide(b));
    const d = distance2d(u, prey);
    const bearing = headingTo(prey, u);
    const off = angleDelta(prey.yaw, bearing);
    const from = (yaw: number, gap: number): Point => ({ x: prey.x - Math.sin(yaw) * gap, y: prey.y, z: prey.z - Math.cos(yaw) * gap });
    const behind = Math.abs(off) > HOLD.behind + 0.15;
    if (behind && d < 3) return input(this.moveTo(u, b, from(prey.yaw + Math.PI, 0.6), headingTo(u, prey)), headingTo(u, prey), 0, Stance.Crouch, 0);
    const goal = behind ? from(prey.yaw + Math.PI, 1) : from(bearing + (off < 0 ? -0.9 : 0.9), clamp(d, ROUND.least, ROUND.most));
    return this.advance(u, b, this.nav.nearestOpen(goal, 3) ?? goal, { slow: behind && d < CREEP_UP && prey.speed < 0.5, sprint: order.fast === true && d > EARSHOT, stance: d < STOOP ? Stance.Crouch : this.bearingOf(b, false) });
  }

  /** With a prisoner: go where told, and shoot past them at whoever turns up. */
  private escort(u: Unit, b: Brain, skill: Skill, order: Command): Input {
    b.throwing = b.dash = null;
    this.dropCover(b);
    const enemy = this.spot(u, b, skill);
    if (enemy && !this.isQuiet(u, order) && !this.waitsForLeader(u, enemy, order)) {
      const head = headOf(u);
      const aim = this.aimAt(b, skill, { ...head, y: head.y - 0.12 }, enemy);
      this.pace(u, b, distance2d(u, enemy));
      return input(STILL, aim.yaw, aim.pitch, Stance.Stand, Button.Aim | (this.fires(u, b, aim.yaw) ? Button.Fire : 0));
    }
    if (!u.zone && b.lead && this.now - b.leadAt > LEAD_MEMORY) b.lead = null;
    const act = this.support(u, b, order);
    return { ...act, stance: Stance.Stand, buttons: act.buttons & Button.Aim };
  }

  /** Whether a teammate held as a shield is in the way of a shot. */
  private wouldHitHeld(u: Unit, from: Vec3, enemy: Unit): boolean {
    const to = chestOf(enemy);
    const len = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z) || 1e-6;
    const dir = { x: (to.x - from.x) / len, y: (to.y - from.y) / len, z: (to.z - from.z) / len };
    return this.units.some((o) => {
      if (!o.held || o.team !== u.team) return false;
      const { head, feet } = bodyPoints(o);
      return rayCapsule(from, dir, head, feet, SPARE) < len;
    });
  }

  /** Work round an enemy who hides behind a teammate, without shooting. */
  private flank(u: Unit, b: Brain, enemy: Unit, aim: { yaw: number; pitch: number }): Input {
    this.dropCover(b);
    const way = headingTo(enemy, u) + (u.id % 2 === 0 ? 0.6 : -0.6);
    const gap = clamp(distance2d(u, enemy), 6, 16);
    const goal = { x: enemy.x - Math.sin(way) * gap, y: enemy.y, z: enemy.z - Math.cos(way) * gap };
    return input(this.moveTo(u, b, this.nav.nearestOpen(goal, 3) ?? goal, aim.yaw), aim.yaw, aim.pitch, Stance.Stand, 0);
  }

  // -- Vehicles --------------------------------------------------------------

  private hasPlayer(car: Car, team: number): boolean {
    return car.seats.some((id) => id !== null && this.units[id].human && this.units[id].team === team);
  }

  /** A teammate's vehicle with a seat to spare for this soldier. */
  private findLift(u: Unit): Car | null {
    if (u.zone) return null;
    let best: Car | null = null;
    let bestD = 40;
    for (const c of this.cars) {
      const d = distance2d(u, c.pose);
      if (!c.usable || d >= bestD || !this.hasPlayer(c, u.team)) continue;
      const free = c.seats.filter((id, i) => id === null && i > 0).length;
      const ahead = this.units.filter(
        (o) =>
          o !== u &&
          o.team === u.team &&
          !o.human &&
          o.life === Life.Active &&
          !this.cars.some((k) => k.seats.includes(o.id)) &&
          distance2d(o, c.pose) < d,
      ).length;
      if (ahead >= free) continue;
      best = c;
      bestD = d;
    }
    return best;
  }

  private climbIn(u: Unit, b: Brain, car: Car, how: { sprint?: boolean; stance?: StanceId }): Input {
    if (outline(car.pose, car.kind, u.x, u.z).gap < BOARD_RANGE - 0.2) {
      return input(STILL, headingTo(u, car.pose), 0, how.stance ?? Stance.Stand, this.pressRide(b));
    }
    return this.advance(u, b, car.pose, how);
  }

  private pressRide(b: Brain, button: number = Button.Ride): number {
    if (this.now - b.rideAt < 0.55) return 0;
    b.rideAt = this.now;
    return button;
  }

  private routeOf(u: Unit): Route | null {
    return u.route === undefined ? null : this.map.routes[u.route];
  }

  /** The vehicle this enemy should get back into, if it is still theirs and has somewhere to go. */
  private ownCar(u: Unit): Car | null {
    const car = this.cars.find((c) => c.id === u.crew);
    if (!car?.usable || distance2d(u, car.pose) > 60 || this.drivers.get(car.id)?.finished) return null;
    const theirs = car.seats.every((id) => id === null || this.units[id].team === u.team);
    return theirs && car.seats.includes(null) ? car : null;
  }

  /** Enemies who came with this vehicle: drive the route, and get out to deal with any trouble. */
  private crewAboard(u: Unit, b: Brain, car: Car): Input {
    b.path = [];
    b.goal = null;
    b.leg = null;
    b.cover = null;
    b.coverCheckAt = this.now + 1;
    const skill = skillOf(u, this.difficulty);
    const enemy = this.spot(u, b, skill);
    let driver = this.drivers.get(car.id);
    if (!driver) this.drivers.set(car.id, (driver = new Driver(car.kind, this.roads(car.kind))));

    // A wave comes to fight, so its crews only get out once they are close.
    const near = (p: Point) => distance2d(p, car.pose) < DROP_OFF[car.id % DROP_OFF.length];
    const alarmed = u.wave ? (b.lead !== null && near(b.lead)) || this.units.some((o) => o.team !== u.team && o.seen && near(o)) : car.seats.some((id) => {
      const mate = id === null ? undefined : this.brains.get(id);
      if (!mate) return false;
      // Noise far away isn't worth stopping for.
      return mate.target !== null || mate.confusedSince !== null || (mate.lead !== null && (mate.chase || distance2d(mate.lead, car.pose) < 30));
    });
    const yaw = headingOf(car.pose.q);
    const seat = car.seats.indexOf(u.id);
    // The crew of a turret fights from inside, and only those in the back get out.
    const { turret } = VEHICLES[car.kind];
    const armed = turret !== null && car.seats[turret.seat] !== null;
    const trouble = alarmed || driver.finished;
    if (!car.usable || isOverturned(car.pose) || (trouble && !(armed && seat <= turret.seat))) {
      driver.pause();
      b.post = { x: u.x, z: u.z };
      if (car.moved < 0.15) return input(STILL, u.yaw, 0, Stance.Crouch, this.pressRide(b));
      if (seat === 0) return input(STILL, yaw, 0, Stance.Crouch, Button.Handbrake);
      return enemy ? { ...this.fight(u, b, enemy, skill, NO_ORDER), mx: 0, mz: 0 } : input(STILL, u.yaw, 0, Stance.Crouch, 0);
    }
    if (turret && seat === turret.seat) return this.layTurret(u, b, car, turret, enemy, skill);
    if (seat !== 0) {
      if (u.wave && enemy) return { ...this.fight(u, b, enemy, skill, NO_ORDER), mx: 0, mz: 0 };
      const takes = car.seats[0] === null && car.seats.find((id) => id !== null) === u.id;
      return input(STILL, yaw + VEHICLES[car.kind].seats[seat].yaw, 0, Stance.Crouch, takes ? this.pressRide(b, Button.Handbrake) : 0);
    }
    const route: Route | null = u.wave && b.lead ? { end: "stay", points: [b.lead] } : this.routeOf(u);
    if (trouble) return input(STILL, yaw, 0, Stance.Crouch, Button.Handbrake);
    const late = !u.wave && this.units.some(
      (o) => o.crew === car.id && o.life === Life.Active && !car.seats.includes(o.id) && distance2d(o, car.pose) < 25,
    );
    if (!late) b.waitUntil = this.now + 15;
    if (!route || (late && this.now < b.waitUntil)) {
      driver.pause();
      return input(STILL, yaw, 0, Stance.Crouch, Button.Handbrake);
    }
    const others = this.cars.filter((c) => c !== car);
    const { throttle, steer, handbrake } = driver.drive(car.pose, route, others, car.flat, this.now, AI_INTERVAL);
    return input({ mx: steer, mz: throttle }, yaw, 0, Stance.Crouch, handbrake ? Button.Handbrake : 0);
  }

  private roads(kind: VehicleKind): Nav {
    const room = roomFor(kind);
    const known = this.driveNavs.get(room);
    if (known) return known;
    const made = roadsOf(this.map, kind);
    this.driveNavs.set(room, made);
    return made;
  }

  /** A squad mate at the wheel: go to the marker and wait there with everyone aboard. */
  private driveTo(car: Car, order: Command): Input {
    const hold = input(STILL, headingOf(car.pose.q), 0, Stance.Crouch, Button.Handbrake);
    if (order.kind !== "go") {
      this.trips.delete(car.id);
      return hold;
    }
    let trip = this.trips.get(car.id);
    if (!trip || trip.to.x !== order.x || trip.to.z !== order.z) {
      const end = this.roads(car.kind).nearestOpen(order, 15) ?? order;
      trip = {
        to: order,
        route: { end: "stay", points: [end] },
        driver: new Driver(car.kind, this.roads(car.kind), STOP_WITHIN),
        waitUntil: this.now + 10,
      };
      this.trips.set(car.id, trip);
    }
    const coming = this.units.some((o) => {
      const given = this.given.get(o.id);
      return !o.human && o.life === Life.Active && given?.kind === "ride" && given.on === car.id && !car.seats.includes(o.id) && distance2d(o, car.pose) < 30;
    });
    if (coming && this.now < trip.waitUntil) return hold;
    const others = this.cars.filter((c) => c !== car);
    const { throttle, steer, handbrake } = trip.driver.drive(car.pose, trip.route, others, car.flat, this.now, AI_INTERVAL);
    return { ...hold, mx: steer, mz: throttle, buttons: handbrake ? Button.Handbrake : 0 };
  }

  /** An enemy in a vehicle the server sends somewhere. Those without the wheel shoot at whoever they see. */
  private rideOn(u: Unit, b: Brain, car: Car, job: Omit<Job, "until">, skill: Skill): Input {
    b.path = [];
    b.goal = null;
    this.dropCover(b);
    const enemy = this.spot(u, b, skill);
    const seat = car.seats.indexOf(u.id);
    // Not before everyone is in.
    if (seat === 0) return this.driveTo(car, job.stage === 0 ? NO_ORDER : { ...NO_ORDER, kind: "go", x: job.x, y: job.y, z: job.z });
    const { shut, turret } = dutyOf(car.kind, seat);
    if (turret) return this.layTurret(u, b, car, turret, enemy, skill);
    if (enemy && !shut) return { ...this.fight(u, b, enemy, skill, NO_ORDER), mx: 0, mz: 0 };
    return input(STILL, headingOf(car.pose.q) + VEHICLES[car.kind].seats[seat].yaw, 0, Stance.Crouch, 0);
  }

  private rideAlong(u: Unit, b: Brain, car: Car, skill: Skill, order: Command): Input {
    b.path = [];
    b.goal = null;
    // Cover on the ground is no use from a seat.
    b.cover = null;
    b.coverCheckAt = this.now + 1;
    // Get out with the player, when sent elsewhere, or before a burning vehicle blows.
    // Unless it's burning, wait for it to slow down first.
    const driving = car.seats[0] === u.id;
    const done =
      (order.kind === "go" && !driving) ||
      (order.kind === "follow" && !this.hasPlayer(car, u.team)) ||
      order.kind === "man" ||
      (order.kind === "ride" && order.on !== car.id);
    if (!car.usable || (driving && isOverturned(car.pose)) || (done && car.moved < 0.3)) {
      return input(STILL, u.yaw, 0, Stance.Crouch, this.pressRide(b));
    }
    const enemy = this.spot(u, b, skill);
    if (driving) return this.driveTo(car, done ? NO_ORDER : order);
    const seat = car.seats.indexOf(u.id);
    const { shut, turret } = dutyOf(car.kind, seat);
    if (turret) return this.layTurret(u, b, car, turret, enemy, skill);
    if (enemy && !shut) return { ...this.fight(u, b, enemy, skill, order), mx: 0, mz: 0 };
    const watch = b.lead ? headingTo(u, b.lead) : headingOf(car.pose.q) + VEHICLES[car.kind].seats[seat].yaw;
    return input(STILL, watch, 0, Stance.Crouch, b.lead ? Button.Aim : 0);
  }

  /** Aim the gun of a vehicle, and fire it when nobody on their own side is close to where it hits. */
  private layTurret(u: Unit, b: Brain, car: Car, turret: Turret, enemy: Unit | null, skill: Skill): Input {
    if (!enemy) return input(STILL, b.lead ? headingTo(car.pose, b.lead) : headingOf(car.pose.q), 0, Stance.Crouch, 0);
    const from = toWorld(car.pose, turret.at);
    const aim = this.aimAt(b, skill, from, enemy);
    const danger = turret.blast ? turret.blast.radius + 1 : 0;
    const clear = !this.wouldHitHeld(u, from, enemy) &&
      !this.units.some((o) => o.team === u.team && o.life !== Life.Dead && !car.seats.includes(o.id) && distance2d(o, enemy) < danger);
    const laid = this.now - b.spottedAt > skill.reaction && Math.abs(angleDelta(u.yaw, aim.yaw)) < 0.05;
    return input(STILL, aim.yaw, aim.pitch, Stance.Crouch, clear && laid ? Button.Fire : 0);
  }

  // -- Mounted guns ------------------------------------------------------------

  /** Whether a gun can hit a place from where it stands. */
  private covers(p: Post, at: Point, team: number): boolean {
    if (!KITS[p.kind].fires.lob) return distance2d(p, at) < 90 && Math.abs(angleDelta(p.yaw, headingTo(p, at))) < KITS[p.kind].arc;
    const { radius } = KITS[p.kind].fires.lob!.blast;
    const close = this.units.some((o) => o.team === team && o.life !== Life.Dead && distance2d(o, at) < radius + 5);
    return !close && lobAim(p, at) !== null;
  }

  /** An empty gun nearby worth running to: one that covers the enemy, or any beside a spot this soldier was told to keep. */
  private findPost(u: Unit, b: Brain, enemy: Unit | null, order: Command): Post | null {
    if (order.later.length > 0 || this.posts.length === 0 || this.now < b.nextGunAt || b.calling || (enemy && distance2d(u, enemy) < 10)) return null;
    // The same key gets into vehicles and is refused beside someone who needs help.
    if (this.cars.some((c) => c.usable && outline(c.pose, c.kind, u.x, u.z).gap < BOARD_RANGE + 0.5)) return null;
    if (this.units.some((o) => o.team === u.team && o.life === Life.Downed && distance2d(o, u) < 3)) return null;
    const mark = enemy ?? b.lead;
    const keeps = !u.zone && order.kind !== "follow";
    const leader = u.zone ? undefined : this.leaderOf(u, order.by);
    const watch = u.zone || order.kind !== "go" ? null : order.yaw;
    const centre = order.kind === "go" ? order : keeps ? u : (leader ?? u);
    const taken = (p: Post, d: number) =>
      this.units.some((o) => o !== u && o.team === u.team && !o.human && o.life === Life.Active && distance2d(o, p) < d && !this.posts.some((q) => q.gunner === o.id));
    let best: Post | null = null;
    let bestD = 16;
    for (const p of this.posts) {
      const d = distance2d(u, p);
      if (p.gunner !== null || p.rounds === 0 || d >= bestD || distance2d(centre, p) > (keeps ? 6 : 16)) continue;
      if (mark ? !this.covers(p, mark, u.team) : !keeps) continue;
      if (watch !== null && Math.abs(angleDelta(p.yaw, watch)) > KITS[p.kind].arc) continue;
      if (taken(p, d) || [...this.given.values()].some((o) => o.kind === "man" && o.on === p.id)) continue;
      best = p;
      bestD = d;
    }
    return best;
  }

  /** The nearest enemy in range of this gun that anyone on the squad has in view, person or AI. */
  private calledTarget(u: Unit, p: Post): Unit | null {
    const mates = this.units.filter((o) => o.team === u.team && o.life === Life.Active);
    const inView = (o: Unit) =>
      mates.some((m) =>
        m.human
          ? distance2d(m, o) < SQUAD.sight * this.map.sight && Math.abs(angleDelta(m.yaw, headingTo(m, o))) < AHEAD && this.sees(m, o, headOf(m), chestOf(o)) && smokeBetween(this.smoke, headOf(m), chestOf(o)) < SMOKE.opaque
          : this.brains.get(m.id)?.target === o.id,
      );
    let best: Unit | null = null;
    for (const o of this.units) {
      if (o.team === u.team || o.life !== Life.Active || !o.seen || o.held || this.prey.has(o.id) || this.spares(u, o)) continue;
      if (best && distance2d(p, best) <= distance2d(p, o)) continue;
      if (this.covers(p, o, u.team) && inView(o)) best = o;
    }
    return best;
  }

  private goToPost(u: Unit, b: Brain, p: Post, order: Command): Input {
    b.cover = null;
    b.gunBusyAt = this.now;
    const gap = distance2d(u, p);
    const how = order.kind === "follow" ? { sprint: true, stance: Stance.Stand } : this.march(u, b, order, gap);
    if (gap < REACH - 0.2) return input(STILL, headingTo(u, p), 0, how.stance, this.pressRide(b));
    return this.advance(u, b, p, how);
  }

  private quitGun(u: Unit, b: Brain, p: Post): Input {
    b.nextGunAt = this.now + 8;
    return input(STILL, u.yaw, u.pitch, KITS[p.kind].stance, this.pressRide(b));
  }

  private manGun(u: Unit, b: Brain, p: Post, skill: Skill, order: Command): Input {
    b.path = [];
    b.goal = null;
    b.cover = null;
    b.throwing = null;
    const enemy = this.spot(u, b, skill);
    if (!u.zone && b.lead && this.now - b.leadAt > LEAD_MEMORY) b.lead = null;
    const told = order.kind === "man" && order.on === p.id;
    // A mortar crew can't see much, so they shell what the squad sees.
    const called = told && KITS[p.kind].fires.lob && !(enemy && this.covers(p, enemy, u.team)) ? this.calledTarget(u, p) : null;
    if (called) this.setLead(b, { x: called.x, z: called.z });
    const mark = called ?? enemy ?? b.lead;
    const covered = mark !== null && this.covers(p, mark, u.team);
    const keeps = !u.zone && order.kind !== "follow";
    if (covered || (keeps && !mark)) b.gunBusyAt = this.now;
    const leader = u.zone || order.kind === "hold" ? undefined : this.leaderOf(u, order.by);
    if (told) b.gunBusyAt = this.now;
    const elsewhere = order.kind === "ride" || (order.kind === "man" && !told);
    const strayed = order.kind === "go" ? order.later.length > 0 || distance2d(p, order) > 6 : leader !== undefined && distance2d(p, leader) > 18;
    const left = elsewhere || (!told && strayed);
    if (p.rounds === 0 || left || this.now - b.gunBusyAt > 5) return this.quitGun(u, b, p);

    const { stance, fires, pivot } = KITS[p.kind];
    const quiet = this.isQuiet(u, order);
    if (fires.lob) {
      const aim = covered ? lobAim(p, mark) : null;
      if (!aim) return input(STILL, u.yaw, u.pitch, stance, 0);
      const laid = Math.abs(angleDelta(u.yaw, aim.yaw)) < 0.03 && Math.abs(u.pitch - aim.pitch) < 0.03;
      // Don't waste shells on somewhere the enemy left a while ago.
      return input(STILL, aim.yaw, aim.pitch, stance, laid && !quiet && (enemy || b.sure >= FIRM) && this.now - b.leadAt < 6 ? Button.Fire : 0);
    }
    if (!enemy || !covered) return input(STILL, covered ? headingTo(p, mark) : (order.yaw ?? p.yaw), 0, stance, 0);
    const aim = this.aimAt(b, skill, { x: p.x, y: p.y + pivot, z: p.z }, enemy);
    if (this.now > b.burstUntil && this.now > b.nextBurstAt) {
      b.burstUntil = this.now + 0.8 + this.random() * 0.8;
      b.nextBurstAt = b.burstUntil + 0.4 + this.random() * 0.6;
    }
    const clear = !this.wouldHitHeld(u, { x: p.x, y: p.y + pivot, z: p.z }, enemy);
    const fire = clear && !quiet && this.now - b.spottedAt > skill.reaction && this.now < b.burstUntil && Math.abs(angleDelta(u.yaw, aim.yaw)) < 0.12;
    return input(STILL, aim.yaw, aim.pitch, stance, fire ? Button.Fire : 0);
  }

  /** Clear view past scenery and any vehicle other than the two soldiers' own. */
  private sees(u: Unit, o: Unit, from: Vec3, to: Vec3): boolean {
    if (!hasLineOfSight(this.map, from, to)) return false;
    const len = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z);
    if (len < 0.01) return true;
    const dir = { x: (to.x - from.x) / len, y: (to.y - from.y) / len, z: (to.z - from.z) / len };
    return !this.cars.some(
      (c) =>
        !c.seats.includes(u.id) && !c.seats.includes(o.id) && rayVehicle(from, dir, c.pose, c.kind, len) < len,
    );
  }

  // -- Perception ------------------------------------------------------------

  /** The nearest enemy in view. With `watch`, only those roughly that way. */
  private spot(u: Unit, b: Brain, skill: Skill, watch: number | null = null): Unit | null {
    const eye = headOf(u);
    let best: Unit | null = null;
    let bestD = Infinity;
    // Someone in view who isn't recognised yet, and how much surer of them this moment makes us.
    let glimpse: Unit | null = null;
    let surer = 0;
    const senses = this.sensesOf(u, b);
    const doing = b.lead ? undefined : this.jobs.get(u.id)?.kind;
    const heed = ((doing && NOTICE[doing]) ?? 1) * senses.notice;
    for (const o of this.units) {
      if (o.team === u.team || o.life !== Life.Active || !o.seen || o.held || this.prey.has(o.id)) continue;
      if (this.spares(u, o)) continue;
      const d = distance2d(u, o);
      const known = b.target === o.id || (b.lastTarget === o.id && this.now - b.seenAt < RECOGNISE);
      // Only squads can hide. Placed enemies have no reason to.
      const look = o.zone ? { range: [1, 0.8, 0.5][o.stance], hidden: false } : this.lookOf(o, u);
      const close = d <= STEALTH.reveal;
      if (look.hidden && !close) continue;
      const wary = known || b.lead !== null || b.confusedSince !== null;
      const off = Math.abs(angleDelta(watch ?? u.yaw, headingTo(u, o)));
      const edge = u.zone && !known && off > FOCUS.side ? FOCUS.edge : null;
      let range = Math.max(skill.sight * senses.sight * this.map.sight * Math.max(look.range, underTorch(this.map, u, o)) * LOOKOUT[known ? "known" : wary ? "wary" : "unaware"] * (edge?.sight ?? 1), STEALTH.reveal + 0.5);
      if (d > range || d > bestD) continue;
      if (off > ((wary || close) && watch === null ? FIELD_OF_VIEW.wary : FIELD_OF_VIEW.usual)) continue;
      if (!this.sees(u, o, eye, headOf(o)) && !this.sees(u, o, eye, chestOf(o))) continue;
      if (!close) {
        if (!o.zone) range *= Math.exp(-0.4 * foliageBetween(this.map, eye, chestOf(o)));
        range *= Math.exp(-smokeBetween(this.smoke, eye, chestOf(o)));
        if (d > range) continue;
      }
      if (known || o.zone) {
        best = o;
        bestD = d;
        continue;
      }
      const rate = (0.35 + 4.5 * (1 - d / range) ** 2) * (edge?.notice ?? (!u.zone && off > AHEAD ? 0.5 : 1)) * (wary ? lerp(1.4, 2.2, b.sure) : 1) * skill.alertness * heed;
      if (rate <= surer) continue;
      surer = rate;
      glimpse = o;
    }
    if (!best) {
      b.suspect = glimpse?.id ?? null;
      b.notice = clamp(b.notice + (glimpse ? surer : -0.25) * AI_INTERVAL, 0, 1);
      if (!glimpse || b.notice < 1) {
        b.target = null;
        return null;
      }
      best = glimpse;
    }
    b.notice = 0;
    b.lastTarget = best.id;
    if (b.target !== best.id) {
      b.target = best.id;
      b.spottedAt = this.now;
      b.think = skill.reaction * senses.reaction * (1 + DOUBT * (1 - b.sure));
    }
    b.seenAt = this.now;
    // The server passes this on for placed enemies.
    if (u.zone) return best;
    this.setLead(b, { x: best.x, z: best.z });
    // Call it out to nearby teammates.
    for (const o of this.units) {
      const other = this.brains.get(o.id);
      if (other && o.team === u.team && other.target === null && distance2d(o, u) < 22) {
        this.setLead(other, { x: best.x, z: best.z });
      }
    }
    return best;
  }

  /** Squads and waves are always the same. Whoever knows of a player isn't at ease any more, whatever the others think. */
  private sensesOf(u: Unit, b: Brain): (typeof SENSES)[number] {
    if (!isPlaced(u)) return SENSES[1];
    const posture = this.postures.get(u.id) ?? 0;
    return SENSES[posture === 0 && (b.lead || b.confusedSince !== null) ? 1 : posture];
  }

  /** Whether they walk like someone for whom it is just another day. */
  private strolls(u: Unit, b: Brain): boolean {
    const job = this.jobs.get(u.id)?.kind;
    return isPlaced(u) && !this.postures.has(u.id) && !b.lead && b.target === null && b.confusedSince === null && !(job && PRESSING.has(job));
  }

  private isOnAlert(u: Unit): boolean {
    return this.postures.get(u.id) === 2;
  }

  /** How much someone stands out to `viewer`, as a share of sight range. */
  private lookOf(o: Unit, viewer: Unit): Look {
    const known = this.looks.get(o.id);
    if (known) return known;
    const flashed = this.now - (this.firedAt.get(o.id) ?? -Infinity) < STEALTH.flash;
    const seated = this.cars.some((c) => c.seats.includes(o.id));
    let look: Look = {
      range: standsOut(this.map, chestOf(o), { ...o, flashed }),
      hidden: !seated && isHidden(this.map, o, o.stance, o.speed, flashed || (o.torch && this.dark)),
    };
    // AI squad mates never give away the player they are sneaking with.
    const leader = viewer.zone && !o.human && this.isQuiet(o, NO_ORDER) ? this.leaderOf(o, 0) : undefined;
    if (leader && distance2d(leader, o) < 20) {
      const lead = this.lookOf(leader, viewer);
      look = { range: Math.min(look.range, lead.range), hidden: look.hidden || lead.hidden };
    }
    this.looks.set(o.id, look);
    return look;
  }

  /** Whether this squad member should keep low and hold fire: their leader is crouched or lying, and nobody is shooting. */
  private isQuiet(u: Unit, order: Command): boolean {
    if (u.zone || this.isFighting(u.team)) return false;
    const leader = this.leaderOf(u, order.by);
    return leader?.life === Life.Active && leader.stance !== Stance.Stand && !this.cars.some((c) => c.seats.includes(leader.id));
  }

  /** Squad mates don't start the first fight of a round over a player's head, unless a placed enemy comes close. Waves are already on the attack. */
  private waitsForLeader(u: Unit, enemy: Unit, order: Command): boolean {
    if (!enemy.zone || enemy.wave || this.foughtAt[u.team] > -Infinity || distance2d(u, enemy) < FIRST_SHOT_RANGE) return false;
    return this.leaderOf(u, order.by)?.life === Life.Active;
  }

  // -- Grenades --------------------------------------------------------------

  /** Run from the nearest grenade that could reach us, and dive flat once some way off. */
  private flee(u: Unit, b: Brain): Input | null {
    for (const [, x, y, z] of this.grenades) {
      const d = distance2d(u, { x, z });
      // One still flying overhead is on its way to somebody else.
      if (d > GRENADE_BLAST.radius || y - u.y > 0.9 || u.y - y > 3) continue;
      if (!hasLineOfSight(this.map, { x, y: y + 0.4, z }, chestOf(u))) continue;
      let away = headingTo({ x, z }, u);
      // Turn aside when something blocks the straight way out.
      for (const turn of [0, 0.7, -0.7, 1.4, -1.4]) {
        const to = { x: u.x - Math.sin(away + turn) * 3, z: u.z - Math.cos(away + turn) * 3 };
        if (!this.nav.walkable(u, to)) continue;
        away += turn;
        break;
      }
      if (d > 4.5 && this.running(b)) b.proneUntil = this.now + 1.8;
      if (this.now < b.proneUntil) return input({ mx: 0, mz: 1 }, away, 0, Stance.Prone, 0);
      return input({ mx: 0, mz: 1 }, away, 0, Stance.Stand, Button.Sprint);
    }
    return null;
  }

  /** Start a throw that lands near `at`, if that is in range and safe for our side. */
  private windUp(u: Unit, b: Brain, at: Point): boolean {
    const d = distance2d(u, at);
    b.nextThrowAt = this.now + 1;
    if (b.grenades === 0 || u.carried === 0 || d < 11 || d > 27 || this.random() > 0.2) return false;
    if (this.units.some((o) => o.team === u.team && o.life !== Life.Dead && distance2d(o, at) < 10)) return false;
    // The AI holds in tenths of a second, so pick the shortest hold that reaches and adjust the angle.
    for (let held = AI_INTERVAL; held <= FULL_WINDUP + 0.01; held += AI_INTERVAL) {
      const reach = (GRENADE_GRAVITY * d) / throwSpeed(held) ** 2;
      if (reach > 0.95) continue;
      const angle = Math.PI / 2 - Math.asin(reach) / 2;
      const yaw = headingTo(u, at) + (this.random() - 0.5) * 0.08;
      b.throwing = { from: this.now + 0.4, until: this.now + 0.4 + held, yaw, pitch: angle - THROW_LIFT };
      b.grenades--;
      b.nextThrowAt = this.now + 12 + this.random() * 10;
      return true;
    }
    return false;
  }

  /**
   * Draw the pistol when an enemy is close and the main weapon is empty, or is a sniper rifle. Not from cover,
   * where there is time to reload. Put it away when it runs dry or the enemy is gone.
   */
  private pickGun(u: Unit, b: Brain): void {
    const foe = b.target === null ? undefined : this.units[b.target];
    const d = foe ? distance2d(u, foe) : Infinity;
    if (b.sidearm) {
      const dry = u.sidearm && u.reloading;
      if (!dry && (d < PISTOL_RANGE * 1.5 || this.now - b.seenAt < 1.5)) return;
      b.sidearm = false;
      b.nextDrawAt = this.now + (dry ? 9 : 2);
    } else if (this.now > b.nextDrawAt && d < PISTOL_RANGE && !b.settled && (u.reloading || PRIMARIES[u.outfit.primary].use === "precise")) {
      b.sidearm = true;
    }
  }

  // -- Behaviours ------------------------------------------------------------

  /** Aim at an enemy's chest with a wobble that shrinks the longer they are tracked. */
  private aimAt(b: Brain, skill: Skill, from: Vec3, enemy: Unit): { yaw: number; pitch: number } {
    const aim = aimAngles(from, chestOf(enemy));
    const wobble = skill.error * (1 + 1.6 * Math.exp((b.spottedAt - this.now) * 0.8)) * (1 + UNSTEADY * (1 - b.sure));
    aim.yaw += Math.sin(this.now * 2.3 + b.wobble) * wobble;
    aim.pitch += Math.sin(this.now * 3.1 + b.wobble * 2) * wobble * 0.7;
    return aim;
  }

  /** Shoot in bursts, with pauses that grow with the distance. */
  private pace(u: Unit, b: Brain, d: number): void {
    if (this.now <= b.burstUntil || this.now <= b.nextBurstAt) return;
    const { use } = PRIMARIES[u.outfit.primary];
    const long = u.sidearm ? 0.6 : use === "heavy" ? 1.3 : use === "precise" ? 0.15 : 0.45;
    b.burstUntil = this.now + long * (0.7 + this.random() * 0.6);
    b.nextBurstAt = b.burstUntil + 0.35 + this.random() * 0.6 + d * 0.008;
    if (b.cover && this.random() < 0.45) b.duckUntil = b.nextBurstAt;
  }

  /** In a burst, on target and quick enough. */
  private fires(u: Unit, b: Brain, yaw: number): boolean {
    const onTarget = Math.abs(angleDelta(u.yaw, yaw)) < 0.12;
    return this.now - b.spottedAt > b.think && this.now < b.burstUntil && onTarget && !u.reloading;
  }

  private fight(u: Unit, b: Brain, enemy: Unit, skill: Skill, order: Command): Input {
    const d = distance2d(u, enemy);
    const muzzle = { ...headOf(u), y: headOf(u).y - 0.12 };
    const aim = this.aimAt(b, skill, muzzle, enemy);
    if (this.wouldHitHeld(u, muzzle, enemy)) {
      return u.zone || order.kind === "follow" ? this.flank(u, b, enemy, aim) : input(STILL, aim.yaw, aim.pitch, Stance.Stand, Button.Aim);
    }
    // Taken by surprise, they stare for a moment before they do anything.
    if (isPlaced(u) && b.think > skill.reaction * (1 + DOUBT / 2) && this.now - b.spottedAt < b.think / 2) {
      return input(STILL, aim.yaw, aim.pitch, u.stance, 0);
    }
    this.pace(u, b, d);
    // Nobody shoots past a comrade on the run.
    const fire = this.fires(u, b, aim.yaw) && !(enemy.holding && u.speed > 1);

    if (this.isSentUp(u, b)) {
      // Out in the open for as long as it lasts, and then into the next cover.
      b.cover = null;
      b.pushUntil = b.coverCheckAt = this.now + AI_INTERVAL * 1.5;
    }
    // Someone who got round the side makes this cover useless.
    if (b.cover && !shields(b.cover, enemy)) this.dropCover(b);
    if (this.now > b.coverCheckAt) {
      b.coverCheckAt = this.now + 3 + this.random() * 3;
      b.settled = false;
      b.cover = this.findCover(u, enemy, isPlaced(u) ? COVER_REACH : order.kind !== "follow" && !u.zone ? 5 : 11);
      if (!b.cover) b.coverCheckAt = this.now + 1;
      if (this.shouldPush(u, b, d, order)) {
        b.pushUntil = this.now + 1.5 + this.random() * 2;
        b.cover = null;
      }
      const leaves = order.kind === "go" && distance2d(u, this.stationOf(u, b, order)) > 2;
      // Placed enemies shoot while they run, unless they have to reload.
      if (b.cover && !leaves && distance2d(u, b.cover) > DASH_RANGE && (!isPlaced(u) || u.reloading)) {
        b.dash = b.cover;
        b.dashUntil = this.now + 4;
        return this.dashOn(u, b, b.dash);
      }
    }
    let move = { mx: 0, mz: 0 };
    // Past a prisoner they need the best view they can get.
    let stance: StanceId = isPlaced(u) ? (enemy.holding ? Stance.Stand : this.keepLow(u, enemy)) : d > 18 ? Stance.Crouch : Stance.Stand;
    const post = order.kind === "go" ? this.stationOf(u, b, order) : null;
    if (post && distance2d(u, post) > 2) {
      // Keep moving to the marker, shooting on the way.
      move = this.moveTo(u, b, post, aim.yaw);
      stance = this.bearingOf(b, false);
      b.cover = null;
    } else if (this.now < b.pushUntil) {
      move = this.moveTo(u, b, enemy, aim.yaw);
      stance = Stance.Stand;
    } else if (b.cover && distance2d(u, b.cover) > (b.settled ? 0.8 : NOOK_REACH)) {
      b.settled = false;
      move = this.moveTo(u, b, b.cover, aim.yaw);
      stance = Stance.Stand;
    } else if (b.cover) {
      b.settled = true;
      return this.tuckIn(u, input(STILL, aim.yaw, aim.pitch, stance, (fire ? Button.Fire : 0) | Button.Aim), b.cover, this.ducks(u, b));
    } else {
      b.path = [];
      b.goal = null;
    }
    const moving = move.mx !== 0 || move.mz !== 0;
    return input(move, aim.yaw, aim.pitch, stance, (fire ? Button.Fire : 0) | (moving ? 0 : Button.Aim));
  }

  /** Long duels waste ammunition, so close in when out of effective range. */
  private shouldPush(u: Unit, b: Brain, distance: number, order: Command): boolean {
    if (this.now - b.pushUntil < 4 || distance < (PRIMARIES[u.outfit.primary].use === "precise" ? 45 : 24)) return false;
    if (u.zone) return u.wave !== undefined && this.random() < 0.3 + u.wave.skill * 0.4;
    const leader = this.leaderOf(u, order.by);
    if (order.kind !== "follow" && (leader || this.isCommanded(u))) return false;
    if (leader && distance2d(u, leader) > 12) return false;
    return this.random() < 0.6;
  }

  /** Told to move up. Whoever is on the radio finishes the call first. */
  private isSentUp(u: Unit, b: Brain): boolean {
    return this.jobs.get(u.id)?.kind === "up" && !b.calling;
  }

  /**
   * A placed enemy who knows of a player but sees nobody. They run for cover, shooting at where the shots came from,
   * and stay there until they are sent forward or to search.
   */
  private awaitOrders(u: Unit, b: Brain, lead: Point, skill: Skill): Input {
    const job = b.calling ? undefined : this.jobs.get(u.id);
    const yaw = headingTo(u, lead);
    if (b.leg !== "done") b.leg = null;
    if (job?.kind === "report") return input(STILL, u.yaw, 0, Stance.Stand, 0);
    if (job?.kind === "look" || job?.kind === "sweep") {
      this.dropCover(b);
      // Down behind something if there is anything, they glance around once there.
      if (job.stage === 1) return input(STILL, u.yaw + (u.id % 2 === 0 ? 0.15 : -0.15), 0, this.getDown(u), Button.Aim);
      const near = distance2d(u, job);
      return this.advance(u, b, job, { aim: job.kind === "look" && near < 18, stance: near < 10 ? Stance.Crouch : Stance.Stand });
    }
    const age = this.now - b.leadAt;
    // No use shooting before they have a fair idea where to.
    const threatened = b.sure >= FIRM && (age < SUPPRESS || this.now < b.alarmUntil);
    if (this.isSentUp(u, b)) {
      this.dropCover(b);
      return this.suppress(u, b, lead, skill, input(this.moveTo(u, b, lead, yaw), yaw, 0, Stance.Stand, 0));
    }
    const far = distance2d(u, lead) - APPROACH;
    if (far > 0 && !b.calling && !b.underFire) {
      this.dropCover(b);
      return this.advance(u, b, lead, { sprint: far > 10 });
    }
    if (b.cover && !shields(b.cover, lead)) this.dropCover(b);
    if (!b.cover && this.now > b.coverCheckAt) {
      b.coverCheckAt = this.now + 1.5;
      b.settled = false;
      const y = lead.y ?? standingHeight(this.map, lead.x, lead.z, Infinity);
      b.cover = this.findCover(u, { ...u, x: lead.x, y, z: lead.z, stance: Stance.Stand, lean: 0, rise: 0, knock: 0, dive: Dive.None }, COVER_REACH);
    }
    if (!b.cover) {
      b.path = [];
      b.goal = null;
      const still = input(STILL, yaw, 0, this.keepLow(u, lead), Button.Aim);
      return threatened ? this.suppress(u, b, lead, skill, still) : still;
    }
    if (distance2d(u, b.cover) > (b.settled ? 0.8 : NOOK_REACH)) {
      b.settled = false;
      const run = input(this.moveTo(u, b, b.cover, yaw), yaw, 0, Stance.Stand, 0);
      return threatened ? this.suppress(u, b, lead, skill, run) : run;
    }
    b.settled = true;
    const act = this.waitInCover(u, b, b.cover, lead);
    return threatened && !(this.now < b.duckUntil) ? this.suppress(u, b, lead, skill, act) : act;
  }

  /** How to stand in the open with a player about: as low as they can and still see them. More than half lie down when it is far. */
  private keepLow(u: Unit, at: Point): StanceId {
    const d = distance2d(u, at);
    if (d < LOW.near) return Stance.Stand;
    const chest = { x: at.x, y: (at.y ?? standingHeight(this.map, at.x, at.z, Infinity)) + 1.1, z: at.z };
    const seesFrom = (stance: StanceId) => hasLineOfSight(this.map, { x: u.x, y: u.y + eyeHeight(stance) - 0.12, z: u.z }, chest);
    if (d > LOW.prone && u.id % 5 < 3 && seesFrom(Stance.Prone)) return Stance.Prone;
    // Without a view from either, there is no reason to stand up for it unless somebody is there to shoot at.
    return seesFrom(Stance.Crouch) || !seesFrom(Stance.Stand) ? Stance.Crouch : Stance.Stand;
  }

  /** Shot at, but where from? Freeze for a moment, then get behind something close by, or else flat or low, and look this way and that. */
  private lookAbout(u: Unit, b: Brain, since: number): Input {
    this.dropCover(b);
    b.leg = b.leg === "done" ? "done" : null;
    if (since < STARTLED * (0.7 + (u.id % 4) * 0.2)) return input(STILL, u.yaw, 0, Stance.Stand, 0);
    if (b.lookYaw === null || this.now > b.wanderAt) {
      b.wanderAt = this.now + 0.6 + this.random() * 0.8;
      b.lookYaw = u.yaw + (this.random() < 0.5 ? -1 : 1) * (0.7 + this.random() * 1.4);
      b.goal = this.shelterNear(u, u, WATCH_COVER);
      if (b.goal && distance2d(u, b.goal) < 0.8) b.goal = null;
      b.path = [];
      b.replanAt = 0;
    }
    if (b.goal && distance2d(u, b.goal) > 0.8) return input(this.moveTo(u, b, b.goal, b.lookYaw), b.lookYaw, 0, Stance.Crouch, 0);
    return input(STILL, b.lookYaw, 0, this.getDown(u), Button.Aim);
  }

  /** Looking about for a player who could be anywhere: crouched behind something, and in the open half of them lie down. */
  private getDown(u: Unit): StanceId {
    return u.id % 2 === 0 && !this.shelterNear(u, u, 1.2) ? Stance.Prone : Stance.Crouch;
  }

  /** A free place right behind something, on the side of it that faces `from`. */
  private shelterNear(u: Unit, from: Point, reach: number, at: Point = u): Point | null {
    const spot = coverSpot(this.map, at, from, reach, this.parkedCovers());
    return spot && !this.isTaken(u, spot) && this.nav.nearestOpen(spot, 1) ? { x: spot.x, y: this.map.level ? spot.y : undefined, z: spot.z } : null;
  }

  /** Fire bursts at a place while doing `act`, as long as the bullets get somewhere and nobody is in the way. */
  private suppress(u: Unit, b: Brain, at: Point, skill: Skill, act: Input): Input {
    const head = headOf(u);
    const muzzle = { ...head, y: head.y - 0.12 };
    const d = distance2d(u, at);
    const mark = { x: at.x, y: (at.y ?? standingHeight(this.map, at.x, at.z, Infinity)) + 1.1, z: at.z };
    const { yaw, pitch } = aimAngles(muzzle, mark);
    const share = Math.min(1, 9 / Math.max(d, 1));
    const some = { x: lerp(muzzle.x, mark.x, share), y: lerp(muzzle.y, mark.y, share), z: lerp(muzzle.z, mark.z, share) };
    const blocked = !hasLineOfSight(this.map, muzzle, some) ||
      this.units.some((o) => o !== u && o.team === u.team && o.life === Life.Active && distance2d(o, u) < d && passes(u, at, o) < 1);
    this.pace(u, b, d);
    const fire = !blocked && this.now < b.burstUntil && !u.reloading && Math.abs(angleDelta(u.yaw, yaw)) < 0.12;
    const off = Math.sin(this.now * 2.3 + b.wobble) * skill.error * 2;
    return { ...act, yaw: yaw + off, pitch: pitch + off / 2, buttons: act.buttons | (fire ? Button.Fire : 0) };
  }

  /** Whether someone fighting from cover is down behind it right now. */
  private ducks(u: Unit, b: Brain): boolean {
    return u.reloading || (this.now < b.duckUntil && this.now > b.burstUntil);
  }

  /** Take turns between staying down and looking out. */
  private lookingDown(b: Brain): boolean {
    if (this.now > b.duckUntil + 1.6) b.duckUntil = this.now + 0.5 + this.random() * 1.2;
    return this.now < b.duckUntil;
  }

  /** The person who last gave this soldier an order, or else anyone in the squad. Those still up come first. */
  private leaderOf(u: Unit, by: number): Unit | undefined {
    const people = this.units.filter((o) => o.team === u.team && o.squad === u.squad && o.human !== 0);
    const up = people.filter((o) => o.life === Life.Active);
    const pool = up.length > 0 ? up : people;
    return pool.find((o) => o.human === by) ?? pool[0];
  }

  /** Whether somebody leads this soldier's squad from above, without being on the map. */
  private isCommanded(u: Unit): boolean {
    return u.squad !== undefined && this.commanders.some((p) => p.team === u.team && p.leads.includes(u.squad!));
  }

  /** The marker itself, or each soldier's own spot around one they share, so they don't stand on each other. */
  private postOf(u: Unit, order: Command): Point {
    const shared = [...this.given].some(([id, o]) => id !== u.id && o.kind === "go" && o.x === order.x && o.z === order.z);
    if (!shared) return { x: order.x, y: order.y, z: order.z };
    const a = (u.id % 4) * (Math.PI / 2) + 0.6;
    const spot = { x: order.x + Math.cos(a) * 1.3, y: order.y, z: order.z + Math.sin(a) * 1.3 };
    return this.nav.isOpen(spot.x, spot.z, spot.y) ? spot : { x: order.x, y: order.y, z: order.z };
  }

  /** Where a soldier sent to a marker ends up: in cover when there is some beside it. */
  private stationOf(u: Unit, b: Brain, order: Command): Point {
    const post = this.postOf(u, order);
    return this.restNook(u, b, order, order, order.yaw) ?? post;
  }

  /** Cover beside a place to wait, on the side away from `yaw`. */
  private restNook(u: Unit, b: Brain, order: Command, at: Point, yaw: number | null): Nook | null {
    // No stopping on the way.
    if (order.later.length > 0) return null;
    // Holding means here, wherever that was when the order came.
    const key = `${order.kind} ${order.kind === "hold" ? "" : `${at.x.toFixed(0)} ${at.z.toFixed(0)} ${yaw?.toFixed(1)}`}`;
    if (b.rest?.key === key && this.now < b.rest.until && (!b.rest.nook || this.stillStands(u, b.rest.nook))) return b.rest.nook;
    const kept = b.rest?.key === key ? b.rest.nook : null;
    b.rest = { key, until: this.now + 3, nook: kept && this.stillStands(u, kept) ? kept : this.nookNear(u, at, yaw) };
    return b.rest.nook;
  }

  private nookNear(u: Unit, at: Point, yaw: number | null): Nook | null {
    const cars = this.parkedCovers();
    const look = yaw === null ? null : { x: -Math.sin(yaw), z: -Math.cos(yaw) };
    const from = look ? { x: at.x - look.x * 4, z: at.z - look.z * 4 } : { x: at.x, z: at.z };
    const first = coverSpot(this.map, at, from, NOOK_SEARCH, cars);
    if (!first) return null;
    // Leave places that are taken, and settle beside them.
    for (const step of [0, 1.1, -1.1, 2.2, -2.2, 3.3, -3.3]) {
      const aim = { x: first.x - first.nz * step, y: first.y, z: first.z + first.nx * step };
      const spot = step === 0 ? first : coverSpot(this.map, aim, from, 0.5, cars);
      if (!spot || this.isTaken(u, spot) || !this.nav.nearestOpen(spot, 1)) continue;
      if (look && look.x * spot.nx + look.z * spot.nz < 0.3) continue;
      return { x: spot.x, z: spot.z, nx: spot.nx, nz: spot.nz, peek: spot.top < OVER_TOP ? "over" : 1, tall: spot.top >= STAND_TOP };
    }
    return null;
  }

  /** Whether the cover at a place somebody picked earlier hasn't broken or driven off. */
  private stillStands(u: Unit, nook: Nook): boolean {
    const at = { x: nook.x, y: standingHeight(this.map, nook.x, nook.z, u.y), z: nook.z };
    const face = findFace(solidsNear(this.map, at, 1.8, this.parkedCovers()), at, 0.3);
    if (!face || face.nx * nook.nx + face.nz * nook.nz < 0.7) return false;
    return face.top >= STAND_TOP === nook.tall && (nook.peek !== "over" || face.top < OVER_TOP);
  }

  private isTaken(u: Unit, p: Point): boolean {
    return this.units.some((o) => {
      if (o.id === u.id || o.life !== Life.Active || !o.seen) return false;
      const mate = o.team === u.team ? this.brains.get(o.id) : undefined;
      const claims = [o, mate?.cover, mate?.rest?.nook];
      return claims.some((c) => c && distance2d(c, p) < 0.7);
    });
  }

  private parkedCovers(): CoverSolid[] {
    return (this.carCovers ??= this.cars.filter((c) => c.moved < 0.1).map((c) => vehicleCover(c.pose, c.kind)));
  }

  /** Do something from cover: out in the open to look and shoot, or down behind it. */
  private tuckIn(u: Unit, act: Input, nook: Nook, down: boolean): Input {
    const side = nook.peek === "over" ? 0 : Button.Lean | (nook.peek === -1 ? Button.LeftShoulder : 0);
    // Something else may be within reach on the way there. Holding on to that would keep them from getting to their place.
    const right = u.covered
      ? u.coverX * nook.nx + u.coverZ * nook.nz > 0.3 * Math.hypot(u.coverX, u.coverZ)
      : catches(this.map, u, nook, this.parkedCovers());
    // Shuffle along to the exact spot.
    const gap = distance2d(u, nook);
    const off = angleDelta(act.yaw, headingTo(u, nook));
    const pace = Math.min(1, gap / 0.5);
    const kept = act.buttons & (down ? ~(Button.Aim | Button.Fire) : -1);
    return {
      ...act,
      ...(gap > 0.12 ? { mx: -Math.sin(off) * pace, mz: Math.cos(off) * pace } : STILL),
      stance: nook.tall ? Stance.Stand : Stance.Crouch,
      buttons: kept | (right ? Button.Cover : 0) | (down ? side & ~Button.Lean : side),
    };
  }

  /** Out of sight on purpose: stay down for a moment, then look out where the enemy was. */
  private waitInCover(u: Unit, b: Brain, cover: Nook, lead: Point): Input {
    const down = this.lookingDown(b) || u.reloading;
    return this.tuckIn(u, input(STILL, headingTo(u, lead), 0, Stance.Crouch, Button.Aim), cover, down);
  }

  /** A nearby spot that hides a soldier but lets them shoot over it or round its end. */
  private findCover(u: Unit, enemy: Unit, reach: number): Nook | null {
    const threat = headOf(enemy);
    const cars = this.parkedCovers();
    const exposed = (at: Vec3) =>
      hasLineOfSight(this.map, threat, at) && !cars.some((c) => blocks(c, threat, at));
    const spots: (Point & { d: number })[] = [];
    for (const s of solidsNear(this.map, u, reach, cars)) {
      if (s.low > u.y + 0.45) continue;
      // Two places at each corner: one against either face, close enough to look round the end.
      const [alongX, alongZ] = [Math.max(0, s.hx - 0.3), Math.max(0, s.hz - 0.3)];
      const [offX, offZ] = [s.hx + s.room + 0.02, s.hz + s.room + 0.02];
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          for (const [lx, lz] of [[sx * offX, sz * alongZ], [sx * alongX, sz * offZ]]) {
            const p = { x: s.x + lx * s.cos + lz * s.sin, z: s.z - lx * s.sin + lz * s.cos };
            const d = distance2d(u, p);
            if (d < reach) spots.push({ ...p, d });
          }
        }
      }
    }
    spots.sort((a, b) => a.d - b.d);
    let checks = 24;
    for (const { x, z } of spots) {
      if (checks-- === 0) break;
      if (exposed({ x, y: u.y + 0.65, z }) || !this.nav.nearestOpen({ x, y: u.y, z }, 1) || this.isTaken(u, { x, z })) continue;
      const nook = this.nookAt({ x, z }, u, enemy, cars, exposed);
      if (nook) return nook;
    }
    return null;
  }

  private nookAt(p: Point, u: Unit, enemy: Unit, cars: readonly CoverSolid[], exposed: (at: Vec3) => boolean): Nook | null {
    const at = { ...p, y: u.y };
    const solids = solidsNear(this.map, at, 1.5, cars);
    const face = findFace(solids, at, 0.2);
    const yaw = headingTo(p, enemy);
    if (!face || !hasRoom(solids, at, face) || -Math.sin(yaw) * face.nx - Math.cos(yaw) * face.nz < 0.3) return null;
    const tall = face.top >= STAND_TOP;
    const stance = tall ? Stance.Stand : Stance.Crouch;
    if (tall && exposed({ ...p, y: u.y + 1.6 })) return null;
    // Leaning shows less of the body than rising over the top, so try it first.
    for (const side of [1, -1] as const) {
      if ((side === 1 ? face.right : face.left) > 0.6) continue;
      if (exposed(eyePosition({ ...u, ...p, yaw, stance, lean: side * COVER_LEAN, rise: 0, knock: 0 }))) return { ...p, nx: face.nx, nz: face.nz, peek: side, tall };
    }
    const over = { ...u, ...p, yaw, stance, lean: 0, rise: riseFor(face.top, 2), knock: 0 };
    return face.top < OVER_TOP && exposed(eyePosition(over)) ? { ...p, nx: face.nx, nz: face.nz, peek: "over", tall } : null;
  }

  /** Where a placed enemy belongs while nothing is going on: their zone, or wherever they had got to on their route. */
  private homeOf(u: Unit, b: Brain): Point & { radius: number } {
    return b.post ? { ...b.post, radius: 5 } : u.zone!;
  }

  private patrol(u: Unit, b: Brain): Input {
    const zone = this.homeOf(u, b);
    if (b.lead) {
      if (b.leg !== "done") b.leg = null;
      // Investigate, but don't abandon the post for a distant noise. Finish a radio call before moving off.
      const go = b.chase || (distance2d(b.lead, zone) < zone.radius + 24 && this.goesToLook(u, b.lead));
      if (go && !b.calling) return this.search(u, b, b.lead);
      return input(STILL, headingTo(u, b.lead), 0, Stance.Crouch, Button.Aim);
    }
    // Stop and stare at something that might be a person.
    if (b.suspect !== null && b.notice > 0.35) return input(STILL, headingTo(u, this.units[b.suspect]), 0, Stance.Stand, 0);
    const job = this.jobs.get(u.id);
    if (job) return this.runErrand(u, b, job);
    if (b.onErrand) {
      b.onErrand = false;
      b.goal = null;
      b.path = [];
      b.leg = b.leg === "done" ? "done" : null;
      b.wanderAt = this.now + 1;
    }
    const car = this.ownCar(u);
    if (car) return this.climbIn(u, b, car, {});
    const route = this.routeOf(u);
    // On alert the gun stays up.
    const ready = this.isOnAlert(u);
    const gun = ready ? Button.Aim : 0;
    if (route && b.leg !== "done") {
      const walk = this.lookBack(u, this.followRoute(u, b, route));
      return { ...walk, buttons: walk.buttons | gun };
    }
    const away = distance2d(u, zone) > zone.radius + 2;
    if (this.now > b.wanderAt) {
      b.wanderAt = this.now + 6 + this.random() * 9;
      if (this.postures.has(u.id)) b.wanderAt -= 3;
      b.lookYaw = this.random() * Math.PI * 2;
      b.goal = away || this.random() < 0.7 ? this.pointIn(zone) : null;
      if (ready) {
        // From behind something they look out, away from the middle of the post.
        const place = b.goal ?? u;
        b.goal = this.shelterNear(u, zone, WATCH_COVER, place) ?? b.goal;
        b.lookYaw = headingTo(zone, place) + (this.random() - 0.5) * 1.6;
      }
      b.path = [];
      b.replanAt = 0;
    }
    if (b.goal && distance2d(u, b.goal) > 1) return this.lookBack(u, this.advance(u, b, b.goal, { slow: !away && !ready, aim: ready }));
    return input(STILL, b.lookYaw ?? u.yaw, 0, ready ? Stance.Crouch : Stance.Stand, gun);
  }

  /** The closest of those who heard the same thing. */
  private goesToLook(u: Unit, lead: Point): boolean {
    const d = distance2d(u, lead);
    const closer = this.units.filter((o) => {
      const their = this.brains.get(o.id)?.lead;
      return o !== u && o.team === u.team && o.life === Life.Active && their && distance2d(o, u) < CURIOUS.together && distance2d(their, lead) < CURIOUS.together / 2
        && (distance2d(o, lead) < d - 0.5 || (distance2d(o, lead) < d + 0.5 && o.id < u.id));
    });
    return closer.length < CURIOUS.go;
  }

  /** Now and then a walker stops and turns round, more often on edge. Each has their own rhythm. */
  private lookBack(u: Unit, walk: Input): Input {
    const every = this.postures.has(u.id) ? BACKWARD.onEdge : BACKWARD.every + (u.id % 5) * 2;
    const beat = (this.now + u.id * 3.7) % every;
    if (this.now < every || beat > BACKWARD.lasts || (walk.mx === 0 && walk.mz === 0)) return walk;
    return input(STILL, walk.yaw + Math.PI, 0, Stance.Stand, 0);
  }

  /** Something to do while all is quiet. The server says when each part of it is done. */
  private runErrand(u: Unit, b: Brain, job: Omit<Job, "until">): Input {
    b.onErrand = true;
    const stand = (yaw: number) => input(STILL, yaw, 0, Stance.Stand, 0);
    switch (job.kind) {
      case "relieve":
        return job.stage === 1 ? stand(u.yaw) : this.advance(u, b, job, { slow: true });
      case "fetch":
        return this.advance(u, b, job, { slow: job.stage === 1 });
      case "drive":
        return this.advance(u, b, job, { sprint: true });
      case "inspect":
        if (job.stage === 1) return input(STILL, headingTo(u, job), -0.6, Stance.Crouch, 0);
        return this.advance(u, b, job, {});
      case "check":
        // Turns about slowly once there.
        return job.stage === 1 ? stand(u.yaw + 0.12) : this.advance(u, b, job, { slow: distance2d(u, job) < 10 });
      case "chat":
        // The one with the lower number waits for the other.
        return job.stage === 1 || u.id < job.other! ? stand(headingTo(u, job)) : this.advance(u, b, job, { slow: true });
      case "drag": {
        if (job.stage === 0) return this.advance(u, b, job, {});
        return this.pullTo(u, b, job, 0.4);
      }
      default:
        b.path = [];
        b.goal = null;
        return stand(headingTo(u, job));
    }
  }

  /** Backwards, bent over what they pull. */
  private pullTo(u: Unit, b: Brain, to: Point, pace: number): Input {
    const back = headingTo(b.path[0] ?? to, u);
    const { mx, mz } = this.moveTo(u, b, to, back);
    return input({ mx: mx * pace, mz: mz * pace }, back, 0, Stance.Stand, 0);
  }

  /** Told to get a body out of sight. The order has the place, and the server says when it is done. */
  private hideBody(u: Unit, b: Brain, dead: Unit, order: Command): Input {
    this.dropCover(b);
    if (this.jobs.get(u.id)?.kind === "drag") return this.pullTo(u, b, order, 1);
    if (distance2d(u, dead) < HAUL_FROM) return input(STILL, headingTo(u, dead), -0.6, Stance.Crouch, this.pressRide(b));
    return this.advance(u, b, dead, this.march(u, b, order, distance2d(u, dead)));
  }

  /** Go to where a player was last known to be, then check places around it until the server says to give up. */
  private search(u: Unit, b: Brain, lead: Point): Input {
    // Fresh news from elsewhere starts the search over.
    if (b.searching && distance2d(b.searching, lead) > 4) b.searching = null;
    if (!b.searching) {
      const gap = distance2d(u, lead);
      const step = this.advance(u, b, lead, gap > 18 && b.chase ? { sprint: true } : { aim: true });
      const stuck = b.path.length === 0 && b.goal !== null && distance2d(b.goal, lead) <= 1.2;
      if (gap > 3 && !stuck) return step;
      b.searching = lead;
      b.wanderAt = this.now + 1.5;
      b.lookYaw = u.yaw;
      b.goal = null;
    }
    if (this.now > b.wanderAt) {
      b.wanderAt = this.now + 4 + this.random() * 3;
      b.lookYaw = this.random() * Math.PI * 2;
      // The longer ago it was, the further they may have gone.
      b.goal = this.pointIn({ ...lead, radius: Math.min(18, 6 + (this.now - b.leadAt) * 0.6) });
      b.path = [];
      b.replanAt = 0;
    }
    if (b.goal && distance2d(u, b.goal) > 1) return this.advance(u, b, b.goal, {});
    return input(STILL, b.lookYaw ?? u.yaw, 0, Stance.Crouch, Button.Aim);
  }

  private followRoute(u: Unit, b: Brain, route: Route): Input {
    b.post = { x: u.x, z: u.z };
    let leg = b.leg as Exclude<Brain["leg"], "done">;
    if (!leg) {
      b.wentBy = joinRoute(route, u, b.wentBy);
      b.leg = leg = { ...b.wentBy, giveUpAt: this.giveUpAt(u, route.points[b.wentBy.to]), pauseUntil: 0 };
    }
    // Everyone keeps their own place, so a patrol doesn't walk in one spot.
    const a = u.id * 2.4;
    const point = route.points[leg.to];
    const beside = { x: point.x + Math.cos(a) * 1.8, y: point.y, z: point.z + Math.sin(a) * 1.8 };
    const goal = this.nav.isOpen(beside.x, beside.z, beside.y) ? beside : point;
    if (distance2d(u, goal) < 1.5 || distance2d(u, point) < 1 || this.now > leg.giveUpAt) {
      const next = nextLeg(route, leg);
      if (!next) {
        b.leg = "done";
        b.post = point;
        return input(STILL, u.yaw, 0, Stance.Stand, 0);
      }
      const turned = next.step !== leg.step;
      b.wentBy = next;
      const pause = turned ? 2 + this.random() * 3 : 0;
      b.leg = leg = { ...next, giveUpAt: pause + this.giveUpAt(u, route.points[next.to]), pauseUntil: this.now + pause };
      b.replanAt = 0;
    }
    if (this.now < leg.pauseUntil) return input(STILL, u.yaw, 0, Stance.Stand, 0);
    // With the gun up they are slow enough.
    return this.advance(u, b, goal, { slow: !this.isOnAlert(u) });
  }

  /** Long enough to stroll there with detours. After that the next point is tried. */
  private giveUpAt(from: Point, to: Point): number {
    return this.now + 15 + distance2d(from, to) * 1.5;
  }

  private support(u: Unit, b: Brain, order: Command): Input {
    const leader = this.leaderOf(u, order.by);
    const stay = (leader !== undefined || this.isCommanded(u)) && order.kind !== "follow";
    const patient = this.pickPatient(u, stay ? 12 : 45);
    if (patient) {
      if (distance2d(u, patient) < 1.4) {
        return input(STILL, headingTo(u, patient), -0.6, Stance.Crouch, Button.Use);
      }
      return this.advance(u, b, patient, {});
    }
    if (stay) {
      const nook = this.restNook(u, b, order, order.kind === "go" ? order : u, order.yaw);
      const post = nook ?? (order.kind === "go" ? this.postOf(u, order) : null);
      const gap = post ? distance2d(u, post) : 0;
      if (nook && gap < 1.5 && gap > NOOK_REACH) {
        const yaw = b.lead ? headingTo(u, b.lead) : u.yaw;
        return input(this.moveTo(u, b, nook, yaw), yaw, 0, Stance.Crouch, 0);
      }
      if (post && gap > (nook ? NOOK_REACH : b.goal ? 0.8 : 1.6)) {
        const how = this.march(u, b, order, gap);
        return this.advance(u, b, post, { ...how, aim: b.lead !== null && !how.sprint });
      }
      b.goal = null;
      b.path = [];
      if (nook) return this.restIn(u, b, nook);
      const yaw = b.lead ? headingTo(u, b.lead) : u.yaw;
      return input(STILL, yaw, 0, this.bearingOf(b, b.lead !== null || this.isQuiet(u, order)), b.lead ? Button.Aim : 0);
    }
    if (!leader) return this.hunt(u, b);

    const mates = this.units.filter((o) => o.team === u.team && o.squad === u.squad && !o.human);
    const slot = FORMATION[mates.indexOf(u) % FORMATION.length];
    const sin = Math.sin(leader.yaw);
    const cos = Math.cos(leader.yaw);
    const beside = {
      x: leader.x + slot.x * cos + slot.z * sin,
      z: leader.z - slot.x * sin + slot.z * cos,
    };
    // Take cover along with the leader.
    const nook = leader.covered && leader.speed < 0.5 ? this.restNook(u, b, order, beside, null) : null;
    if (nook && distance2d(u, nook) < NOOK_REACH) {
      b.goal = null;
      b.path = [];
      return this.restIn(u, b, nook);
    }
    const spot = nook ?? beside;
    const gap = distance2d(u, spot);
    const settled = b.goal === null;
    if (gap > (nook ? NOOK_REACH : settled ? 2.6 : 0.8)) {
      // Creep along with a leader who is creeping.
      const quiet = this.isQuiet(u, order);
      const slow = gap < 2 || (quiet && gap < 9 && leader.speed <= STEALTH.creep);
      const behind = gap > 9 && !quiet;
      // Someone who hurries along low has them do the same.
      const hurried = quiet && gap > SLOW_DOWN && leader.speed > SPEED[leader.stance] * 1.15;
      return this.advance(u, b, spot, { sprint: behind || hurried, slow, stance: behind ? Stance.Stand : leader.stance });
    }
    b.goal = null;
    b.path = [];
    // Cover different directions while waiting with the leader.
    const watch = b.lead ? headingTo(u, b.lead) : leader.yaw + slot.x * -0.22;
    return input(STILL, watch, 0, leader.stance, b.lead ? Button.Aim : 0);
  }

  /** Wait in cover. With an enemy about, look out for them now and then. */
  private restIn(u: Unit, b: Brain, nook: Nook): Input {
    if (b.lead) return this.waitInCover(u, b, nook, b.lead);
    return this.tuckIn(u, input(STILL, u.yaw, 0, Stance.Crouch, 0), nook, true);
  }

  /** With no human leading, an AI squad pushes toward the nearest enemy. */
  private hunt(u: Unit, b: Brain): Input {
    const alive = this.units.filter((o) => o.team !== u.team && o.life === Life.Active && !o.held);
    if (alive.length === 0) return input(STILL, u.yaw, 0, Stance.Stand, 0);
    const foes = alive.filter((o) => o.seen);
    if (foes.length === 0 && !b.lead) {
      // Nobody knows where they are, so search the middle of the map.
      if (!b.goal || this.now > b.wanderAt || distance2d(u, b.goal) < 2) {
        b.wanderAt = this.now + 25;
        b.goal = this.pointIn({ x: 0, z: 0, radius: Math.min(60, this.map.size / 4) });
        b.path = [];
        b.replanAt = 0;
      }
      return this.advance(u, b, b.goal, {});
    }
    if (foes.length === 0) return this.advance(u, b, b.lead!, { aim: true });
    const nearest = foes.reduce((a, o) => (distance2d(u, o) < distance2d(u, a) ? o : a));
    return this.advance(u, b, b.lead ?? nearest, { aim: b.lead !== null });
  }

  private pickPatient(u: Unit, reach: number): Unit | null {
    if (u.holding) return null;
    let best: Unit | null = null;
    for (const o of this.units) {
      if (o.team !== u.team || o === u) continue;
      const wounded = u.role === "medic" && o.life === Life.Active && o.hp < 60;
      if (o.life !== Life.Downed && !wounded) continue;
      if (distance2d(u, o) > reach || (best && distance2d(u, best) <= distance2d(u, o))) continue;
      if (o.life === Life.Downed && this.closestHelper(o) !== u) continue;
      best = o;
    }
    return best;
  }

  private closestHelper(patient: Unit): Unit | null {
    let best: Unit | null = null;
    let bestD = Infinity;
    for (const o of this.units) {
      if (o.team !== patient.team || o.human || o.life !== Life.Active || o.holding || o.held) continue;
      // Medics revive faster, so they count as closer.
      const d = distance2d(o, patient) - (o.role === "medic" ? 15 : 0);
      if (d < bestD) {
        bestD = d;
        best = o;
      }
    }
    return best;
  }

  private pointIn(zone: Point & { radius: number }): Point {
    const a = this.random() * Math.PI * 2;
    const r = Math.sqrt(this.random()) * zone.radius;
    return { x: zone.x + Math.cos(a) * r, y: zone.y, z: zone.z + Math.sin(a) * r };
  }

  // -- Movement --------------------------------------------------------------

  private advance(
    u: Unit,
    b: Brain,
    goal: Point,
    how: { aim?: boolean; slow?: boolean; sprint?: boolean; stance?: StanceId },
  ): Input {
    this.plan(u, b, goal);
    const next = b.path[0];
    if (!next) return input(STILL, u.yaw, 0, Stance.Stand, 0);
    const travel = headingTo(u, next);
    const yaw = how.aim && b.lead ? headingTo(u, b.lead) : travel;
    const off = angleDelta(yaw, travel);
    const pace = this.strolls(u, b) ? PACE.atEase : how.slow ? PACE.slow : 1;
    const move = { mx: -Math.sin(off) * pace, mz: Math.cos(off) * pace };
    const facing = Math.abs(angleDelta(u.yaw, travel)) < 0.5;
    const buttons = (how.sprint && facing ? Button.Sprint : 0) | (how.aim ? Button.Aim : 0);
    // Nobody gets over anything lying down.
    const stance = how.stance === Stance.Prone && next.over ? Stance.Crouch : (how.stance ?? Stance.Stand);
    return input(move, yaw, 0, stance, buttons);
  }

  /** Strafe toward a point while facing `yaw`. */
  private moveTo(u: Unit, b: Brain, goal: Point, yaw: number): { mx: number; mz: number } {
    this.plan(u, b, goal);
    // Close in on the exact spot by eye, because the path only knows whole metres.
    const near = distance2d(u, goal) < 1.5 && !b.path[0]?.over;
    const next = near ? goal : b.path[0];
    if (!next) return STILL;
    const off = angleDelta(yaw, headingTo(u, next));
    const pace = near ? Math.min(1, distance2d(u, goal) / 0.7) : 1;
    return { mx: -Math.sin(off) * pace, mz: Math.cos(off) * pace };
  }

  private plan(u: Unit, b: Brain, goal: Point): void {
    dropPassed(u, b.path, 0.5, true);
    const moved = !b.goal || distance2d(b.goal, goal) > 1.2;
    if ((!moved && this.now < b.replanAt) || this.plansLeft <= 0) return;
    this.plansLeft--;
    b.goal = { x: goal.x, y: goal.y, z: goal.z };
    b.replanAt = this.now + 1.5 + this.random();
    b.path = this.nav.findPath(u, goal) ?? [];
  }
}

/** Speed from how far someone moved. Snapshots and thoughts don't line up, so even it out. */
function paceOf(before: Unit | undefined, [, x, , z]: SoldierRow, dt: number): number {
  if (!before) return 0;
  const speed = Math.min(20, Math.hypot(x - before.x, z - before.z) / dt);
  return speed === 0 && before.speed < 0.3 ? 0 : (before.speed + speed) / 2;
}

/** Whether they are walking at something their path goes over. */
function goesOver(u: Unit, b: Brain, act: Input): boolean {
  const next = b.path[0];
  if (!next?.over || (act.mx === 0 && act.mz === 0)) return false;
  const go = moveDirection(act);
  return Math.abs(angleDelta(headingTo(u, next), Math.atan2(-go.x, -go.z))) < 0.5;
}

/** Whether cover is on the side a threat is on. */
function shields(nook: Nook, threat: Point): boolean {
  return (threat.x - nook.x) * nook.nx + (threat.z - nook.z) * nook.nz > 0.2 * distance2d(nook, threat);
}

/** Whether a solid stands between two points. */
function blocks(s: CoverSolid, from: Vec3, to: Vec3): boolean {
  const [dx, dy, dz] = [to.x - from.x, to.y - from.y, to.z - from.z];
  const len = Math.hypot(dx, dy, dz) || 1e-9;
  return s.ray(from, { x: dx / len, y: dy / len, z: dz / len }, len) < len;
}

/** How close a shot came to someone, seen from above. */
function passes(from: Point, to: Point, p: Point): number {
  const [dx, dz] = [to.x - from.x, to.z - from.z];
  const t = Math.min(1, Math.max(0, ((p.x - from.x) * dx + (p.z - from.z) * dz) / (dx * dx + dz * dz || 1)));
  return distance2d(p, { x: from.x + dx * t, z: from.z + dz * t });
}

const STILL = { mx: 0, mz: 0 };

const input = (
  move: { mx: number; mz: number },
  yaw: number,
  pitch: number,
  stance: StanceId,
  buttons: number,
): Input => ({ seq: 0, ...move, yaw, pitch, buttons, stance });
