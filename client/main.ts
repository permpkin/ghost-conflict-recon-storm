import * as THREE from "three";
import { createDesertMap, raycastWorld } from "../shared/map";
import { aimDirection, damp, pointAlong } from "../shared/math";
import { type GameEvent, isRoomCode, type Mode, type OwnState, type RosterEntry, type Team } from "../shared/protocol";
import {
  type Body,
  Button,
  DT,
  eyeHeight,
  gunDirection,
  has,
  Life,
  sideOf,
  sightOrigin,
  Stance,
  WEAPONS,
} from "../shared/soldier";
import { cellBox, Scenery } from "../shared/scenery";
import { Controls } from "./controls";
import { Effects } from "./effects";
import { Hud } from "./hud";
import { Connection } from "./net";
import { SquadOrders } from "./orders";
import { Predictor } from "./prediction";
import { buildScene, moveSun } from "./scene";
import { SceneryView } from "./scenery-view";
import { type SoldierState, SoldierView } from "./soldier-view";
import { Sound } from "./sound";

const BASE_FOV = 58;

const canvas = document.querySelector<HTMLCanvasElement>("#view")!;
const menu = document.querySelector<HTMLFormElement>("#menu")!;
const nameField = document.querySelector<HTMLInputElement>("#name")!;
const roomField = document.querySelector<HTMLInputElement>("#room")!;
const notice = document.querySelector<HTMLElement>("#notice")!;

const map = createDesertMap();
const { scene, sun } = buildScene(map);
const scenery = new Scenery(map);
const sceneryView = new SceneryView(scene, scenery);
sceneryView.debris.start().catch((error: unknown) => {
  // The match still works: damage is decided by the server, only the loose pieces are missing.
  console.error("Debris physics didn't load", error);
});
const camera = new THREE.PerspectiveCamera(BASE_FOV, 1, 0.08, 900);
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
renderer.shadowMap.enabled = true;

const hud = new Hud();
const effects = new Effects(scene);
const sound = new Sound();
let net: Connection | null = null;
let views: SoldierView[] = [];
let states: SoldierState[] = [];
let seq = 0;
let owed = 0;
let lastFrame = performance.now();

const roster = (id: number): RosterEntry | undefined => net?.roster[id];
const predictor = new Predictor(map, (id) => roster(id)?.role ?? "assault");
const myTeam = (): Team => net?.players.find((p) => p.id === net?.you)?.team ?? 0;

const controls = new Controls(canvas, {
  pickSoldier(slot) {
    const mate = net?.roster.filter((r) => r.team === myTeam())[slot];
    if (mate) net?.switchTo(mate.id);
  },
  nextSoldier() {
    if (!net?.latest) return;
    const free = net.latest.s.filter(
      (r) => roster(r[0])?.team === myTeam() && r[7] === Life.Active && (r[10] === 0 || r[0] === predictor.soldier),
    );
    const at = free.findIndex((r) => r[0] === predictor.soldier);
    const next = free[(at + 1) % free.length];
    if (next && next[0] !== predictor.soldier) net.switchTo(next[0]);
  },
  orderKey: (state) => orders.key(state),
  scroll: (direction) => orders.scroll(direction),
});

const orders = new SquadOrders(scene, {
  map,
  net: () => net,
  mine: () => predictor.soldier,
  team: () => myTeam(),
  name: (id) => label(id),
  alert: () => sound.ping(),
});

// -- Network events ------------------------------------------------------------

function onRoster(soldiers: RosterEntry[]): void {
  for (const v of views) scene.remove(v.group);
  views = soldiers.map((r) => new SoldierView(r, map, net?.mode === "versus"));
  scene.add(...views.map((v) => v.group));
  hud.buildSquad(soldiers, myTeam());
  predictor.reconcile(null);
  orders.reset();
}

function onOwn(state: OwnState | null): void {
  if (!predictor.reconcile(state) || !state) return;
  controls.yaw = state.yaw;
  controls.pitch = state.pitch;
  controls.stance = state.stance;
}

const label = (id: number): string => {
  const human = net?.players.find((p) => p.id === net?.latest?.s[id]?.[10]);
  return human?.name ?? roster(id)?.name ?? "Unknown";
};

function onEvents(events: GameEvent[]): void {
  for (const e of events) {
    switch (e.k) {
      case "shot": {
        const view = views[e.id];
        const mine = e.id === predictor.soldier;
        const from = view ? view.muzzleWorld() : new THREE.Vector3(...e.from);
        const to = new THREE.Vector3(...e.to);
        if (!mine) {
          view?.fired();
          playShot(e.id, from);
        }
        effects.shot(from, to, e.hit);
        sceneryView.shot(from, to, e.hit, WEAPONS[roster(e.id)?.role ?? "assault"].damage);
        break;
      }
      case "hit": {
        views[e.id]?.struck({
          zone: e.zone,
          at: new THREE.Vector3(...e.at),
          dir: new THREE.Vector3(...e.dir),
          force: e.force,
        });
        if (e.by === predictor.soldier) hud.hit();
        break;
      }
      case "down":
        if (e.id === e.by) hud.addFeed(e.dead ? `${label(e.id)} died` : `${label(e.id)} went down`);
        else hud.addFeed(`${label(e.by)} ${e.dead ? "killed" : "downed"} ${label(e.id)}`);
        break;
      case "blast": {
        const at = new THREE.Vector3(e.at.x, e.at.y, e.at.z);
        const { distance, pan } = heardAt(at);
        sceneryView.blast(at, e.radius);
        effects.explosion(at, distance);
        sound.explosion(distance, pan);
        break;
      }
      case "break": {
        const { x, y, z, kind } = cellBox(scenery.pieces[e.piece], e.cells[0] ?? e.fell[0]);
        const at = new THREE.Vector3(x, y, z);
        const { distance, pan } = heardAt(at);
        const heavy = kind === "wall" || kind === "brick" || kind === "sandbag" || kind === "trunk";
        if (heavy) effects.dust(at, e.cells.length + e.fell.length);
        sound.crumble(heavy, distance, pan);
        break;
      }
      case "bump":
        sceneryView.bump(e);
        break;
      case "revived":
        hud.addFeed(`${label(e.by)} revived ${label(e.id)}`);
        break;
    }
  }
}

function heardAt(at: THREE.Vector3): { distance: number; pan: number } {
  const to = at.clone().sub(camera.position);
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
  const distance = to.length();
  return { distance, pan: distance > 1 ? to.normalize().dot(right) : 0 };
}

function playShot(id: number, at: THREE.Vector3): void {
  const { distance, pan } = heardAt(at);
  sound.shot(roster(id)?.role ?? "assault", distance, pan);
}

// -- Frame loop ------------------------------------------------------------------

function tick(): void {
  if (!net?.latest) return;
  const input = { seq: ++seq, ...controls.read() };
  const s = predictor.soldier;
  // The server applies Use as "stand still", so predict it the same way.
  const using = s !== null && has(input.buttons, Button.Use) && (net.latest.s[s]?.[12] ?? 0) > 0;
  const fired = predictor.apply(
    using ? { ...input, mx: 0, mz: 0, buttons: input.buttons & ~Button.Fire } : input,
  );
  net.sendInput(input);
  if (fired && s !== null) {
    views[s]?.fired();
    playShot(s, camera.position);
  }
}

const cam = { side: 1, eye: 1.62, back: 2.5, fov: BASE_FOV, yaw: 0, pitch: 0 };

/** Share of a hit's twist that also turns the view. The rest shows as the reticle being thrown off. */
const VIEW_TWIST = 0.35;

function placeCamera(body: Body, aimFov: number, dt: number): void {
  const aiming = has(controls.read().buttons, Button.Aim);
  cam.side = damp(cam.side, sideOf(body.buttons), 12, dt);
  // Ease stance changes. Leaning and falling are already smooth in the simulation.
  cam.eye = damp(cam.eye, eyeHeight(body.stance), 9, dt);
  cam.back = damp(cam.back, aiming ? 1.5 : 2.5, 11, dt);
  cam.fov = damp(cam.fov, aiming ? aimFov : BASE_FOV, 12, dt);
  const yaw = controls.yaw + body.twist * VIEW_TWIST;
  const pitch = controls.pitch + body.tilt * VIEW_TWIST;
  const start = sightOrigin(map, { ...body, yaw: controls.yaw }, cam.side);
  start.y += cam.eye - eyeHeight(body.stance);
  const forward = aimDirection(yaw, pitch);
  const back = { x: -forward.x, y: -forward.y, z: -forward.z };
  const wall = raycastWorld(map, start, back, cam.back + 0.25);
  const p = pointAlong(start, back, wall ? Math.max(0, wall.t - 0.25) : cam.back);
  camera.position.set(p.x, p.y, p.z);
  camera.rotation.set(pitch, yaw, -body.lean * 0.05, "YXZ");
  camera.updateMatrixWorld();
  // Slow the mouse to match the zoom.
  controls.zoom = Math.tan((cam.fov * Math.PI) / 360) / Math.tan((BASE_FOV * Math.PI) / 360);
}

/** Screen offset from the centre to where the gun is really pointing. */
function reticleOffset(body: Body): { x: number; y: number } {
  const aim = { ...body, yaw: controls.yaw, pitch: controls.pitch };
  const far = pointAlong(sightOrigin(map, aim, cam.side), gunDirection(aim), 60);
  const p = new THREE.Vector3(far.x, far.y, far.z).project(camera);
  if (body.twist === 0 && body.tilt === 0) return { x: 0, y: 0 };
  return { x: (p.x * innerWidth) / 2, y: (-p.y * innerHeight) / 2 };
}

const sightLine = (body: Body) => ({
  from: sightOrigin(map, { ...body, yaw: controls.yaw }, cam.side),
  dir: aimDirection(controls.yaw, controls.pitch),
});

/** Slow orbit for the menu and for players waiting on a revive. */
function orbitCamera(x: number, y: number, z: number, now: number): void {
  const a = now / 9000;
  camera.position.set(x + Math.sin(a) * 9, y + 4.5, z + Math.cos(a) * 9);
  camera.lookAt(x, y + 1, z);
  cam.fov = BASE_FOV;
}

function frame(now: number): void {
  requestAnimationFrame(frame);
  const dt = Math.min((now - lastFrame) / 1000, 0.25);
  lastFrame = now;
  owed = Math.min(owed + dt, DT * 6);
  while (owed >= DT) {
    owed -= DT;
    tick();
  }

  const own = predictor.view(owed / DT, dt);
  states = net?.sample() ?? [];
  const mine = predictor.soldier;
  if (own && mine !== null && states[mine]) {
    states[mine] = {
      ...states[mine],
      x: own.x,
      y: own.y,
      z: own.z,
      yaw: controls.yaw,
      pitch: controls.pitch,
      stance: own.stance,
      buttons: own.buttons,
      reloading: own.reloading > 0,
      lean: own.lean,
      twist: own.twist,
      tilt: own.tilt,
      stagger: own.stagger,
      knock: own.knock,
      coverX: own.coverX,
      coverZ: own.coverZ,
    };
  }
  views.forEach((v, i) => states[i] && v.update(dt, states[i]));
  sceneryView.update(dt, states);

  const alive = own && mine !== null && states[mine]?.life === Life.Active;
  if (alive) {
    placeCamera(own, WEAPONS[roster(mine)?.role ?? "assault"].aimFov, dt);
  } else {
    const focus = states.find((s, i) => roster(i)?.team === myTeam() && s.life !== Life.Dead);
    orbitCamera(focus?.x ?? 0, focus?.y ?? 6, focus?.z ?? 8, now);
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
  const focus = alive ? own : camera.position;
  moveSun(sun, focus.x, focus.y, focus.z);
  effects.update(dt);
  updateHud(alive ? own : null);
  orders.update(camera, alive ? sightLine(own) : null, states);
  renderer.render(scene, camera);
}

function updateHud(own: Body | null): void {
  if (!net?.latest) return;
  const team = myTeam();
  const { s: rows, phase } = net.latest;
  const mine = predictor.soldier;
  const enemies = rows.filter((r) => roster(r[0])?.team !== team && r[7] === Life.Active).length;
  hud.updateSquad(rows, net.roster, net.players, mine, (id) => orders.isPicked(id), (id) => net?.orderOf(id) ?? "follow");
  hud.updateWeapon(own && mine !== null ? (roster(mine)?.role ?? null) : null, own, cam.fov, own ? reticleOffset(own) : null);
  hud.drawThreat(own && { ...own, yaw: controls.yaw }, states.filter((_, i) => roster(i)?.team !== team));
  hud.setStatus(`Enemies left: ${enemies}`, `Room ${net.room}, ${net.players.length} online`);
  hud.setBanner(
    phase === "playing" ? (own ? "" : "You're down. Waiting for a revive") : phase === `won${team}` ? "Area secured" : "Squad lost",
  );
  hud.setPrompt(promptFor(own, mine));
}

function promptFor(own: Body | null, mine: number | null): string {
  if (!own || mine === null || !net?.latest) return "";
  if (!controls.captured) return "Click to take control";
  if (own.knock > 0) return "Knocked down";
  const progress = net.latest.s[mine]?.[12] ?? 0;
  if (progress > 0) return `Treating ${Math.round(progress * 100)}%`;
  const medic = roster(mine)?.role === "medic";
  for (const r of net.latest.s) {
    if (r[0] === mine || roster(r[0])?.team !== myTeam()) continue;
    if (Math.hypot(r[1] - own.x, r[3] - own.z) > 1.8) continue;
    if (r[7] === Life.Downed) return `Hold G to revive ${label(r[0])}`;
    if (medic && r[7] === Life.Active && r[9] < 100) return `Hold G to heal ${label(r[0])}`;
  }
  return "";
}

// -- Menu --------------------------------------------------------------------------

function randomRoom(): string {
  const letters = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => letters[b % letters.length]).join("");
}

function showMenu(message: string): void {
  menu.hidden = false;
  hud.show(false);
  notice.textContent = message;
  controls.enabled = false;
  document.exitPointerLock();
}

function join(mode: Mode, room: string, name: string): void {
  net?.close();
  notice.textContent = "";
  const connection: Connection = new Connection(
    scenery,
    { mode, room, name },
    {
      roster: onRoster,
      own: onOwn,
      events: onEvents,
      closed(reason) {
        if (net !== connection) return;
        net = null;
        for (const v of views) scene.remove(v.group);
        views = [];
        predictor.reconcile(null);
        orders.reset();
        showMenu(reason);
      },
    },
  );
  net = connection;
  menu.hidden = true;
  hud.show(true);
  controls.enabled = true;
  controls.stance = Stance.Stand;
  history.replaceState(null, "", `?room=${room}&mode=${mode}`);
}

const query = new URLSearchParams(location.search);
roomField.value = query.get("room")?.toUpperCase() ?? randomRoom();
nameField.value = localStorage.getItem("name") ?? "";
if (query.get("mode") === "versus") menu.querySelector<HTMLInputElement>('[value="versus"]')!.checked = true;

menu.addEventListener("submit", (e) => {
  e.preventDefault();
  const room = roomField.value.trim().toUpperCase();
  if (!isRoomCode(room)) {
    notice.textContent = "Room codes are 4 to 12 letters or numbers.";
    return;
  }
  localStorage.setItem("name", nameField.value);
  sound.unlock();
  controls.capture();
  join(new FormData(menu).get("mode") === "versus" ? "versus" : "coop", room, nameField.value);
});

function resize(): void {
  renderer.setSize(innerWidth, innerHeight, false);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
}
addEventListener("resize", resize);
resize();
requestAnimationFrame(frame);

if (import.meta.env.DEV) {
  // Lets the browser check read the match and drive the camera.
  Object.assign(window, { debug: { get net() { return net; }, controls, predictor, renderer, camera, scene, scenery, sceneryView } });
}
