import * as THREE from "three";
import {
  CRATE_STOCK, type Emplacement, gunMuzzle, KIT_KINDS, type KitKind, KITS, lobTarget, type Shell, setupSpot, stepShell,
} from "../shared/kits";
import { ITEMS } from "../shared/items";
import { type GameMap, terrainHeight } from "../shared/map";
import type { ArmsState, GunRow } from "../shared/protocol";
import { DT } from "../shared/soldier";
import type { Effects } from "./effects";
import { crateModel, type GunModel, gunModel, packModel } from "./kit-models";
import type { SoldierState, SoldierView } from "./soldier-view";
import type { Zones } from "./zones";

const READY = 0xe8c530;
const REFUSED = 0xd5573b;
/** Crates that still hold something show a marker from this far. */
const MARK_RANGE = 45;
const RING_WIDTH = 0.35;
const RING_POINTS = 48;
/** A shell this close to landing can be heard coming down. */
const WHISTLE_SECONDS = 1.3;

export const gunOfRow = (r: GunRow): Emplacement => ({ kind: KIT_KINDS[r[1]], x: r[2], y: r[3], z: r[4], yaw: r[5] });

interface Flight {
  shell: Shell;
  mesh: THREE.Mesh;
  owed: number;
  landsIn: number;
  whistled: boolean;
}

/** Supply crates as a map starts with them. The editor's preview uses this too. */
export function addCrates(zones: Zones, map: GameMap): void {
  const { w, h, d } = ITEMS.supply;
  for (const box of map.boxes) {
    if (box.kind !== "supply") continue;
    const kit = map.crates.find((c) => c.x === box.x && c.z === box.z)!.kit;
    const model = crateModel(kit, w[1], h[1], d[1]);
    model.position.set(box.x, box.y - box.hy, box.z);
    if (box.hz > box.hx) model.rotation.y = Math.PI / 2;
    zones.add(model, box, 2);
  }
}

/** Draws crates, carried kits, guns, the spot where one would go, and shells in the air. */
export class ArsenalView {
  private readonly guns = new Map<number, GunModel & { kick: number }>();
  private readonly marks: THREE.Sprite[];
  private readonly ghosts = new Map<KitKind, THREE.Group>();
  private readonly ghostMaterial = new THREE.MeshBasicMaterial({ color: READY, transparent: true, opacity: 0.4, depthWrite: false });
  private readonly ring: THREE.Mesh;
  private readonly shellMaterial = new THREE.MeshLambertMaterial({ color: 0x2f3328 });
  private readonly shellShape = new THREE.ConeGeometry(0.06, 0.4, 7).translate(0, 0.1, 0);
  private flights: Flight[] = [];

  constructor(
    private readonly scene: THREE.Scene,
    zones: Zones,
    private readonly map: GameMap,
    private readonly effects: Effects,
    private readonly whistle: (at: THREE.Vector3) => void,
  ) {
    addCrates(zones, map);
    const diamond = new THREE.SpriteMaterial({ map: diamondTexture(), color: READY, transparent: true, fog: false, depthWrite: false });
    this.marks = map.crates.map(({ x, y, z }) => {
      const mark = new THREE.Sprite(diamond);
      mark.position.set(x, terrainHeight(map, x, z, y) + 1.5, z);
      mark.scale.setScalar(0.28);
      scene.add(mark);
      return mark;
    });
    const circle = new THREE.BufferGeometry();
    circle.setAttribute("position", new THREE.BufferAttribute(new Float32Array(RING_POINTS * 2 * 3), 3));
    circle.setIndex(Array.from({ length: RING_POINTS }, (_, i) => {
      const [a, b] = [i * 2, ((i + 1) % RING_POINTS) * 2];
      return [a, a + 1, b, b, a + 1, b + 1];
    }).flat());
    const paint = { color: READY, fog: false, depthTest: false, transparent: true, opacity: 0.8, side: THREE.DoubleSide };
    this.ring = new THREE.Mesh(circle, new THREE.MeshBasicMaterial(paint));
    this.ring.frustumCulled = false;
    this.ring.visible = false;
    scene.add(this.ring);
  }

  /** Point each gun where its gunner aims and give the gunner something to hold. Run before drawing soldiers. */
  pose(dt: number, state: ArmsState, states: SoldierState[], views: readonly SoldierView[]): void {
    const live = new Set<number>();
    for (const row of state.guns) {
      const [id, , , , , , yaw, pitch, , , gunner] = row;
      live.add(id);
      const gun = gunOfRow(row);
      let model = this.guns.get(id);
      if (!model) {
        this.guns.set(id, (model = { ...gunModel(gun.kind), kick: 0 }));
        this.scene.add(model.root);
      }
      const s = gunner === null ? undefined : states[gunner];
      const aim = s && !s.hidden ? s : { yaw, pitch };
      const { lob } = KITS[gun.kind].fires;
      model.kick *= Math.exp(-16 * dt);
      model.root.position.set(gun.x, gun.y, gun.z);
      model.yaw.rotation.y = aim.yaw;
      model.pitch.rotation.x = lob ? loft(gun) : aim.pitch;
      model.pitch.position.set(0, KITS[gun.kind].pivot - (lob ? model.kick * 0.04 : 0), lob ? 0 : model.kick * 0.05);
      if (!s) continue;
      model.root.updateMatrixWorld(true);
      const [right, left] = model.grips.map((g) => model.pitch.localToWorld(g.clone()));
      states[gunner!] = { ...s, pitch: lob ? -0.15 : s.pitch, hands: [right, left] };
    }
    for (const [id, model] of this.guns) {
      if (live.has(id)) continue;
      this.scene.remove(model.root);
      model.root.traverse((o) => o instanceof THREE.Mesh && o.geometry.dispose());
      this.guns.delete(id);
    }
    const loads = new Map(state.loads.map(([id, kind]) => [id, KIT_KINDS[kind]]));
    views.forEach((v, id) => v.carry(loads.get(id) ?? null, packModel));
  }

  /** Muzzle flash is drawn by the caller. This only shakes the gun. */
  fired(gunner: number, state: ArmsState): void {
    const row = state.guns.find((g) => g[10] === gunner);
    const model = row && this.guns.get(row[0]);
    if (model) model.kick = 1;
  }

  launch(from: THREE.Vector3Like, v: THREE.Vector3Like): void {
    const start = (): Shell => ({ p: { x: from.x, y: from.y, z: from.z }, v: { x: v.x, y: v.y, z: v.z }, age: 0 });
    const trial = start();
    while (!stepShell(this.map, trial) && trial.age < 30);
    const mesh = new THREE.Mesh(this.shellShape, this.shellMaterial);
    this.scene.add(mesh);
    this.flights.push({ shell: start(), mesh, owed: 0, landsIn: trial.age, whistled: false });
    this.effects.smoke(new THREE.Vector3(from.x, from.y, from.z), 0.5, 3, 0.2);
  }

  update(dt: number, state: ArmsState | null, camera: THREE.Camera, now: number): void {
    this.marks.forEach((mark, i) => {
      const { x, y, z } = this.map.crates[i];
      mark.visible = (state?.stock[i] ?? CRATE_STOCK) > 0 && Math.hypot(camera.position.x - x, camera.position.z - z) < MARK_RANGE;
      mark.position.y = terrainHeight(this.map, x, z, y) + 1.5 + Math.sin(now / 400) * 0.06;
    });
    this.flights = this.flights.filter((f) => {
      f.owed += dt;
      let landed = false;
      while (f.owed >= DT && !landed) {
        f.owed -= DT;
        landed = stepShell(this.map, f.shell) !== null || f.shell.age > 30;
      }
      const { p, v } = f.shell;
      f.mesh.position.set(p.x + v.x * f.owed, p.y + v.y * f.owed, p.z + v.z * f.owed);
      f.mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(v.x, v.y, v.z).normalize());
      if (!f.whistled && f.landsIn - f.shell.age < WHISTLE_SECONDS) {
        f.whistled = true;
        this.whistle(f.mesh.position);
      }
      if (landed) this.scene.remove(f.mesh);
      return !landed;
    });
  }

  /** Show where the kit we carry would go. */
  plan(spot: ReturnType<typeof setupSpot> | null): void {
    for (const g of this.ghosts.values()) g.visible = false;
    if (!spot) return;
    let ghost = this.ghosts.get(spot.kind);
    if (!ghost) {
      const model = gunModel(spot.kind);
      if (KITS[spot.kind].fires.lob) model.pitch.rotation.x = loft(spot);
      ghost = model.root;
      ghost.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        o.material = this.ghostMaterial;
        o.castShadow = o.receiveShadow = false;
      });
      this.ghosts.set(spot.kind, ghost);
      this.scene.add(ghost);
    }
    ghost.visible = true;
    ghost.position.set(spot.x, spot.y, spot.z);
    ghost.rotation.y = spot.yaw;
    this.ghostMaterial.color.set(spot.problem === null ? READY : REFUSED);
  }

  /** Circle the ground that shells would hit. Returns its middle. */
  target(gun: Emplacement | null, yaw: number, pitch: number): THREE.Vector3 | null {
    const lob = gun && KITS[gun.kind].fires.lob;
    this.ring.visible = Boolean(lob);
    if (!gun || !lob) return null;
    const at = lobTarget(this.map, gun, yaw, pitch);
    const points = this.ring.geometry.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < RING_POINTS * 2; i++) {
      const a = (Math.floor(i / 2) / RING_POINTS) * Math.PI * 2;
      const r = lob.blast.radius * 0.6 + (i % 2) * RING_WIDTH;
      const [x, z] = [at.x + Math.cos(a) * r, at.z + Math.sin(a) * r];
      points.setXYZ(i, x, terrainHeight(this.map, x, z) + 0.15, z);
    }
    points.needsUpdate = true;
    return new THREE.Vector3(at.x, at.y, at.z);
  }
}

/** Tilt of a barrel that lobs, whatever its aim. */
function loft(gun: Emplacement): number {
  const tip = gunMuzzle(gun, 0, 0);
  return Math.atan2(tip.y - gun.y - KITS[gun.kind].pivot, gun.z - tip.z);
}

function diamondTexture(): THREE.Texture {
  const c = document.createElement("canvas");
  c.width = c.height = 32;
  const g = c.getContext("2d")!;
  g.translate(16, 16);
  g.rotate(Math.PI / 4);
  g.fillStyle = "#000a";
  g.fillRect(-10, -10, 20, 20);
  g.fillStyle = "#fff";
  g.fillRect(-7, -7, 14, 14);
  return new THREE.CanvasTexture(c);
}
