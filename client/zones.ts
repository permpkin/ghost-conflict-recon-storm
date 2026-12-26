import * as THREE from "three";
import { ZONE } from "../shared/level";
import { clamp } from "../shared/math";

/** Zones this close are always drawn, because what stands in them can throw a shadow into view. */
const CLOSE = 70;
/** Generous bounds for heights, so only the outline of a zone counts. */
const HEIGHTS = [-20, 120];
/** Converted levels can lie much lower or higher. */
const LEVEL_HEIGHTS = [-200, 400];
/**
 * Metres up per metre away. What reaches higher than this into the sky stays, however far off: the fog paints it one
 * colour, but the sky behind it is another, so a distant hill would be seen to vanish.
 */
const SKYLINE = 0.12;

/** One square of the map. While hidden, it and everything in it cost nothing per frame. */
class Zone extends THREE.Group {
  /** Grows with whatever sticks out of the square. */
  readonly bounds = new THREE.Box3();
  /** Height of the highest thing in it. */
  top = -Infinity;

  override updateMatrixWorld(force?: boolean): void {
    if (this.visible) super.updateMatrixWorld(force);
  }
}

/**
 * The map split into squares, of which only those near the camera or in its view this side of the fog are drawn.
 * This is about drawing alone: the match goes on everywhere, on the server and in the AI. Until the first `look`,
 * everything shows.
 */
export class Zones {
  readonly perSide: number;
  private readonly half: number;
  private readonly zones: Zone[];
  private readonly frustum = new THREE.Frustum();
  private readonly beyondFog = new THREE.Frustum();
  private readonly lens = new THREE.PerspectiveCamera();
  private readonly matrix = new THREE.Matrix4();
  private readonly eye = new THREE.Vector3();
  private readonly box = new THREE.Box3();
  private looking = false;
  /** Metres added to the reach, for views from far above. */
  extra = 0;
  private readonly heights: readonly number[];

  /** `reach` is how far away the fog hides everything. On converted levels nothing past it stands out against the sky. */
  constructor(scene: THREE.Scene, size: number, private readonly reach: number, private readonly converted = false) {
    this.heights = converted ? LEVEL_HEIGHTS : HEIGHTS;
    const [low, high] = this.heights;
    this.perSide = Math.ceil(size / ZONE);
    this.half = size / 2;
    this.zones = Array.from({ length: this.perSide ** 2 }, (_, i) => {
      const zone = new Zone();
      const [x, z] = [(i % this.perSide) * ZONE - this.half, Math.floor(i / this.perSide) * ZONE - this.half];
      zone.bounds.min.set(x, low, z);
      zone.bounds.max.set(Math.min(x + ZONE, this.half), high, Math.min(z + ZONE, this.half));
      return zone;
    });
    scene.add(...this.zones);
  }

  /** Number of the zone at a place. Places off the map belong to the nearest one. */
  indexAt(x: number, z: number): number {
    const at = (v: number) => clamp(Math.floor((v + this.half) / ZONE), 0, this.perSide - 1);
    return at(z) * this.perSide + at(x);
  }

  /** Put a mesh that stays where it is, with its vertices in map coordinates, into the zone with this number. */
  addMesh(index: number, mesh: THREE.Mesh, bounds?: THREE.Box3): void {
    const zone = this.zones[index];
    zone.add(mesh);
    if (!bounds) mesh.geometry.computeBoundingBox();
    const { min, max } = bounds ?? mesh.geometry.boundingBox!;
    this.stretch(zone, min.x, max.x, min.z, max.z);
    zone.top = Math.max(zone.top, max.y);
  }

  /** Put something into the zone of the spot it stands on. It never reaches further than `reach` metres from there, up or sideways. */
  add(o: THREE.Object3D, { x, z }: { x: number; z: number }, reach: number): void {
    const zone = this.zones[this.indexAt(x, z)];
    zone.add(o);
    this.stretch(zone, x - reach, x + reach, z - reach, z + reach);
    zone.top = Math.max(zone.top, o.position.y + reach);
  }

  private stretch({ bounds: { min, max } }: Zone, x0: number, x1: number, z0: number, z1: number): void {
    [min.x, max.x] = [Math.min(min.x, x0), Math.max(max.x, x1)];
    [min.z, max.z] = [Math.min(min.z, z0), Math.max(max.z, z1)];
  }

  /** Show what this camera could see and hide the rest. Call it once the camera is in place, before drawing. */
  look(camera: THREE.PerspectiveCamera): void {
    const { lens } = this;
    Object.assign(lens, { fov: camera.fov, aspect: camera.aspect, near: camera.near, far: this.reach + this.extra });
    lens.updateProjectionMatrix();
    camera.updateMatrixWorld();
    this.frustum.setFromProjectionMatrix(this.matrix.multiplyMatrices(lens.projectionMatrix, camera.matrixWorldInverse));
    this.eye.setFromMatrixPosition(camera.matrixWorld);
    this.looking = true;
    this.beyondFog.setFromProjectionMatrix(this.matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    for (const zone of this.zones) zone.visible = this.isInSight(zone.bounds) || this.isOnSkyline(zone);
  }

  /** Whether something that moves around, up to `reach` metres to each side, is to be drawn. */
  shows({ x, z }: { x: number; z: number }, reach: number): boolean {
    const [low, high] = this.heights;
    this.box.min.set(x - reach, low, z - reach);
    this.box.max.set(x + reach, high, z + reach);
    return this.isInSight(this.box);
  }

  private isInSight(b: THREE.Box3): boolean {
    return !this.looking || this.distanceTo(b) < CLOSE || this.frustum.intersectsBox(b);
  }

  private isOnSkyline({ top, bounds }: Zone): boolean {
    return !this.converted && top - this.eye.y > this.distanceTo(bounds) * SKYLINE && this.beyondFog.intersectsBox(bounds);
  }

  private distanceTo({ min, max }: THREE.Box3): number {
    const gapX = Math.max(min.x - this.eye.x, this.eye.x - max.x, 0);
    const gapZ = Math.max(min.z - this.eye.z, this.eye.z - max.z, 0);
    return Math.hypot(gapX, gapZ);
  }

  /** For the browser check: how many zones there are and how many show. */
  get count(): { all: number; shown: number } {
    return { all: this.zones.length, shown: this.zones.filter((z) => z.visible).length };
  }
}
