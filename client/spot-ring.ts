import * as THREE from "three";
import { type GameMap, standingHeight } from "../shared/map";
import type { Vec3 } from "../shared/math";

const flat = (inner: number, outer: number, from = 0, length = Math.PI * 2) =>
  new THREE.RingGeometry(inner, outer, 48, 1, from, length).rotateX(-Math.PI / 2);

/** Seen from further than this, a ring grows so that its thin line doesn't disappear, up to a limit. */
const FULL_SIZE = 9;
const LARGEST = 3.5;

/** Metres to each side where the ground is felt, and the steepest rise between them that is a slope and not a step. */
const FEEL = 0.4;
const STEEPEST = 0.8;
const UP = new THREE.Vector3(0, 1, 0);

/** Paint for thin marks lying on the ground or against a wall. */
export const markPaint = () =>
  new THREE.MeshBasicMaterial({
    transparent: true,
    side: THREE.DoubleSide,
    fog: false,
    depthWrite: false,
    // Slopes would otherwise swallow part of the ring.
    polygonOffset: true,
    polygonOffsetFactor: -8,
    polygonOffsetUnits: -8,
  });

/** The end of a way: a thin circle around a dot, with an arc outside it for the way to watch. */
export class SpotRing {
  private static readonly circle = flat(0.3, 0.335);
  private static readonly dot = flat(0, 0.06);
  /** Points along -Z at rest, like a soldier. */
  private static readonly arc = flat(0.42, 0.47, Math.PI / 4, Math.PI / 2);
  readonly group = new THREE.Group();
  private readonly dot: THREE.Mesh;
  private readonly arc: THREE.Mesh;

  private readonly normal = new THREE.Vector3();

  constructor(
    private readonly map: GameMap,
    material: THREE.Material,
  ) {
    this.dot = new THREE.Mesh(SpotRing.dot, material);
    this.arc = new THREE.Mesh(SpotRing.arc, material);
    this.group.add(new THREE.Mesh(SpotRing.circle, material), this.dot, this.arc);
  }

  /** Seen from high above, where people are small too, `most` keeps rings side by side from running into each other. */
  show(p: Vec3, eye: THREE.Vector3, watch: number | null, chosen = true, most = LARGEST): void {
    this.group.position.set(p.x, p.y + 0.06, p.z);
    const [dx, dz] = [this.rise(p, FEEL, 0), this.rise(p, 0, FEEL)];
    this.group.quaternion.setFromUnitVectors(UP, this.normal.set(-dx, 1, -dz).normalize());
    this.group.scale.setScalar(Math.min(most, Math.max(1, eye.distanceTo(this.group.position) / FULL_SIZE)));
    this.dot.visible = chosen;
    this.arc.visible = watch !== null;
    this.arc.rotation.y = watch ?? 0;
  }

  /** How steeply the ground climbs in this direction. */
  private rise({ x, y, z }: Vec3, dx: number, dz: number): number {
    const rise = (standingHeight(this.map, x + dx, z + dz, y) - standingHeight(this.map, x - dx, z - dz, y)) / (FEEL * 2);
    return Math.abs(rise) < STEEPEST ? rise : 0;
  }
}
