import * as THREE from "three";
import { boardable, poseOf, VehicleStatus } from "../shared/fleet";
import { DIFFICULTIES, DIFFICULTY_NAMES, difficultyOf, HARDNESS } from "../shared/difficulty";
import { GRENADE_BLAST } from "../shared/grenade";
import { JOBS } from "../shared/jobs";
import { canReachBody, isTuckedAway } from "../shared/haul";
import { Grip, isBehind, prisonerSpot } from "../shared/hold";
import { injuries, lyingShare } from "../shared/impact";
import { crateInReach, gunInReach, KIT_KINDS, KITS, limitAim, setupSpot } from "../shared/kits";
import { isLevelId, levelMap } from "../shared/level";
import { AS_MADE, CLIMATES, climateOf, type Conditions, conditionsIn, TIME_NAMES, under, WEATHERS, windIn } from "../shared/conditions";
import { isLevelEdit, type MapFile } from "../shared/map-file";
import { type GameMap, raycastWorld, terrainHeight } from "../shared/map";
import { buildMap, isTooMuch, TOO_MUCH } from "../shared/map-build";
import { daylight, isDark } from "../shared/sun";
import { BUILT_IN, BUILT_IN_IDS, isBuiltIn, SANDBOX_ID } from "../shared/maps";
import { type FireMode, gunIn, type GunId, type Outfit, SQUAD_ROLES, STANDARD } from "../shared/loadout";
import { aimDirection, angleDelta, clamp, damp, lerp, pointAlong } from "../shared/math";
import {
  type GameEvent,
  type GrenadeRow,
  ALONE,
  DEFAULT_SIZE,
  isRoomCode,
  MATCH_SIZES,
  matchSize,
  type LevelRef,
  type MapInfo,
  MODES,
  MOODS,
  type OwnState,
  type RosterEntry,
  squadCount,
  squadRoles,
  type Team,
  TEAM_NAMES,
} from "../shared/protocol";
import {
  type Body,
  Button,
  DT,
  eyeHeight,
  gunDirection,
  has,
  Life,
  overCover,
  sideOf,
  RIDER_CAMERA_RISE,
  sightOrigin,
  slotOf,
  Stance,
} from "../shared/soldier";
import { headingOf } from "../shared/quat";
import { isSilenced, silencedReach } from "../shared/silencer";
import { countFlats, COVER_SPEED, dutyOf, isOverturned, seatPoint, vehicleCover, type VehicleKind, VEHICLE_KINDS, VEHICLES } from "../shared/vehicle";
import { cellBox, Scenery } from "../shared/scenery";
import { ArsenalView, gunOfRow } from "./arsenal-view";
import { Board } from "./board";
import { Controls } from "./controls";
import { COMMAND_FOV, Commander } from "./commander";
import { COVER_COLOR, CoverMove } from "./cover-move";
import { Effects } from "./effects";
import { GlassShards } from "./glass";
import { Leaves } from "./leaves";
import { Lens } from "./blur";
import { graphicsMenu } from "./graphics";
import { debugIsOn, DebugMarkers, type Presence, setDebug } from "./debug-markers";
import { Lights } from "./lights";
import { WeatherView } from "./weather-view";
import { BulletHoles } from "./bullet-holes";
import { FirstPerson } from "./first-person";
import { addGestures, CargoView, lowerGuns } from "./errands";
import { Foley } from "./foley";
import { Gear } from "./gear";
import { Gore, goreIsOn, setGore } from "./gore";
import { GrenadeView } from "./grenades";
import { Hud } from "./hud";
import { make } from "./dom";
import { DrivePredictor, quat } from "./driving";
import { Menu } from "./menu";
import type { MatchFeed } from "./feed";
import { Connection, type JoinOptions } from "./net";
import { GroundPaths } from "./ground-paths";
import { mateColor, SquadOrders } from "./orders";
import { Planner } from "./planner";
import { Predictor } from "./prediction";
import { ReplayCamera } from "./replay/camera";
import { DAMAGED, ReplayError, ReplayFile } from "./replay/file";
import { ReplayList } from "./replay/list";
import { ReplayPanel } from "./replay/panel";
import { Replay } from "./replay/replay";
import { keepReplay } from "./replay/store";
import { ALERT } from "../shared/awareness";
import { surfaceAt } from "../shared/surface";
import { footNoise, isHidden, standsOut, STEALTH } from "../shared/stealth";
import { EnemySigns } from "./enemy-signs";
import { ASSET_SETS, chooseSet, chosenSet } from "./asset-set";
import { AT_HOME, CONVERTED } from "./local-files";
import { type LevelFiles, loadLevel } from "./level-view";
import { fetchMap, fillMapMenu, reportMap } from "./maps";
import { loadMotions } from "./motion";
import { dressFor, landscape, loadOriginals } from "./originals";
import { chooseLines, chosenLines, describe, drawnRatio, RESOLUTIONS } from "./resolution";
import { buildScene, disposeScene, moveSun } from "./scene";
import { NOT_IN_SCOPE, Scope } from "./scope";
import { PropsView } from "./props-view";
import { Sandbox } from "./sandbox";
import { SceneryView } from "./scenery-view";
import { type SoldierState, SoldierView } from "./soldier-view";
import { Spotter } from "./spotter";
import { TargetMarks } from "./target-marks";
import { SquadPicker } from "./squad-picker";
import { StepEase } from "./step-ease";
import { Sound } from "./sound";
import { loadSounds } from "./sound-bank";
import { WAVES } from "../shared/waves";
import { WIND_SPEEDS, WIND_WAYS, windChoice, windVector } from "../shared/wind";
import { findVantage } from "./vantage";
import { type CarState, VehicleView } from "./vehicle-view";
import type { Zones } from "./zones";

const BASE_FOV = 58;
/** How far soldiers, lying down or thrown about, and vehicles stick out around their middle. In metres. */
const SOLDIER_REACH = 8;
const VEHICLE_REACH = 8;
/** The menu screen to show again after a reload. */
const RETURN_TO = "return-to";

const canvas = document.querySelector<HTMLCanvasElement>("#view")!;
const menu = document.querySelector<HTMLFormElement>("#menu")!;
const nameField = document.querySelector<HTMLInputElement>("#name")!;
const sizeField = document.querySelector<HTMLSelectElement>("#size")!;
const timeField = document.querySelector<HTMLSelectElement>("#time")!;
const weatherField = document.querySelector<HTMLSelectElement>("#weather")!;
const windField = document.querySelector<HTMLSelectElement>("#wind")!;
const windWayField = document.querySelector<HTMLSelectElement>("#windway")!;
const difficultyField = document.querySelector<HTMLSelectElement>("#difficulty")!;
const mapField = document.querySelector<HTMLSelectElement>("#map")!;
const roomField = document.querySelector<HTMLInputElement>("#room")!;
const notice = document.querySelector<HTMLElement>("#notice")!;

const camera = new THREE.PerspectiveCamera(BASE_FOV, 1, 0.08, 900);
camera.layers.enable(NOT_IN_SCOPE);
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.shadowMap.enabled = true;
const lens = new Lens(renderer);

// Before anything can react to input or draw.
if (CONVERTED) {
  menu.inert = true;
  notice.textContent = "Loading models…";
  await Promise.all([loadOriginals(), loadMotions(), loadSounds()]);
  notice.textContent = "";
  menu.inert = false;
}

const hud = new Hud();
const scope = new Scope();
if (CONVERTED) scope.dress().catch((error: unknown) => console.error("The scope's picture didn't load", error));
const sound = new Sound();
let net: Connection | null = null;
let replay: Replay | null = null;
/** The match on screen, played or replayed. */
const shown = (): MatchFeed | null => net ?? replay;
let views: SoldierView[] = [];
let states: SoldierState[] = [];
let carViews: (VehicleView | undefined)[] = [];
let cars: CarState[] = [];
let seq = 0;
let owed = 0;
let lastFrame = performance.now();

const roster = (id: number): RosterEntry | undefined => shown()?.roster[id];
const outfitOf = (id: number): Outfit => roster(id)?.outfit ?? STANDARD.assault;
const myTeam = (): Team => replay?.file.header.team ?? net?.players.find((p) => p.id === net?.you)?.team ?? 0;

let squad = 0;
/** The soldiers we give orders to: the squad of the soldier we have, or last had, or every squad we command. */
function mySquad(): RosterEntry[] {
  const team = myTeam();
  const above = net?.commanded;
  squad = above?.[0] ?? (predictor.soldier === null ? undefined : roster(predictor.soldier)?.squad) ?? squad;
  const ours = above ?? [squad];
  return (net?.roster ?? []).filter((r) => r.team === team && r.squad !== undefined && ours.includes(r.squad));
}

/** Teammates have a color each, or one for their squad when we command several. */
const colorOf = (id: number): string => mateColor((net?.commanded?.length ?? 0) > 1 ? (roster(id)?.squad ?? 0) : id);

const controls = new Controls(canvas, {
  pickSoldier(slot) {
    const mate = mySquad()[slot];
    if (mate) net?.switchTo(mate.id);
  },
  nextSoldier() {
    if (!net?.latest) return;
    const open = net.latest.s.filter(
      (r) => roster(r[0])?.team === myTeam() && r[7] === Life.Active && (r[10] === 0 || r[0] === predictor.soldier),
    );
    // Other squads only once nobody in ours is left.
    const near = open.filter((r) => roster(r[0])?.squad === squad);
    const free = near.some((r) => r[0] !== predictor.soldier) ? near : open;
    const at = free.findIndex((r) => r[0] === predictor.soldier);
    const next = free[(at + 1) % free.length];
    if (next && next[0] !== predictor.soldier) net.switchTo(next[0]);
  },
  orderKey: (state) => orders.key(state),
  refineOrder: () => orders.refine(),
  scroll: (direction) => orders.scroll(direction),
  markKey: (state) => targets.key(state),
  goCode: () => targets.go(),
  silencers: switchSilencers,
  coverKey() {
    if (usesCover()) cover.press({ seq, ...controls.read() });
  },
  openMap,
  takeCommand: () => net?.command(true),
  watchReplay: () => void watchLast(),
  nextFireMode() {
    const { body, soldier, post, ride } = predictor;
    if (!body || soldier === null || post || ride?.duty.driving || ride?.duty.shut || ride?.duty.turret) return;
    const { modes } = gunIn(outfitOf(soldier), body.slot);
    if (!modes) return;
    selectors.set(gunInHand(), modes[(modes.indexOf(controls.mode) + 1) % modes.length]);
    sound.click();
  },
  switchView: () => chooseView(!eyes.wanted),
  switchDebug,
});

/** Silencers on or off for our own guns, and for AI teammates if we lead them. */
function switchSilencers(): void {
  if (!net?.latest) return;
  const one = predictor.soldier ?? mySquad()[0]?.id;
  if (one === undefined) return;
  const silencer = isSilenced(outfitOf(one)) ? "off" : "on";
  gear.silence(silencer);
  net.chooseOutfits(gear.outfits);
  hud.addFeed(silencer === "on" ? "Silencers fitted" : "Silencers removed");
  sound.click();
}

/** What the player last set each kind of gun to. */
const selectors = new Map<GunId, FireMode>();
/** The gun our soldier has out, or is taking out. */
const gunInHand = (): GunId => outfitOf(predictor.soldier!)[controls.sidearm ? "secondary" : "primary"];

const viewField = document.querySelector<HTMLInputElement>("#first-person")!;
const debugField = document.querySelector<HTMLInputElement>("#debug-markers")!;
function chooseView(first: boolean): void {
  eyes.choose(first);
  viewField.checked = first;
}

function switchDebug(): void {
  setDebug(!debugIsOn());
  debugField.checked = debugIsOn();
}

/** What the markers around enemies need to know. Null while they are off, and in versus, where they would give people away. */
function watchedEnemies(you: Presence | null) {
  const feed = shown();
  if (!debugIsOn() || !feed?.latest || feed.mode === "versus" || (net && net.phase !== "playing")) return null;
  const { a, j, w } = feed.latest;
  return {
    states, roster: feed.roster, isFoe: (id: number) => isFoe(id) && !isUnseen(id), alerts: a ?? [], jobs: j ?? [], postures: w ?? [],
    wayOf: (id: number) => net ? net.wayOf(id) : (replay?.wayOf(id) ?? null), you,
  };
}

/** On foot or as a passenger in the open. Driving, manning guns and holding someone need a wider view. */
function seesFromEyes(): boolean {
  const { body, ride, post } = predictor;
  if (!eyes.wanted || !body || isDown() || commander.open || post || body.hold !== Grip.None) return false;
  return !ride || !(ride.duty.driving || ride.duty.shut || ride.duty.turret);
}

function openMap(): void {
  if (!net?.latest) return;
  controls.suspend();
  commander.letGo();
  planner.show(states);
}

/** Back to steering, or to commanding, after something else had the mouse. */
function resumePlay(): void {
  commander.paused = false;
  if (commander.open) return;
  controls.enabled = true;
  controls.capture();
}

/** Which enemies the squad has in view, for the planning map and for commanders. */
const spotter = new Spotter();
const isFoe = (id: number): boolean => roster(id)?.team !== myTeam();
/** An enemy the commander isn't shown, because nobody on the squad sees them. */
const isUnseen = (id: number): boolean => commander.open && !net?.sandbox && isFoe(id) && !spotter.has(id);

const commander = new Commander(camera, {
  orders: () => orders,
  paths: () => paths,
  squad: () => mySquad(),
  name: (id) => label(id),
  color: colorOf,
  isAi: (id) => net?.latest?.s[id]?.[10] === 0,
  look: (at) => net?.lookAt(at),
  openMap,
  markKey: (state) => targets.key(state),
  goCode: () => targets.go(),
  silencers: switchSilencers,
  sandbox: () => sandbox,
  leave: (as) => (as === null ? net?.command(false) : net?.switchTo(as)),
  busy: () => planner.open || gear.open,
});

/** What goes on the debug map, picked from a menu. */
const sandbox: Sandbox = new Sandbox({ net: () => net, map: () => map, props: () => props.all, states: () => states, cars: () => cars });

/** The server decides who commands. Follow what it says. */
function followCommand(): void {
  const commands = net !== null && net.latest !== null && net.commanded !== null;
  if (commands === commander.open) return;
  if (commands) {
    controls.suspend();
    if (net?.sandbox) sandbox.show(scene);
    commander.show(controls.yaw);
    return;
  }
  commander.close();
  sandbox.hide();
  if (!planner.open && !gear.open) resumePlay();
}

/** The planning map. The match goes on while it is open, and our soldier stands still. */
const planner = new Planner({
  orders: () => orders,
  paths: () => paths,
  squad: () => mySquad(),
  mine: () => predictor.soldier,
  name: (id) => label(id),
  color: colorOf,
  isAi: (id) => net?.latest?.s[id]?.[10] === 0,
  closed(resume) {
    if (resume) resumePlay();
  },
});

/** Everything that belongs to one map. */
interface Stage {
  map: GameMap;
  scene: THREE.Scene;
  sun: THREE.DirectionalLight;
  zones: Zones;
  scenery: Scenery;
  sceneryView: SceneryView;
  effects: Effects;
  glass: GlassShards;
  leaves: Leaves;
  lights: Lights;
  weather: WeatherView;
  holes: BulletHoles;
  gore: Gore;
  foley: Foley;
  grenades: GrenadeView;
  cargo: CargoView;
  arsenal: ArsenalView;
  predictor: Predictor;
  driver: DrivePredictor;
  paths: GroundPaths;
  cover: CoverMove;
  orders: SquadOrders;
  signs: EnemySigns;
  debug: DebugMarkers;
  targets: TargetMarks;
  eyes: FirstPerson;
  props: PropsView;
}

function openStage(map: GameMap, files?: LevelFiles): Stage {
  dressFor(map);
  sound.dress(landscape().theme);
  const { scene, sun, zones, reshape, grow } = buildScene(map, files);
  const scenery = new Scenery(map);
  scenery.listen((area, change) => {
    if (typeof change !== "string") return;
    reshape(area);
    planner.groundChanged(area);
  });
  const sceneryView = new SceneryView(scene, zones, scenery, files?.trees);
  sceneryView.physics.start().catch((error: unknown) => {
    // The match still works: damage is decided by the server, only loose pieces and physical falls are missing.
    console.error("Physics didn't load", error);
  });
  const effects = new Effects(scene, windVector(map.wind));
  const holes = new BulletHoles(zones, scenery, sceneryView);
  const paths = new GroundPaths(scene, map);
  const cover = new CoverMove(scene, map, camera.position, (low) => (controls.stance = low ? Stance.Crouch : Stance.Stand));
  const gore = new Gore(scene, map, sceneryView.physics, sceneryView.debris, (at) => {
    const { distance, pan } = heardAt(at);
    sound.splat(distance, pan);
  });
  scenery.listen((area, change) => {
    if (change === "reload") {
      gore.clear();
      // A new round restores what broke, so every hole still has something to be in. A jump in a replay goes to another time.
      if (replay) holes.clear();
    } else {
      gore.blood.mapChanged(area);
      holes.mapChanged(area);
    }
    paths.mapChanged(area);
    cover.mapChanged(area);
  });
  const leaves = new Leaves(scene, scenery);
  const lights = new Lights(scene, map, (scene.fog as THREE.Fog).far);
  return {
    map,
    scene,
    sun,
    zones,
    scenery,
    sceneryView,
    effects,
    glass: new GlassShards(scene, (x, z, y) => terrainHeight(map, x, z, y)),
    leaves,
    lights,
    props: new PropsView(map, scenery, grow, leaves, lights),
    weather: new WeatherView(scene, map),
    holes,
    gore,
    foley: new Foley(sound, map, { heardAt, hostile: isHostile, hunts: (id) => roster(id)?.wave !== undefined, gun: heldBy }),
    grenades: new GrenadeView(scene, map),
    cargo: new CargoView(scene),
    arsenal: new ArsenalView(scene, zones, map, effects, (at) => {
      const { distance, pan } = heardAt(at);
      sound.whistle(distance, pan);
    }),
    predictor: new Predictor(map, outfitOf),
    driver: new DrivePredictor(scenery),
    paths,
    cover,
    orders: new SquadOrders(scene, {
      map,
      net: () => net,
      mine: () => predictor.soldier,
      team: () => myTeam(),
      squad: () => mySquad().map((r) => r.id),
      name: (id) => label(id),
      color: colorOf,
      alert: () => sound.ping(),
      hurrying: () => controls.hurrying,
      ordered: (ids) => ids.length > 0 && foley.radio(ids[Math.floor(Math.random() * ids.length)], "order", performance.now() / 1000),
      paths,
    }),
    signs: new EnemySigns(map),
    debug: new DebugMarkers(scene, map, paths),
    targets: new TargetMarks(map, {
      net: () => net,
      team: myTeam,
      squad: () => squad,
      sight: () => (commander.open ? commander.pointing : predictor.body && !isDown() ? sightLine(predictor.body) : null),
      audience: () => orders.audience,
      isFoe: (id) => isFoe(id) && !isUnseen(id),
      name: (id) => label(id),
      color: colorOf,
      mine: () => predictor.soldier,
      tell: (text) => hud.addFeed(text),
      click: () => sound.click(),
      ordered: (ids) => {
        const [one] = ids;
        if (one !== undefined) foley.radio(one, "order", performance.now() / 1000);
      },
    }),
    eyes: new FirstPerson(scene, map),
  };
}

const query = new URLSearchParams(location.search);
const linkedMap = query.get("map");
const linkedConditions = conditionsIn(query);
const firstMap = linkedMap !== null && isBuiltIn(linkedMap) ? linkedMap : BUILT_IN_IDS[0];
let { map, scene, sun, zones, scenery, sceneryView, effects, glass, leaves, lights, weather, holes, gore, foley, grenades, cargo, arsenal, predictor, driver, paths, cover, orders, signs, debug, targets, eyes, props } = openStage(
  windIn(buildMap(under(BUILT_IN[firstMap](), linkedConditions))),
);

planner.opened(map);
commander.opened(map, scene);

/** Where the picture of the map behind the menu is taken from. */
let vantage = findVantage(map);
/** Whether that picture is on the canvas. It is drawn once and then left alone. */
let pictured = false;

/** Get a level ready. Returns a function that shows it. */
async function openLevel(id: string, { edit, stamp, wind, hour, weather }: Omit<LevelRef, "name" | "level"> = {}): Promise<() => void> {
  const files = await loadLevel(id);
  if (stamp !== undefined && files.level.stamp !== stamp) throw new Error("This level was changed after the match began. Start a new match to play it");
  const map = levelMap(files.level, edit, { hour, weather });
  return () => changeMap({ ...map, wind: wind ?? windIn(map).wind }, files);
}

function changeMap(next: GameMap, files?: LevelFiles): void {
  commander.close();
  sandbox.hide();
  clearViews();
  orders.reset();
  paths.dispose();
  signs.reset();
  targets.reset();
  sceneryView.physics.dispose();
  weather.dispose();
  disposeScene(scene);
  eyes.dispose();
  ({ map, scene, sun, zones, scenery, sceneryView, effects, glass, leaves, lights, weather, holes, gore, foley, grenades, cargo, arsenal, predictor, driver, paths, cover, orders, signs, debug, targets, eyes, props } = openStage(next, files));
  planner.opened(map);
  commander.opened(map, scene);
  vantage = findVantage(map);
  pictured = false;
}

// -- Network events ------------------------------------------------------------

function clearViews(): void {
  for (const v of [...views, ...carViews]) if (v) scene.remove(v.group);
  for (const v of views) v.dispose();
  views = [];
  carViews = [];
  holes.forgetCars();
  effects.smoking.clear();
}

/** Our seat in the newest snapshot. */
function currentRide(soldier: number | undefined) {
  const row = net?.latest?.v.find((v) => soldier !== undefined && v[12].includes(soldier));
  if (!row) return null;
  return { id: row[0], kind: VEHICLE_KINDS[row[1]], seat: row[12].indexOf(soldier!) };
}

/** The turret a soldier sits in, in the newest snapshot of the match or replay on screen. */
function currentTurret(soldier: number | null | undefined) {
  const row = shown()?.latest?.v.find((v) => soldier != null && v[12].includes(soldier));
  return row && dutyOf(VEHICLE_KINDS[row[1]], row[12].indexOf(soldier!)).turret;
}

/** The gun a soldier is manning in the newest snapshot. */
function currentPost(soldier: number | null | undefined) {
  const row = shown()?.latest?.k.guns.find((g) => g[10] !== null && g[10] === soldier);
  return row ? { id: row[0], gun: gunOfRow(row), rounds: row[9], row } : null;
}
let lastPost: { id: number; lobs: boolean } | null = null;

/** Take over the gun's aim on sitting down behind it. */
function followPost(post: ReturnType<typeof currentPost>): void {
  if (post && post.id !== lastPost?.id) [controls.yaw, controls.pitch] = [post.row[6], post.row[7]];
  // Up and down set the distance of a mortar, which means nothing afterwards.
  if (!post && lastPost?.lobs) controls.pitch = 0;
  lastPost = post && { id: post.id, lobs: KITS[post.gun.kind].fires.lob !== undefined };
}

function onRoster(soldiers: RosterEntry[]): void {
  clearViews();
  views = soldiers.map((r) => new SoldierView(r, map, sceneryView.physics, shown()?.mode === "versus"));
  for (const v of views) scene.add(v.group);
  foley.reset();
  spotter.reset();
  predictor.reconcile(null);
  orders.reset();
  signs.reset();
  targets.reset();
}

function onRecruits(soldiers: RosterEntry[]): void {
  for (const r of soldiers) {
    const old = views[r.id];
    if (old?.refit(r)) continue;
    if (old) scene.remove(old.group);
    old?.dispose();
    views[r.id] = new SoldierView(r, map, sceneryView.physics, shown()?.mode === "versus");
    scene.add(views[r.id].group);
  }
}

const speedOf = (car: number) => Math.abs(carViews[car]?.speed ?? 0);

function onOwn(state: OwnState | null): void {
  const ride = currentRide(state?.id);
  predictor.ride = ride && { duty: dutyOf(ride.kind, ride.seat), speed: speedOf(ride.id) };
  predictor.obstacles = (net?.latest?.v ?? []).map((v) => ({ pose: poseOf(v), kind: VEHICLE_KINDS[v[1]] }));
  driver.reconcile(ride?.seat === 0 ? ride.id : null, ride?.kind ?? "jeep", net?.latest?.car ?? null, state?.ack ?? 0);
  const post = currentPost(state?.id);
  predictor.post = post;
  predictor.guns = (net?.latest?.k.guns ?? []).map(gunOfRow);
  predictor.covers = predictor.obstacles.filter((_, id) => speedOf(id) < COVER_SPEED).map((o) => vehicleCover(o.pose, o.kind));
  const before = predictor.body?.hold ?? Grip.None;
  const switched = predictor.reconcile(state);
  // Whoever grabs someone has the pistol out. Putting it away lets them go.
  if (!switched && state?.hold === Grip.Holding && before === Grip.None) [controls.sidearm, controls.stance] = [true, Stance.Stand];
  if (switched) {
    const mark = state && net?.marks.find((m) => m.by === net!.you && m.station === null && m.to.includes(state.id));
    cover.reset(state, mark ? [...mark.via, mark] : [], mark?.fast);
  }
  if (!switched) followPost(post);
  if (!switched || !state) return;
  lastPost = post && { id: post.id, lobs: KITS[post.gun.kind].fires.lob !== undefined };
  controls.yaw = state.yaw;
  controls.pitch = state.pitch;
  controls.stance = state.stance;
  controls.sidearm = state.slot === 1;
  controls.torch = ((net?.latest?.s[state.id]?.[8] ?? 0) & Button.Torch) !== 0;
}

const label = (id: number): string => {
  const human = shown()?.players.find((p) => p.id === shown()?.latest?.s[id]?.[10]);
  return human?.name ?? roster(id)?.name ?? "Unknown";
};

function onEvents(events: GameEvent[]): void {
  gore.begin();
  for (const e of events) {
    switch (e.k) {
      case "shot": {
        const view = views[e.id];
        const mine = e.id === predictor.soldier;
        holes.shot(new THREE.Vector3(...e.from), new THREE.Vector3(...e.to), e.hit, carViews);
        if (isUnseen(e.id)) break;
        if (e.mounted) arsenal.fired(e.id, shown()!.latest!.k);
        const from = mine && eyes.active && !e.mounted ? eyes.muzzleWorld() : view?.group.visible && !e.mounted ? view.muzzleWorld() : new THREE.Vector3(...e.from);
        const to = new THREE.Vector3(...e.to);
        if (!mine) {
          view?.fired();
          playShot(e.id, from, e.mounted);
        }
        effects.shot(from, to, e.hit, e.hit === "ground" ? surfaceAt(map, to.x, to.z, to.y) : null, e.quiet !== undefined);
        foley.bullet(from, to, e.hit, mine ? null : camera.position);
        leaves.shot(from, to, camera.position, roster(e.id)?.team !== myTeam());
        for (const v of carViews) v?.passed(from, to);
        const turret = currentTurret(e.id);
        if (turret?.blast) effects.smoke(from, 1, 4, 0.2);
        const mounted = turret?.gun ?? KITS[currentPost(e.id)?.gun.kind ?? "turret"].fires.gun;
        sceneryView.shot(from, to, e.hit, e.mounted ? (mounted?.damage ?? 0) : gunOf(e.id).damage);
        break;
      }
      case "launch": {
        if (e.id === predictor.soldier) meter.sinceShot = 0;
        if (isUnseen(e.id)) {
          arsenal.launch(e.from, e.v);
          break;
        }
        const from = new THREE.Vector3(e.from.x, e.from.y, e.from.z);
        if (e.id !== predictor.soldier) playShot(e.id, from, true);
        arsenal.fired(e.id, shown()!.latest!.k);
        arsenal.launch(e.from, e.v);
        break;
      }
      case "gun": {
        const at = new THREE.Vector3(e.at.x, e.at.y + 0.6, e.at.z);
        const { distance, pan } = heardAt(at);
        sound.crumble("metal", distance, pan);
        if (e.did === "wrecked") {
          effects.dust(at, 4);
          effects.smoke(at, 1.2, 8);
        }
        break;
      }
      case "hit": {
        views[e.id]?.struck({
          zone: e.zone,
          at: new THREE.Vector3(...e.at),
          dir: new THREE.Vector3(...e.dir),
          force: e.force,
        });
        gore.hit(e, views[e.id]);
        foley.cry(e.id, states[e.id], false);
        if (e.by === predictor.soldier) hud.hit();
        break;
      }
      case "down":
        foley.cry(e.id, states[e.id], true);
        reportDown(e.id, e.by, e.dead);
        if (e.dead) gore.killed(e.id, views[e.id]);
        if (e.id === e.by) hud.addFeed(e.dead ? `${label(e.id)} died` : `${label(e.id)} went down`);
        else hud.addFeed(`${label(e.by)} ${e.dead ? "killed" : "downed"} ${label(e.id)}`);
        break;
      case "throw":
        views[e.id]?.tossed();
        break;
      case "radio":
        hud.addFeed(e.sent ? "An enemy radioed your squad's position" : "Enemy radio call cut off");
        break;
      case "blast": {
        const at = new THREE.Vector3(e.at.x, e.at.y, e.at.z);
        const { distance, pan } = heardAt(at);
        sceneryView.blast(at, e.radius);
        for (const v of views) v.blast(at, e.radius);
        gore.blast(e, views);
        effects.explosion(at, distance);
        sound.explosion(e.radius !== GRENADE_BLAST.radius, distance, pan);
        break;
      }
      case "break": {
        const { x, y, z, hx, hy, hz, kind } = cellBox(scenery.pieces[e.piece], e.cells[0] ?? e.fell[0]);
        const at = new THREE.Vector3(x, y, z);
        const { distance, pan } = heardAt(at);
        if (kind === "glass") {
          const turn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), hx > hz ? 0 : Math.PI / 2);
          glass.shatter(at, Math.max(hx, hz) * 2, hy * 2, turn, new THREE.Vector3(e.push.x, e.push.y, e.push.z));
          sound.glass(distance, pan);
          break;
        }
        const heavy = kind === "wall" || kind === "brick" || kind === "sandbag" || kind === "trunk";
        if (heavy) effects.dust(at, e.cells.length + e.fell.length);
        sound.crumble(heavy ? (kind === "trunk" ? "trunk" : "stone") : kind === "metal" || kind === "roof" || kind === "barrel" ? "metal" : "wood", distance, pan);
        break;
      }
      case "bump":
        sceneryView.bump(e);
        break;
      case "revived":
        if (views[e.id]) gore.wounds.heal(views[e.id]);
        hud.addFeed(`${label(e.by)} revived ${label(e.id)}`);
        break;
    }
  }
}

/** Someone in our squad tells the others over the radio. */
function reportDown(id: number, by: number, dead: boolean): void {
  const mates = mySquad().map((r) => r.id).filter((m) => m !== id && m !== predictor.soldier && states[m]?.life === Life.Active);
  const now = performance.now() / 1000;
  if (mySquad().some((r) => r.id === id)) {
    if (mates.length > 0) foley.radio(mates[Math.floor(Math.random() * mates.length)], dead ? "lost" : "hurt", now);
  } else if (mates.includes(by) && roster(id)?.team !== myTeam()) foley.radio(by, "killed", now);
}

function heardAt(at: THREE.Vector3): { distance: number; pan: number } {
  const to = at.clone().sub(camera.position);
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
  const distance = to.length();
  return { distance, pan: distance > 1 ? to.normalize().dot(right) : 0 };
}

function heardBreaking(what: "tyre" | "glass", at: THREE.Vector3): void {
  const { distance, pan } = heardAt(at);
  sound[what](distance, pan);
}

const gunOf = (id: number) => gunIn(outfitOf(id), slotOf(states[id]?.buttons ?? 0));
/** Enemies in co-op and waves, who look and sound different from players. */
function isHostile(id: number): boolean {
  return roster(id)?.team === 1 && shown()?.mode !== "versus";
}
function heldBy(id: number): GunId {
  const { primary, secondary } = outfitOf(id);
  return slotOf(states[id]?.buttons ?? 0) === 1 ? secondary : primary;
}

function playShot(id: number, at: THREE.Vector3, mounted = false): void {
  const { distance, pan } = heardAt(at);
  const turret = currentTurret(id);
  if (!turret && !mounted && isSilenced(outfitOf(id))) return sound.silenced(silencedReach(gunOf(id).calibre), distance, pan);
  const gun = turret ? (turret.blast ? "cannon" : "autocannon") : mounted ? (currentPost(id)?.gun.kind ?? "turret") : heldBy(id);
  sound.shot(gun, id, isHostile(id), distance, pan);
}

// -- Frame loop ------------------------------------------------------------------

/** On foot, with the hands free to use cover. */
const usesCover = () => predictor.body !== null && predictor.body.hold === Grip.None && !isDown() && !predictor.ride && !predictor.post;

/** Vehicles that stand still. */
const parked = () => predictor.obstacles.filter((_, id) => speedOf(id) < 0.3).map((o) => ({ ...o, cover: vehicleCover(o.pose, o.kind) }));

const carOk = (id: number | null) => id !== null && net?.latest?.v[id]?.[11] !== VehicleStatus.Wreck;

/** Our soldier can't act. The player stays with them until they switch. */
const isDown = () => predictor.soldier !== null && (net?.latest?.s[predictor.soldier]?.[7] ?? Life.Active) !== Life.Active;

function tick(): void {
  if (!net?.latest || isDown()) return controls.spend();
  if (predictor.post) Object.assign(controls, limitAim(predictor.post.gun, controls.yaw, controls.pitch));
  if (predictor.soldier !== null) controls.mode = selectors.get(gunInHand()) ?? gunIn(outfitOf(predictor.soldier), controls.sidearm ? 1 : 0).modes?.[0] ?? "auto";
  controls.firstPerson = seesFromEyes();
  const input = cover.steer({ seq: ++seq, ...controls.read() }, usesCover() ? predictor.body : null, predictor.covers);
  const s = predictor.soldier;
  // The server applies Use as "stand still", so predict it the same way.
  const using = s !== null && has(input.buttons, Button.Use) && (net.latest.s[s]?.[12] ?? 0) > 0;
  const fired = predictor.apply(
    using ? { ...input, mx: 0, mz: 0, buttons: input.buttons & ~Button.Fire } : input,
  );
  controls.spend();
  if (carOk(driver.driving)) driver.apply(input);
  net.sendInput(input);
  if (fired && s !== null) {
    meter.sinceShot = 0;
    views[s]?.fired();
    eyes.fired();
    playShot(s, camera.position, predictor.post !== null);
  }
}

/** Takes steps as smoothly as the soldier in view does. */
const cameraSteps = new StepEase();
const cam = { side: 1, eye: 1.62, back: 2.5, fov: BASE_FOV, yaw: 0, pitch: 0, scope: 0 };

/** Share of a hit's twist that also turns the view. The rest shows as the reticle being thrown off. */
const VIEW_TWIST = 0.35;

const sightFrom = (body: Body) =>
  sightOrigin(map, body, cam.side, predictor.ride || predictor.post ? RIDER_CAMERA_RISE : undefined);

/** What is still seen around the scope, and how far it has to be up before anything shows in it. */
const AROUND_SCOPE = 46;
const SCOPE_UP = 0.7;

const zoomOf = (fov: number) => Math.tan((fov * Math.PI) / 360) / Math.tan((BASE_FOV * Math.PI) / 360);

function placeCamera(body: Body, { aimFov, scope: scoped }: { aimFov: number; scope?: true }, first: boolean, dt: number): void {
  const aiming = has(controls.read().buttons, Button.Aim);
  cam.side = damp(cam.side, sideOf(body.buttons), 12, dt);
  // Ease stance changes. Leaning and falling are already smooth in the simulation.
  cam.eye = damp(cam.eye, eyeHeight(body.stance), 9, dt);
  const busy = body.swap > 0 || body.reloading > 0 || body.windup > 0 || body.knock > 0 || body.dive !== 0;
  cam.scope = damp(cam.scope, scoped && aiming && !busy ? 1 : 0, 14, dt);
  if (first) cam.back = 0;
  else cam.back = damp(cam.back, predictor.ride?.duty.turret ? 5 : aiming ? 1.5 : predictor.ride ? 3.4 : 2.5, 11, dt);
  cam.fov = damp(cam.fov, aiming ? (scoped ? AROUND_SCOPE : aimFov) : BASE_FOV, 12, dt);
  const yaw = controls.yaw + body.twist * VIEW_TWIST;
  const pitch = controls.pitch + body.tilt * VIEW_TWIST;
  const start = sightFrom({ ...body, yaw: controls.yaw });
  start.y += cam.eye - eyeHeight(body.stance) + cameraSteps.update(body, dt) - body.y;
  const forward = aimDirection(yaw, pitch);
  const back = { x: -forward.x, y: -forward.y, z: -forward.z };
  // Looking up from a turret, come closer instead of sinking into the hull.
  const far = predictor.ride?.duty.turret && pitch > 0 ? Math.min(cam.back, 0.4 / Math.sin(pitch)) : cam.back;
  const wall = raycastWorld(map, start, back, far + 0.25);
  const p = pointAlong(start, back, wall ? Math.max(0, wall.t - 0.25) : far);
  camera.position.set(p.x, p.y, p.z);
  // Going down turns the view on its side.
  const roll = first ? -body.lean * 0.1 + lyingShare(body.knock) * 0.5 : -body.lean * 0.05;
  camera.rotation.set(pitch, yaw, roll, "YXZ");
  camera.updateMatrixWorld();
  // Slow the mouse to match the zoom.
  controls.zoom = lerp(zoomOf(cam.fov), zoomOf(aimFov), cam.scope);
}

const chase = { heading: 0, id: -1, yaw: 0, pitch: 0, still: 0 };

/** Turn the view with the vehicle, and drift back behind it when the driver leaves the mouse alone. */
function followHeading(id: number, car: CarState, driving: boolean, dt: number): void {
  const heading = headingOf(car.q);
  if (chase.id !== id) {
    chase.id = id;
    chase.heading = heading;
    chase.still = 0;
  }
  const looked = controls.yaw !== chase.yaw || controls.pitch !== chase.pitch;
  chase.still = looked ? 0 : chase.still + dt;
  controls.yaw += angleDelta(chase.heading, heading);
  chase.heading = heading;
  if (driving && chase.still > 1.2 && Math.abs(carViews[id]?.speed ?? 0) > 2) {
    const ease = 1 - Math.exp(-2.2 * dt);
    controls.yaw += angleDelta(controls.yaw, heading) * ease;
    controls.pitch += (-0.12 - controls.pitch) * ease;
  }
  chase.yaw = controls.yaw;
  chase.pitch = controls.pitch;
}

function placeChaseCamera(car: CarState, dt: number): void {
  const far = VEHICLES[car.kind].hull.half.z * 2 + 2.6;
  const { yaw, pitch } = controls;
  const forward = aimDirection(yaw, pitch);
  const start = { x: car.x, y: car.y + far * 0.26, z: car.z };
  const back = { x: -forward.x, y: -forward.y, z: -forward.z };
  const wall = raycastWorld(map, start, back, far + 0.3);
  const p = pointAlong(start, back, wall ? Math.max(0.5, wall.t - 0.3) : far);
  camera.position.set(p.x, p.y, p.z);
  camera.rotation.set(pitch, yaw, 0, "YXZ");
  cam.fov = damp(cam.fov, BASE_FOV + 6, 6, dt);
  controls.zoom = 1;
}

/** Look over a mortar at the ground it would hit. */
function placeMortarCamera(gun: THREE.Vector3Like, at: THREE.Vector3, dt: number): void {
  const { yaw } = controls;
  const pivot = { x: gun.x, y: gun.y + 6, z: gun.z };
  const back = { x: Math.sin(yaw), y: 0, z: Math.cos(yaw) };
  const wall = raycastWorld(map, pivot, back, 5.2);
  const p = pointAlong(pivot, back, wall ? Math.max(0, wall.t - 0.3) : 5);
  camera.position.set(p.x, p.y, p.z);
  camera.lookAt(at);
  camera.updateMatrixWorld();
  cam.fov = damp(cam.fov, has(controls.read().buttons, Button.Aim) ? 24 : 50, 12, dt);
  controls.zoom = 0.6;
}

/** Screen offset from the centre to where the gun is really pointing. */
function reticleOffset(body: Body): { x: number; y: number } {
  const aim = { ...body, yaw: controls.yaw, pitch: controls.pitch };
  const far = pointAlong(sightFrom(aim), gunDirection(aim), 60);
  const p = new THREE.Vector3(far.x, far.y, far.z).project(camera);
  if (body.twist === 0 && body.tilt === 0) return { x: 0, y: 0 };
  return { x: (p.x * innerWidth) / 2, y: (-p.y * innerHeight) / 2 };
}

const sightLine = (body: Body) => ({
  from: sightFrom({ ...body, yaw: controls.yaw }),
  dir: aimDirection(controls.yaw, controls.pitch),
});

/** Slow orbit for players waiting on a revive. */
function orbitCamera(x: number, y: number, z: number, now: number): void {
  const a = now / 9000;
  const from = { x, y: y + 1, z };
  const out = { x: Math.sin(a) * 0.93, y: 0.36, z: Math.cos(a) * 0.93 };
  const wall = raycastWorld(map, from, out, 9.75);
  const p = pointAlong(from, out, wall ? Math.max(0.5, wall.t - 0.25) : 9.5);
  camera.position.set(p.x, p.y, p.z);
  camera.lookAt(x, y + 1, z);
  cam.fov = BASE_FOV;
}

function placeVantageCamera(): void {
  camera.position.set(vantage.x, vantage.y, vantage.z);
  camera.rotation.set(vantage.pitch, vantage.yaw, 0, "YXZ");
  cam.fov = BASE_FOV;
}

/** How bright the picture behind the menu is on average, from 0 to 1, whether it shows noon or night. */
const PICTURE_LIGHT = 0.27;

/** Only right after drawing, while the canvas still has its pixels. */
function brightnessOf(picture: HTMLCanvasElement): number {
  const small = make("canvas", "");
  [small.width, small.height] = [32, 18];
  const g = small.getContext("2d")!;
  g.drawImage(picture, 0, 0, 32, 18);
  const { data } = g.getImageData(0, 0, 32, 18);
  let sum = 0;
  for (let i = 0; i < data.length; i += 4) sum += data[i] * 0.2126 + data[i + 1] * 0.7152 + data[i + 2] * 0.0722;
  return Math.max(0.01, sum / (data.length / 4) / 255);
}

function drawPicture(): void {
  pictured = true;
  placeVantageCamera();
  camera.fov = cam.fov;
  camera.updateProjectionMatrix();
  // Shadows only reach so far. They belong in the middle of the picture.
  const { x, y, z } = pointAlong(vantage, aimDirection(vantage.yaw, 0), 18);
  moveSun(sun, x, y - 3, z);
  sceneryView.update(0, [], []);
  arsenal.update(0, null, camera, 0);
  hideFarAway();
  lights.update(1, camera, [], [], [], null, { ...vantage, gun: null });
  weather.settle(camera, canvas.height);
  lens.draw(1, scene, camera, () => null);
  canvas.style.setProperty("--bright", String(clamp(PICTURE_LIGHT / brightnessOf(canvas), 0.6, 2.4)));
}

/** The soldier whose eyes the player looks out of. */
let shadowOnly: SoldierView | null = null;

function frame(now: number): void {
  requestAnimationFrame(frame);
  const dt = Math.min((now - lastFrame) / 1000, 0.25);
  lastFrame = now;
  if (replay) return replayFrame(replay, dt, now);
  if (!net) {
    if (gear.open) gear.draw(renderer, dt);
    else if (!pictured) drawPicture();
    return;
  }
  followCommand();
  owed = Math.min(owed + dt, DT * 6);
  while (owed >= DT) {
    owed -= DT;
    if (!commander.open) tick();
  }

  const own = isDown() ? null : predictor.view(owed / DT, dt);
  const seen = net?.sample();
  states = seen?.soldiers ?? [];
  cars = seen?.cars ?? [];
  const wheel = driver.view(owed / DT, dt);
  if (wheel && driver.driving !== null && cars[driver.driving]) Object.assign(cars[driver.driving], wheel);
  const mine = predictor.soldier;
  if (own && mine !== null && states[mine]) {
    states[mine] = {
      ...states[mine],
      x: own.x,
      y: own.y,
      z: own.z,
      yaw: own.hold === Grip.Held ? own.yaw : controls.yaw + cover.facing,
      pitch: controls.pitch,
      stance: own.stance,
      buttons: own.buttons,
      reloading: own.reloading > 0,
      lean: own.lean,
      twist: own.twist,
      tilt: own.tilt,
      rise: own.rise,
      stagger: own.stagger,
      injured: injuries(own),
      knock: own.knock,
      coverX: own.coverX,
      coverZ: own.coverZ,
      fall: own.fall,
      dive: own.dive,
      diveTime: own.diveTime,
    };
  }
  const foes = net.phase === "playing" ? net.roster.filter((r) => r.team !== myTeam()).map((r) => r.id) : [];
  const fromAbove = commander.open || planner.open;
  if (fromAbove) spotter.update(dt, map, mySquad().map((r) => r.id), foes, states, net.puffs());
  /** Enemies to point out from above. On the debug map that is everyone. */
  const spotted = net.sandbox ? foes.filter((id) => states[id]?.life === Life.Active) : spotter.spotted;
  if (commander.open) for (const id of foes) if (states[id]?.life === Life.Active && isUnseen(id)) states[id] = { ...states[id], hidden: true };
  placePrisoners(own);
  drawCars(dt);
  const ride = own && currentRide(mine ?? undefined);
  const car = ride && cars[ride.id];
  if (own && ride && car) {
    Object.assign(own, seatPoint(car, car.kind, ride.seat));
    followHeading(ride.id, car, ride.seat === 0, dt);
  } else {
    chase.id = -1;
  }
  const alive = own && mine !== null && states[mine]?.life === Life.Active;
  // The gun they see hangs from the camera, so that has to be in place first.
  const first = alive && seesFromEyes();
  const gun = own && mine !== null ? (predictor.ride?.duty.turret?.gun ?? gunIn(outfitOf(mine), own.slot)) : null;
  if (first) placeCamera(own, gun!, true, dt);
  const looksOut = first ? views[mine] : null;
  if (shadowOnly !== looksOut) shadowOnly?.showShadowOnly(false);
  shadowOnly = looksOut;
  drawSoldiers(dt);
  if (first) {
    looksOut?.showShadowOnly(true);
    eyes.update(dt, camera, roster(mine)!, net.mode === "versus", own, cam.scope > SCOPE_UP);
  } else eyes.hide();

  const post = alive ? predictor.post : null;
  const impact = arsenal.target(post?.gun ?? null, controls.yaw, controls.pitch);
  arsenal.plan(alive && !post && !ride ? plannedSpot(own, mine) : null);
  if (commander.open) {
    commander.place(dt, states);
    cam.fov = COMMAND_FOV;
  } else if (post && impact) {
    placeMortarCamera(post.gun, impact, dt);
  } else if (alive && car && ride.seat === 0) {
    placeChaseCamera(car, dt);
  } else if (alive) {
    if (!first) placeCamera(own, gun!, false, dt);
  } else {
    const mate = states.find((s, i) => roster(i)?.team === myTeam() && s.life !== Life.Dead);
    const focus = mine === null ? mate : (states[mine] ?? mate);
    if (focus) orbitCamera(focus.x, focus.y, focus.z, now);
    else placeVantageCamera();
  }
  if (camera.fov !== cam.fov) {
    camera.fov = cam.fov;
    camera.updateProjectionMatrix();
  }
  if (effects.shake > 0.005) {
    camera.rotation.x += Math.sin(now / 23) * effects.shake * 0.03;
    camera.rotation.z += Math.sin(now / 31) * effects.shake * 0.035;
    camera.updateMatrixWorld();
  }
  const focus = alive ? own : commander.open ? commander.centreOfView : camera.position;
  seeFrom(commander.height);
  moveSun(sun, focus.x, focus.y, focus.z);
  const throwing = alive && own.windup > 0 ? overCover(map, { ...own, yaw: controls.yaw, pitch: controls.pitch }, predictor.covers) : null;
  const thrown = net?.grenades() ?? [];
  grenades.update(dt, thrown, throwing, cars);
  drawTraces(dt, now);
  const scoped = alive === true && !post && !(car && ride.seat === 0) && !commander.open && cam.scope > SCOPE_UP;
  updateHud(alive ? own : null, thrown, scoped);
  updateMeter(dt, alive ? own : null, car ? { driving: ride.seat === 0, speed: carViews[ride.id]?.speed ?? 0 } : null);
  const onFoot = alive && usesCover();
  if (onFoot) {
    const still = parked();
    cover.look(dt, own, sightLine(own), { cars: still, guns: predictor.guns, covers: still.map((c) => c.cover) });
  } else {
    cover.look(dt, null, null, { cars: [], guns: [], covers: [] });
  }
  paths.begin(dt, predictor.obstacles.map((o, id) => ({ ...o, id })), predictor.guns);
  orders.update(camera, alive ? sightLine(own) : null, states, cars);
  if (own && mine !== null && cover.run) paths.draw("me", own, [cover.run.spot], { color: cover.run.cover ? COVER_COLOR : mateColor(mine), route: cover.run.path });
  debug.update(dt, camera.position, watchedEnemies(alive ? meter.you : null));
  paths.end();
  if (commander.open) commander.mark(spotted);
  if (planner.open) planner.update(states, cars.map((c) => (!net?.sandbox && spotter.misses(c, isFoe) ? undefined : c)), spotted, targets.list);
  targets.update(camera, states);
  signs.update(dt, camera, debugIsOn() && net?.phase === "playing" ? net.alerts : null, states, net?.latest?.j ?? [], new Set(targets.list.map((t) => t.id)), net?.latest?.w);
  hideFarAway();
  if (commander.open && !net.sandbox) cars.forEach((c, i) => carViews[i] && (carViews[i].group.visible &&= !spotter.misses(c, isFoe)));
  if (!scoped || gear.open) scope.hide();
  if (gear.open) return gear.draw(renderer, dt);
  renderer.clippingPlanes = commander.cuts;
  lens.draw(dt, scene, camera, () => (alive && (own.buttons & Button.Aim) !== 0 ? focusDistance() : null), commander.open);
  renderer.clippingPlanes = [];
  // It shows what the gun points at, so a hit throws the picture off instead of the crosshair.
  if (scoped) scope.draw(renderer, scene, sightFrom(own), { yaw: controls.yaw + own.twist, pitch: controls.pitch + own.tilt, roll: camera.rotation.z }, gun!.aimFov);
}

/** Move the fog away by as much as the camera is further off than usual, or back with 0. */
function seeFrom(height: number): void {
  const fog = scene.fog as THREE.Fog;
  fog.near += height - zones.extra;
  fog.far += height - zones.extra;
  zones.extra = height;
}

function drawCars(dt: number): void {
  cars.forEach((c, i) => {
    let view = carViews[i];
    if (c.status === VehicleStatus.Gone) {
      if (view) scene.remove(view.group);
      carViews[i] = undefined;
      return;
    }
    if (!view) scene.add((carViews[i] = view = new VehicleView(c.kind, map)).group);
    view.update(dt, c, { effects, glass, heard: heardBreaking });
    // Riders go exactly where the drawn vehicle is.
    c.seats.forEach((id, seat) => {
      if (id === null || !states[id]) return;
      const { yaw } = VEHICLES[c.kind].seats[seat];
      const { driving, shut, turret } = dutyOf(c.kind, seat);
      if (turret && !states[id].hidden) view.aim(dt, c, states[id].yaw, states[id].pitch);
      states[id] = { ...states[id], ...seatPoint(c, c.kind, seat), ride: { q: quat(c), yaw, driving, shut } };
    });
  });
}

function drawSoldiers(dt: number): void {
  const latest = shown()?.latest;
  const arms = latest?.k;
  // Recordings from before there were errands don't have these.
  const jobs = latest?.j ?? [];
  addGestures(states, jobs);
  if (latest?.w && shown()?.mode === "coop") lowerGuns(states, shown()!.roster, latest.a ?? [], latest.w);
  sceneryView.physics.eye.copy(camera.position);
  if (arms) arsenal.pose(dt, arms, states, views);
  views.forEach((v, i) => states[i] && v.update(dt, states[i]));
  sceneryView.update(dt, states, cars);
  views.forEach((v, i) => states[i] && v.settle());
  cargo.update(latest?.c ?? [], views);
  foley.update(dt, states, shown()?.grenades() ?? [], latest?.a ?? [], jobs);
}

/** How far off whatever is under the crosshair is. Someone close to it counts too. */
function focusDistance(): number {
  const dir = camera.getWorldDirection(new THREE.Vector3());
  let nearest = raycastWorld(map, camera.position, dir, 200)?.t ?? 200;
  states.forEach((s, id) => {
    if (!s || s.hidden || id === predictor.soldier) return;
    const to = new THREE.Vector3(s.x, s.y + 1, s.z).sub(camera.position);
    const along = to.dot(dir);
    if (along > 1 && along < nearest && to.addScaledVector(dir, -along).length() < 0.9 + along * 0.015) nearest = along;
  });
  return nearest;
}

/** What shots, blasts and engines leave in the air. */
function drawTraces(dt: number, now: number): void {
  effects.update(dt, shown()?.puffs() ?? [], camera.position);
  arsenal.update(dt, shown()?.latest?.k ?? null, camera, now);
  glass.update(dt);
  leaves.update(dt);
  gore.update(dt, views);
  updateEngine();
  lights.update(dt, camera, states, views, cars, replay ? null : predictor.soldier, { yaw: controls.yaw, pitch: controls.pitch, gun: eyes.active ? eyes.muzzleWorld() : null });
  weather.update(dt, camera, canvas.height);
  const { falls } = climateOf(map);
  const inside = weather.covers(camera.position) ? 0.45 : 1;
  sound.weather(falls?.kind === "rain" ? falls.amount * inside : 0, clamp((map.wind.speed - 5) / 9, 0, 1) * inside);
  sound.surround(landscape().land, daylight(map.hour) < 0.3);
}

/** The same picture as in a match, without anyone to steer. */
function replayFrame(played: Replay, dt: number, now: number): void {
  try {
    const step = played.advance(dt);
    if (step > 0) {
      ({ soldiers: states, cars } = played.sample());
      placePrisoners(null);
      drawCars(step);
      drawSoldiers(step);
    }
    const watched = panel.watched;
    const focus = replayCamera.place(dt, map, watched === null ? undefined : states[watched]);
    cam.fov = camera.fov = BASE_FOV;
    camera.updateProjectionMatrix();
    moveSun(sun, focus.x, focus.y, focus.z);
    if (step > 0) {
      grenades.update(step, played.grenades(), null, cars);
      drawTraces(step, now);
    } else {
      sound.engine(0, 0, null, 0);
      // The camera may have turned to someone who was out of its view.
      views.forEach((v, i) => (v.group.visible = states[i]?.hidden === false));
    }
    paths.begin(dt, [], []);
    debug.update(step, camera.position, watchedEnemies(null));
    paths.end();
    const { latest } = played;
    // Older recordings only have what enemies do, not what they know.
    signs.update(step, camera, debugIsOn() && latest ? (latest.a ?? []) : null, states, latest?.j ?? [], undefined, latest?.w);
    panel.update();
    hideFarAway();
    lens.draw(dt, scene, camera, () => null);
  } catch (error) {
    replayFailed(error);
  }
}

/** Prisoners are drawn right in front of whoever holds them, however far behind either of their updates is. */
function placePrisoners(own: Body | null): void {
  states.forEach((holder, id) => {
    if (holder.grip <= 0 || holder.hidden) return;
    const prisoner = holder.grip - 1;
    const s = states[prisoner];
    if (!s || s.hidden || s.life !== Life.Active) return;
    const at = prisonerSpot(map, holder);
    states[prisoner] = { ...s, ...at, yaw: holder.yaw, grip: -(id + 1) };
    if (own && prisoner === predictor.soldier) Object.assign(own, at);
  });
}

/** Leave out the zones of the map, soldiers and vehicles that this view can't show. */
function hideFarAway(): void {
  zones.look(camera);
  views.forEach((v, i) => (v.group.visible &&= !states[i]?.ride?.shut && zones.shows(states[i] ?? v.group.position, SOLDIER_REACH)));
  for (const v of carViews) if (v) v.group.visible = zones.shows(v.group.position, VEHICLE_REACH);
}

/** Where the kit we carry would go, or null when we carry none. */
function plannedSpot(own: Body, mine: number) {
  const load = net?.latest?.k.loads.find((l) => l[0] === mine);
  if (!load || own.load === 0) return null;
  const aim = { ...own, yaw: controls.yaw };
  return setupSpot(map, aim, KIT_KINDS[load[1]], predictor.guns, predictor.obstacles);
}

/** Only the loudest running engine is heard. */
function updateEngine(): void {
  let best: { volume: number; effort: number; kind: VehicleKind | null; pan: number } = { volume: 0, effort: 0, kind: null, pan: 0 };
  cars.forEach((c, i) => {
    const view = carViews[i];
    if (!view || c.seats[0] === null || c.status === VehicleStatus.Wreck) return;
    const { distance, pan } = heardAt(view.group.position);
    const effort = Math.min(1, Math.abs(view.speed) / VEHICLES[c.kind].topSpeed);
    const volume = (0.55 + effort * 0.45) / (1 + distance / 12);
    if (volume > best.volume) best = { volume, effort, kind: c.kind, pan };
  });
  sound.engine(best.volume, best.effort, best.kind, best.pan);
}

function updateHud(own: Body | null, thrown: GrenadeRow[], scoped: boolean): void {
  if (!net?.latest) return;
  const team = myTeam();
  const { s: rows, phase } = net.latest;
  const mine = predictor.soldier;
  const enemies = rows.filter((r) => roster(r[0])?.team !== team && r[7] === Life.Active).length;
  hud.updateSquad(mySquad(), rows, net.players, mine, (id) => orders.isPicked(id), (id) => net?.orderOf(id) ?? "follow", colorOf);
  const ride = own && currentRide(mine ?? undefined);
  const driving = ride?.seat === 0;
  const duty = ride && dutyOf(ride.kind, ride.seat);
  const armed = duty && !duty.turret && (driving || duty.shut) ? null : own;
  hud.updateWeapon(own && mine !== null ? outfitOf(mine) : null, armed, scoped ? gunIn(outfitOf(mine!), own!.slot).aimFov : cam.fov, armed && !scoped ? reticleOffset(armed) : null, armed && mountedPanel(armed));
  if (ride && !armed) hud.updateDriving(VEHICLES[ride.kind].name, carViews[ride.id]?.speed ?? 0, net.latest.v[ride.id][10], countFlats(net.latest.v[ride.id][13]));
  const foes = states.filter((s, i) => roster(i)?.team !== team && !s.hidden);
  const heard = own ? net.heard.map(([turn, d]) => heardSpot(own, turn, d)) : [];
  hud.drawThreat(own && { ...own, yaw: controls.yaw }, [...foes, ...heard]);
  hud.setAlarm(net.latest?.alarm ?? null);
  hud.setStatus(waveLine() ?? sandboxLine(enemies) ?? `Enemies left: ${enemies}${enemyMood()}`, scoreLine(), net.size === ALONE ? "" : `Room ${net.room}, ${net.players.length} online`);
  hud.setBanner(phase !== "playing" ? roundBanner(team) : own || commander.open ? waveBanner() : "");
  hud.setDeath(phase === "playing" && isDown() ? deathNotes() : null);
  hud.offerReplay(replayOffered());
  board.update({ free: commander.open ? commander.paused : !controls.captured && !planner.open && !gear.open, held: controls.scoreboard || commander.scoreboard });
  const danger = own && thrown.some(([, x, , z]) => Math.hypot(x - own.x, z - own.z) < GRENADE_BLAST.radius + 1);
  hud.setPrompt(commander.open ? commander.prompt : danger ? "Grenade!" : promptFor(own, mine));
}

function mountedPanel(own: Body) {
  const turret = predictor.ride?.duty.turret;
  if (turret) {
    const { kind, id } = currentRide(predictor.soldier ?? undefined)!;
    const ammo = turret.blast && own.cooldown > 0 ? `Loading ${Math.ceil(own.cooldown)}` : "Ready";
    return { name: `${VEHICLES[kind].name} ${turret.label}`, ammo, hp: net!.latest!.v[id][10], reticle: true, packs: false };
  }
  const post = predictor.post && currentPost(predictor.soldier);
  if (!post) return null;
  const { label, fires } = KITS[post.gun.kind];
  return { name: `Mounted ${label}`, ammo: post.rounds ? String(post.rounds) : "Empty", hp: post.row[8], reticle: fires.gun !== undefined, packs: true };
}

const meter: { sinceShot: number; next: number; noise: number; you: Presence | null } = { sinceShot: Infinity, next: 0, noise: 0, you: null };

/** Shows the player how easy they are to see and hear, by the same rules the enemies go by. */
function updateMeter(dt: number, own: Body | null, ride: { driving: boolean; speed: number } | null): void {
  meter.sinceShot += dt;
  meter.next -= dt;
  if (meter.next > 0) return;
  meter.next = 0.1;
  if (!own) {
    meter.you = null;
    return hud.updateMeter(null);
  }
  const speed = Math.hypot(own.vx, own.vz);
  // Silencers hide the flash, except on guns that aren't our own.
  const silenced = isSilenced(outfitOf(predictor.soldier!)) && !predictor.post && !predictor.ride?.duty.turret;
  const flashed = !silenced && meter.sinceShot < STEALTH.flash;
  const torch = controls.torch;
  const dark = isDark(map);
  const engine = ride?.driving ? STEALTH.engine + Math.abs(ride.speed) * STEALTH.engineSpeed : 0;
  const steps = ride ? engine : footNoise(map, own);
  const reach = meter.sinceShot < 0.4 ? (silenced ? silencedReach(gunIn(outfitOf(predictor.soldier!), own.slot).calibre) : ALERT.hearing) : steps;
  // Falls off slowly enough to read.
  meter.noise = Math.max((reach / ALERT.hearing) * climateOf(map).hearing, meter.noise - 0.08);
  meter.you = {
    stands: standsOut(map, { x: own.x, y: own.y + eyeHeight(own.stance) * 0.7, z: own.z }, { stance: own.stance, speed: ride ? 0 : speed, flashed, torch }),
    hidden: !ride && isHidden(map, own, own.stance, speed, flashed || (torch && dark)),
    noise: steps,
  };
  hud.updateMeter({
    seen: meter.you.stands / STEALTH.sprint,
    noise: net?.mode === "coop" ? Math.min(1, meter.noise) : null,
    hidden: meter.you.hidden,
  });
}

/** Where to light the threat ring for an enemy we only know roughly. */
function heardSpot(own: Body, turn: number, d: number) {
  const a = (turn * Math.PI) / 4;
  return { x: own.x - Math.sin(a) * d, z: own.z - Math.cos(a) * d, life: Life.Active };
}

function sandboxLine(enemies: number): string | null {
  return net?.sandbox ? `Debug map. Enemies: ${enemies}${enemyMood()}` : null;
}

function waveLine(): string | null {
  const wave = net?.latest?.wave;
  if (!wave) return null;
  if (wave.next !== null) return `Wave ${wave.n + 1} in ${wave.next} s`;
  return `Wave ${wave.n}. Enemies left: ${wave.left}`;
}

/** How much the enemies in a mission know, in a word. */
function enemyMood(): string {
  const moods = net?.latest?.a.map((a) => MOODS[a[4]]) ?? [];
  if (moods.includes("watching")) return ". Alert";
  if (moods.includes("hunting") || moods.includes("confused")) return ". Searching";
  if (net?.latest?.w.some(([, posture]) => posture === 2)) return ". On alert";
  return net?.latest?.w.length ? ". Wary" : "";
}

/** The last wave announced, and until when its banner stays. */
const announced = { n: 0, until: 0 };

function waveBanner(): string {
  const wave = net?.latest?.wave;
  if (!wave) return "";
  if (wave.next !== null) {
    if (wave.n === 0) return "Get ready for the first wave";
    // Say how it went, then leave the view clear until the next one is close.
    if (wave.next > WAVES.pause - 5) return `Wave ${wave.n} beaten`;
    return wave.next <= 5 ? `Wave ${wave.n + 1} in ${wave.next}` : "";
  }
  if (announced.n !== wave.n) {
    announced.n = wave.n;
    announced.until = performance.now() + 3000;
    sound.ping();
  }
  return performance.now() < announced.until ? `Wave ${wave.n}` : "";
}

function scoreLine(): string {
  if (net?.mode !== "versus" || !net.latest) return "";
  const { score, left } = net.latest;
  const clock = left === null ? "" : `   ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
  return `${TEAM_NAMES[0]} ${score[0]}   ${TEAM_NAMES[1]} ${score[1]}${clock}`;
}

function roundBanner(team: Team): string {
  if (!net?.latest) return "";
  const { phase, over, score } = net.latest;
  const lost = net.roster.filter((r) => r.team === team).length > 1 ? "Squad lost" : "Soldier lost";
  if (net.mode === "waves") return `${lost} on wave ${score[0]}`;
  if (net.mode === "coop") return phase === "won0" ? "Area secured" : lost;
  if (over && score[0] === score[1]) return "Match drawn";
  if (over) return score[team] > score[team === 0 ? 1 : 0] ? "Match won" : "Match lost";
  return phase === "draw" ? "Round drawn" : phase === `won${team}` ? "Round won" : "Round lost";
}

/** What someone whose soldier fell can do, and what might bring that soldier back. */
function deathNotes(): { hint: string; note: string } {
  const { s } = net!.latest!;
  const standing = s.filter((r) => roster(r[0])?.team === myTeam() && r[7] === Life.Active);
  const hint = standing.some((r) => r[10] === 0) ? "Tab to switch" : "Nobody left to switch to";
  if (s[predictor.soldier!][7] === Life.Downed) return { hint, note: standing.length > 0 ? "A teammate can still revive you" : "" };
  if (net!.mode === "coop") return { hint, note: "" };
  return { hint, note: net!.mode === "waves" ? "Back up after this wave" : "Back up next round" };
}

function promptFor(own: Body | null, mine: number | null): string {
  if (!own || mine === null || !net?.latest) return "";
  // The panel with the way back in is open.
  if (!controls.captured) return "";
  const ride = currentRide(mine);
  if (ride) {
    const row = net.latest.v[ride.id];
    if (row[11] === VehicleStatus.Burning) return "It's going to blow! G to get out";
    if (isOverturned(poseOf(row))) return "G to get out";
    const atWheel = row[12][0];
    const free = atWheel === null || net.latest.s[atWheel]?.[10] === 0;
    if (ride.seat > 0) return free ? "Space to take the wheel" : "";
    const { turret } = VEHICLES[ride.kind];
    const gunner = turret && row[12][turret.seat];
    return turret && (gunner === null || net.latest.s[gunner!]?.[10] === 0) ? `R to man the ${turret.label}` : "";
  }
  if (own.knock > 0) return "Knocked down";
  const progress = net.latest.s[mine]?.[12] ?? 0;
  if (own.hold === Grip.Held) return progress > 0 ? `Breaking free ${Math.round(progress * 100)}%` : "Hold G to break free";
  if (own.hold === Grip.Holding) {
    if (progress > 0) return `Choking ${Math.round(progress * 100)}%`;
    return has(own.buttons, Button.Aim) ? "Fire past your prisoner" : "Hold G to choke. Fire to shoot them. Aim to shoot past them. X to let go";
  }
  if (own.hold === Grip.Hauling) {
    const body = states[net.latest.j.find(([id, kind]) => id === mine && JOBS[kind] === "drag")?.[6] ?? -1];
    return body && isTuckedAway(map, body) ? "Hidden. G to let go" : "G to let go";
  }
  if (predictor.post) return progress > 0 ? `Packing up ${Math.round(progress * 100)}%` : "";
  if (progress > 0) return `Treating ${Math.round(progress * 100)}%`;
  const near = vehiclePrompt(own) || bodyPrompt(own) || armsPrompt(own, mine);
  const medic = roster(mine)?.role === "medic";
  for (const r of net.latest.s) {
    if (r[0] === mine || roster(r[0])?.team !== myTeam()) continue;
    if (Math.hypot(r[1] - own.x, r[3] - own.z) > 1.8) continue;
    if (r[7] === Life.Downed) return `Hold G to revive ${label(r[0])}`;
    if (near) continue;
    if (medic && r[7] === Life.Active && r[9] < 100) return `Hold G to heal ${label(r[0])}`;
  }
  return grabPrompt(own, mine) || near || coverPrompt(own);
}

/** Whether G would take hold of a body, by the same rules as the server. */
function bodyPrompt(own: Body): string {
  if (own.load === 1) return "";
  const me = { ...own, yaw: controls.yaw };
  const dragged = new Set(net!.latest!.j.filter(([, kind, stage]) => JOBS[kind] === "drag" && stage === 1).map((j) => j[6]));
  const open = states.some((s, id) => roster(id)?.team !== myTeam() && !s.hidden && s.life === Life.Dead && !dragged.has(id) && canReachBody(map, me, s));
  return open ? "G to drag the body" : "";
}

/** Whether G would get hold of an enemy, by the same rules as the server. */
function grabPrompt(own: Body, mine: number): string {
  if (own.load === 1 || own.stance === Stance.Prone) return "";
  const alarmed = new Set(net!.alerts.filter((a) => MOODS[a[4]] === "watching").map((a) => a[0]));
  const open = states.some(
    (s, id) => id !== mine && roster(id)?.team !== myTeam() && !s.hidden && s.life === Life.Active && !s.ride && !s.hands && s.grip === 0 &&
      s.knock === 0 && s.dive === 0 && !alarmed.has(id) && isBehind(map, { ...own, yaw: controls.yaw }, s),
  );
  return open ? "G to grab them" : "";
}

function coverPrompt(own: Body): string {
  if (cover.run) return "Space to stop";
  if (cam.scope > SCOPE_UP && !own.cover) return "";
  if (cover.vault) return "Space to vault";
  if (cover.offer) return own.cover ? "Space to move to that cover" : "Space to take cover";
  if (!own.cover) return "";
  // Looking at the cover with no way past it.
  if (own.peek === 0 && has(own.buttons, Button.Aim) && facesCover(own)) return "No clear shot from here";
  return "Space to leave cover";
}

const facesCover = (b: Body) => -Math.sin(controls.yaw) * b.coverX - Math.cos(controls.yaw) * b.coverZ > 0.2;

/** What G does with supply crates and guns here, by the same rules as the server. */
function armsPrompt(own: Body, mine: number): string {
  const { s, k, v } = net!.latest!;
  if (boardable(v, own)) return "";
  const spot = plannedSpot(own, mine);
  if (spot) return spot.problem ?? `G to set up the ${KITS[spot.kind].label}`;
  const guns = k.guns.map((g) => ({ ...gunOfRow(g), gunner: g[10] }));
  const gun = gunInReach(guns, own, ({ gunner }) => gunner === null || (roster(gunner)?.team === myTeam() && s[gunner][10] === 0));
  if (gun) return `G to man the ${KITS[gun.kind].label}`;
  const crate = crateInReach(map, own);
  if (crate < 0) return "";
  return k.stock[crate] > 0 ? `G to take the ${KITS[map.crates[crate].kit].label}` : "This crate is empty";
}

function vehiclePrompt(own: Body): string {
  const row = net?.latest && boardable(net.latest.v, own);
  if (!row) return "";
  const { s } = net!.latest!;
  const name = VEHICLES[VEHICLE_KINDS[row[1]]].called;
  const riders = row[12].filter((id) => id !== null);
  if (riders.some((id) => roster(id)?.team !== myTeam())) return "";
  if (isOverturned(poseOf(row))) return riders.length ? "" : `G to turn the ${name} back over`;
  if (row[12].every((id) => id !== null && s[id][10] !== 0)) return `The ${name} is full`;
  const atWheel = row[12][0];
  const taken = atWheel !== null && (s[atWheel][10] !== 0 || net!.keepsWheel(atWheel));
  return taken ? `G to ride in the ${name}` : `G to drive the ${name}`;
}

// -- Menu --------------------------------------------------------------------------

function randomRoom(): string {
  const letters = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => letters[b % letters.length]).join("");
}

/** When our soldier is down or the squad has lost, and the mission can be watched again. */
const replayOffered = (): boolean =>
  net !== null && net.recorder.ready && (net.phase === "playing" ? isDown() : net.phase === `won${myTeam() === 0 ? 1 : 0}`);

/** Leave the match and watch what was recorded of it. */
async function watchLast(): Promise<void> {
  if (!replayOffered()) return;
  const recording = net!.recorder.finish();
  leaveMatch("Opening the replay");
  try {
    if (recording) await openReplay((await recording).file);
  } catch (error) {
    replayFailed(error);
  }
}

async function openReplay(blob: Blob): Promise<void> {
  const file = await ReplayFile.open(blob);
  const given: MapFile | LevelRef = file.header.map;
  let show: () => void;
  if ("level" in given) show = await openLevel(given.level, given);
  else {
    if (isTooMuch(given)) throw new ReplayError(TOO_MUCH);
    show = () => changeMap(buildMap(given));
  }
  // They joined a match or opened another replay meanwhile.
  if (shown()) return;
  show();
  let changed = false;
  const opened: Replay = new Replay(file, scenery, {
    roster(soldiers) {
      onRoster(soldiers);
      changed = true;
    },
    recruits(soldiers) {
      onRecruits(soldiers);
      changed = true;
    },
    events: onEvents,
    own() {
      // Only now is it known which soldiers are people.
      if (changed) panel.people(opened.roster, myTeam());
      changed = false;
    },
  }, (error) => replay === opened && replayFailed(error));
  replay = opened;
  sound.unlock();
  menu.hidden = true;
  panel.open();
  await opened.jump(0);
}

function closeReplay(message: string): void {
  replay?.stop();
  replay = null;
  panel.close();
  clearViews();
  showMenu(message);
}

function replayFailed(error: unknown): void {
  console.error("The replay stopped", error);
  // They already moved on to a match.
  if (net) return;
  closeReplay(error instanceof ReplayError || (!replay && error instanceof Error) ? error.message : DAMAGED);
}

function watch(blob: Blob): void {
  notice.textContent = "Opening the replay";
  openReplay(blob).catch(replayFailed);
}

const replayCamera = new ReplayCamera(canvas, camera, () => replay !== null);
const panel = new ReplayPanel({
  replay: () => replay,
  camera: replayCamera,
  name: (id) => label(id),
  here: (id) => states[id]?.hidden === false,
  switchDebug,
  close: () => closeReplay(""),
});
const replayList = new ReplayList({ watch, notice: (text) => (notice.textContent = text) });
document.getElementById("replay-offer")!.addEventListener("click", () => void watchLast());

function showMenu(message: string): void {
  signs.reset();
  sound.hush();
  planner.close(false);
  commander.close();
  sandbox.hide();
  seeFrom(0);
  gear.close();
  menu.hidden = false;
  hud.show(false);
  board.reset();
  notice.textContent = message;
  controls.enabled = false;
  document.exitPointerLock();
  // The match left its marks on the map, and may have been on another one.
  void previewMap();
}

/** Address that brings a friend straight into this match, without an account. */
function inviteLink(connection: Connection, { map, squads, conditions, wind }: Pick<JoinOptions, "map" | "squads" | "conditions" | "wind">): string {
  const query = new URLSearchParams({ mode: connection.mode, size: String(connection.size) });
  // In single player it only keeps the choices for when the page is loaded again.
  if (connection.size !== ALONE) query.set("room", connection.room);
  if (connection.mode !== "versus") query.set("difficulty", connection.difficulty);
  if (connection.roles.length < SQUAD_ROLES.length) query.set("roles", connection.roles.join());
  if (squads > 1) query.set("squads", String(squads));
  if (!connection.commanders) query.set("commanders", "off");
  if (map) query.set("map", map);
  for (const [key, chosen] of Object.entries(conditions)) if (chosen) query.set(key, chosen);
  if (wind.speed !== null) query.set("wind", String(wind.speed));
  if (wind.toward !== null) query.set("windway", String(wind.toward));
  if (connection.open) query.set("invite", connection.invite);
  return `${location.origin}/?${query}`;
}

function join(choice: Omit<JoinOptions, "name" | "team" | "invite" | "outfits"> & Partial<JoinOptions>): void {
  localStorage.setItem("name", nameField.value);
  sound.unlock();
  controls.capture();
  net?.close();
  notice.textContent = "";
  board.reset();
  const connection: Connection = new Connection(
    { name: nameField.value, team: null, invite: "", outfits: gear.outfits, ...choice },
    {
      welcome() {
        squad = 0;
        shareLink = inviteLink(connection, choice);
        if (connection.size !== ALONE) roomField.value = connection.room;
        history.replaceState(null, "", shareLink);
      },
      result(match) {
        menuPanel.remember(match);
        board.finished(match);
      },
      notice: (text) => hud.addFeed(text),
      async map(given) {
        const show = "level" in given ? await openLevel(given.level, given) : () => changeMap(buildMap(given));
        if (net !== connection) return null;
        show();
        return scenery;
      },
      props: (changes) => props.apply(changes),
      roster: onRoster,
      recruits: onRecruits,
      own: onOwn,
      events: onEvents,
      closed(reason) {
        if (net !== connection) return;
        net = null;
        clearViews();
        predictor.reconcile(null);
        orders.reset();
        showMenu(reason);
      },
      recorded(recording) {
        keepReplay(recording).then(() => replayList.refresh(), (error: unknown) => {
          console.error("The replay couldn't be kept", error);
          const text = "This browser had no room to keep the replay";
          if (net) hud.addFeed(text);
          else notice.textContent = text;
        });
      },
    },
  );
  net = connection;
  menu.hidden = true;
  hud.show(true);
  controls.enabled = true;
  controls.stance = Stance.Stand;
}

let shareLink = "";

function leaveMatch(message: string): void {
  net?.close();
  net = null;
  clearViews();
  predictor.reconcile(null);
  orders.reset();
  showMenu(message);
}

const board = new Board({
  net: () => net,
  resume: resumePlay,
  toggleCommand() {
    commander.paused = false;
    net?.command(!commander.open);
  },
  leave: () => leaveMatch(""),
  link: () => shareLink,
});

/** Guns and looks for our squad. The match goes on while it is open. */
const gear: Gear = new Gear({
  stage: () => ({ biome: map.biome, team: myTeam(), versus: net?.mode === "versus" }),
  note() {
    if (!net) return "";
    const later = { coop: "next mission", waves: "after the wave", versus: "next round" }[net.mode];
    return `The soldier you play gets this, and so do the AI soldiers if you lead the squad. Anyone who already fired or was hit changes ${later}.`;
  },
  closed(outfits, changed) {
    if (!net) {
      menu.hidden = false;
      pictured = false;
      return;
    }
    if (changed) net.chooseOutfits(outfits);
    hud.show(true);
    resumePlay();
  },
});
function openGear(): void {
  if (net) {
    controls.suspend();
    hud.show(false);
  } else menu.hidden = true;
  gear.show();
}
for (const id of ["open-gear", "board-gear"]) document.getElementById(id)!.addEventListener("click", openGear);

const menuPanel = new Menu({
  notice: (text) => (notice.textContent = text),
  joinListed: ({ room, mode, difficulty }) => join({ room, mode, difficulty, size: null, roles: SQUAD_ROLES, squads: 1, map: "", conditions: AS_MADE, wind: { speed: null, toward: null }, visit: "listed", ownSquad: chosen().ownSquad, command: chosen().command, commanders: true }),
  openReplays: () => replayList.refresh(),
  openSetup() {
    const versus = menu.querySelector<HTMLInputElement>('[name="mode"][value="versus"]')!;
    if (menuPanel.screen === "solo" && versus.checked) menu.querySelector<HTMLInputElement>('[name="mode"][value="coop"]')!.checked = true;
    showChoices(sizeField.value);
  },
  openPublic: () => join({ ...chosen(), room: randomRoom(), visit: "public" }),
});

const chosenWind = (): JoinOptions["wind"] => windChoice(new URLSearchParams({ wind: windField.value, windway: windWayField.value }));

const chosenConditions = (): Conditions => conditionsIn(new URLSearchParams({ time: timeField.value, weather: weatherField.value }));

/** What Single player or Host a match says. */
function chosen(): Omit<JoinOptions, "room" | "name" | "invite" | "outfits"> {
  const data = new FormData(menu);
  const team = data.get("team");
  const mode = MODES.find((m) => m === data.get("mode")) ?? "coop";
  const both = { mode, difficulty: difficultyOf(difficultyField.value), map: mapField.value, conditions: chosenConditions(), wind: chosenWind() };
  if (both.map === SANDBOX_ID) {
    return { ...both, mode: "coop", size: ALONE, roles: SQUAD_ROLES, squads: 1, visit: "private", ownSquad: true, command: true, commanders: true, team: null };
  }
  if (menuPanel.screen === "solo") {
    const command = data.get("place") === "command";
    const squads = command ? Number(data.get("squads")) : 1;
    return { ...both, size: ALONE, roles: squadPicker.roles, squads, visit: "private", ownSquad: true, command, commanders: true, team: null };
  }
  return {
    ...both,
    size: matchSize(mode, sizeField.value),
    roles: SQUAD_ROLES,
    squads: 1,
    visit: data.get("visit") === "public" ? "public" : "private",
    ownSquad: data.get("squad") !== "",
    command: data.get("squad") === "command",
    commanders: commandersField.checked,
    team: mode === "versus" && team ? (Number(team) as Team) : null,
  };
}

const linkedRoom = query.get("room");
if (linkedRoom !== null) {
  roomField.value = linkedRoom.toUpperCase();
  menuPanel.show("multiplayer");
}
nameField.value = localStorage.getItem("name") ?? "";
const linkedMode = MODES.find((m) => m === query.get("mode"));
if (linkedMode) menu.querySelector<HTMLInputElement>(`[name="mode"][value="${linkedMode}"]`)!.checked = true;

const commandersField = document.querySelector<HTMLInputElement>("#commanders")!;
commandersField.checked = query.get("commanders") !== "off";

const linkedSquads = squadCount(ALONE, query.get("squads"));
menu.querySelector<HTMLInputElement>(`[name="squads"][value="${linkedSquads}"]`)!.checked = true;
if (linkedSquads > 1) menu.querySelector<HTMLInputElement>('[name="place"][value="command"]')!.checked = true;
const squadPicker = new SquadPicker(squadRoles(ALONE, query.get("roles")));

viewField.checked = eyes.wanted;
viewField.addEventListener("change", () => chooseView(viewField.checked));

const goreField = document.querySelector<HTMLInputElement>("#gore")!;
goreField.checked = goreIsOn();
goreField.addEventListener("change", () => setGore(goreField.checked));

const assetsField = document.querySelector<HTMLSelectElement>("#assets")!;
assetsField.replaceChildren(...ASSET_SETS.map(({ id, name }) => new Option(name, id)));
assetsField.value = chosenSet().id;
assetsField.closest<HTMLElement>(".box")!.hidden = !CONVERTED;
assetsField.addEventListener("change", () => {
  chooseSet(assetsField.value);
  sessionStorage.setItem(RETURN_TO, menuPanel.screen);
  // Everything made so far wears the old one.
  location.reload();
});
const returnTo = sessionStorage.getItem(RETURN_TO);
if (returnTo !== null) {
  sessionStorage.removeItem(RETURN_TO);
  menuPanel.show(returnTo);
}

debugField.checked = debugIsOn();
debugField.addEventListener("change", () => setDebug(debugField.checked));

document.getElementById("resolutions")!.replaceChildren(
  ...RESOLUTIONS.map((lines) => {
    const pick = make("input", "");
    Object.assign(pick, { type: "radio", name: "lines", value: String(lines), checked: lines === chosenLines() });
    pick.addEventListener("change", () => {
      chooseLines(lines);
      resize();
    });
    return make("label", "pick", pick, make("span", ""));
  }),
);

graphicsMenu(() => void previewMap());

const linkedWind = windChoice(query);
const TIMES_OF_DAY = Object.entries(TIME_NAMES);
const WEATHER_NAMES = WEATHERS.map((w) => [w, CLIMATES[w].name] as const);
for (const [field, list, linked] of [
  [timeField, TIMES_OF_DAY, linkedConditions.time], [weatherField, WEATHER_NAMES, linkedConditions.weather],
  [windField, WIND_SPEEDS, linkedWind.speed], [windWayField, WIND_WAYS, linkedWind.toward],
] as const) {
  field.replaceChildren(new Option("As on the map", ""), ...list.map(([value, text]) => new Option(text, String(value), false, value === linked)));
}

const linkedDifficulty = difficultyOf(query.get("difficulty"));
difficultyField.replaceChildren(
  ...DIFFICULTIES.map((d) => {
    const { carriers, grenades: [least, most] } = HARDNESS[d];
    const each = most === 1 ? "1 grenade" : `${least === most ? most : `${least} to ${most}`} grenades each`;
    return new Option(`${DIFFICULTY_NAMES[d]}: ${Math.round(carriers * 100)}% carry ${each}`, d, false, d === linkedDifficulty);
  }),
);

const sides = document.querySelector<HTMLElement>("#sides")!;
/** Each mode has its own sizes. */
function showChoices(asked: unknown): void {
  const { mode } = chosen();
  sides.hidden = mode !== "versus";
  difficultyField.parentElement!.hidden = mode === "versus";
  const size = matchSize(mode, asked);
  sizeField.replaceChildren(
    ...MATCH_SIZES.filter((n) => n >= DEFAULT_SIZE[mode]).map(
      (n) => new Option(mode === "versus" ? `${n}, ${n / 2} on each side` : `${n}`, String(n), false, n === size),
    ),
  );
}
menu.addEventListener("change", (e) => {
  if (e.target instanceof HTMLInputElement && e.target.name === "mode") showChoices(sizeField.value);
});
showChoices(query.get("size"));

let savedMaps: MapInfo[] = [];
const reportButton = document.querySelector<HTMLButtonElement>("#report-map")!;
const showReport = () => {
  const map = savedMaps.find((m) => m.id === mapField.value);
  reportButton.hidden = !map || map.mine || menuPanel.me.account === null;
};
reportButton.addEventListener("click", () => {
  reportMap(mapField.value).then(
    () => (notice.textContent = "Thanks. The map was reported."),
    (error: unknown) => (notice.textContent = error instanceof Error ? error.message : "The report couldn't be sent."),
  );
});
mapField.addEventListener("change", showReport);
/** The debug map has one way to play it, so the choices about that go. */
const followMap = () => menu.classList.toggle("sandbox", mapField.value === SANDBOX_ID);
mapField.addEventListener("change", followMap);
menuPanel.loadAccount().then(showReport, (error: unknown) => console.error("Couldn't load the account", error));

document.getElementById("level-editor")!.hidden = !AT_HOME;
fillMapMenu(mapField, linkedMap).then((maps) => {
  savedMaps = maps;
  showReport();
  followMap();
  if (!shown() && mapField.value !== firstMap) void previewMap();
}, (error: unknown) => {
  console.error("Couldn't list saved maps", error);
  notice.textContent = "Saved maps couldn't be loaded. The built-in maps still work.";
});
followMap();
const mapNote = document.querySelector<HTMLElement>("#menu-map")!;
mapNote.textContent = mapField.selectedOptions[0]?.text ?? "";
/** Counts the pictures asked for, so that a slow one never replaces a newer one. */
let picturing = 0;
/** Takes a picture of the chosen map for behind the menu. */
async function previewMap(): Promise<void> {
  const id = mapField.value;
  const name = mapField.selectedOptions[0]?.text ?? "";
  mapNote.textContent = `Loading ${name}`;
  let problem = "";
  const request = ++picturing;
  const conditions = chosenConditions();
  try {
    let show: () => void;
    if (isLevelId(id)) show = await openLevel(id, under<LevelRef>({ name, level: id }, conditions));
    else {
      const file = await fetchMap(id);
      show = isLevelEdit(file) ? await openLevel(file.level, under<LevelRef>({ name, level: file.level, edit: file }, conditions)) : () => changeMap(windIn(buildMap(under(file, conditions))));
    }
    if (!shown() && request === picturing) show();
  } catch (error) {
    problem = error instanceof Error ? error.message : "That map couldn't be loaded";
  }
  if (shown() || request !== picturing) return;
  mapNote.textContent = name;
  // Why the match ended matters more.
  notice.textContent ||= problem;
}
let previewing = 0;
for (const field of [mapField, timeField, weatherField]) {
  field.addEventListener("change", () => {
    notice.textContent = "";
    // Levels take a while to load, so wait until the choice settles.
    clearTimeout(previewing);
    previewing = window.setTimeout(() => void previewMap(), 250);
  });
}

menu.addEventListener("submit", (e) => {
  e.preventDefault();
  // Enter in a field elsewhere means nothing.
  if (menuPanel.screen === "solo" || menuPanel.screen === "host") return join({ ...chosen(), room: randomRoom() });
  if (menuPanel.screen !== "multiplayer") return;
  const room = roomField.value.trim().toUpperCase();
  if (!isRoomCode(room)) {
    notice.textContent = "Room codes are 4 to 12 letters or numbers.";
    return;
  }
  join({ ...chosen(), room, invite: query.get("invite") ?? "" });
});

function resize(): void {
  renderer.setPixelRatio(drawnRatio());
  renderer.setSize(innerWidth, innerHeight, false);
  // Changing the size wipes the canvas.
  pictured = false;
  document.querySelectorAll("#resolutions span").forEach((label, i) => (label.textContent = describe(RESOLUTIONS[i])));
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
}
addEventListener("resize", resize);
canvas.addEventListener("webglcontextrestored", () => (pictured = false));
resize();
requestAnimationFrame(frame);

if (import.meta.env.DEV) {
  // Lets the browser check read the match and drive the camera.
  Object.assign(window, {
    debug: {
      get net() { return net; },
      get replay() { return replay; },
      get states() { return states; },
      get cars() { return carViews; },
      get soldiers() { return views; },
      get predictor() { return predictor; },
      get scene() { return scene; },
      get zones() { return zones; },
      get scenery() { return scenery; },
      get sceneryView() { return sceneryView; },
      get gore() { return gore; },
      get holes() { return holes; },
      get effects() { return effects; },
      get lights() { return lights; },
      lens,
      get eyes() { return eyes; },
      onEvents, commander, spotter,
      controls, renderer, camera,
    },
  });
}
