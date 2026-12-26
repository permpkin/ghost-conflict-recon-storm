import * as THREE from "three";
import { type GameMap, raycastWorld, terrainHeight } from "../shared/map";
import { solidsAround } from "../shared/solids";
import type { Vec3 } from "../shared/math";

/** Squares a side, each a metre wide. */
export const SPAN = 48;
/** Squares looked at in a frame. The whole area takes about half a second. */
const EACH = 80;
/** On levels, looks for a roof this far above the camera. */
const ABOVE = 22;
const DOWN = { x: 0, y: -1, z: 0 };

/** Height of the highest thing at every spot around the camera, so that nothing falls through roofs. */
export class Shelter {
  private readonly heights = new Float32Array(SPAN * SPAN).fill(-1000);
  /** Which spot each square was last looked at for. */
  private readonly spots = new Int32Array(SPAN * SPAN).fill(0x7fffffff);
  readonly texture = new THREE.DataTexture(this.heights, SPAN, SPAN, THREE.RedFormat, THREE.FloatType);
  private next = 0;

  constructor(private readonly map: GameMap) {
    this.texture.wrapS = this.texture.wrapT = THREE.RepeatWrapping;
  }

  /** Whether something is above this spot, as far as was looked. */
  over({ x, y, z }: Vec3): boolean {
    const wrap = (v: number) => ((Math.floor(v) % SPAN) + SPAN) % SPAN;
    return this.heights[wrap(z) * SPAN + wrap(x)] > y;
  }

  /** The square for a spot is always the same one, so moving on only replaces those left behind. */
  update(camera: Vec3, each = EACH): void {
    const [cx, cz] = [Math.floor(camera.x) - SPAN / 2, Math.floor(camera.z) - SPAN / 2];
    const wrap = (v: number) => ((v % SPAN) + SPAN) % SPAN;
    let left = each;
    const look = (x: number, z: number) => {
      const i = wrap(z) * SPAN + wrap(x);
      this.heights[i] = this.topAt(x + 0.5, z + 0.5, camera.y);
      this.spots[i] = x * 4096 + z;
      left--;
    };
    // What came into range first, then the rest in turn, because things break.
    for (let z = cz; z < cz + SPAN && left > 0; z++) {
      for (let x = cx; x < cx + SPAN && left > 0; x++) if (this.spots[wrap(z) * SPAN + wrap(x)] !== x * 4096 + z) look(x, z);
    }
    for (; left > 0; this.next = (this.next + 1) % (SPAN * SPAN)) look(cx + (this.next % SPAN), cz + Math.floor(this.next / SPAN));
    this.texture.needsUpdate = true;
  }

  private topAt(x: number, z: number, eye: number): number {
    const { map } = this;
    if (map.level) {
      const hit = raycastWorld(map, { x, y: eye + ABOVE, z }, DOWN, 80);
      return hit ? eye + ABOVE - hit.t : -1000;
    }
    let top = Math.max(terrainHeight(map, x, z), map.water ?? -Infinity);
    for (const b of solidsAround(map, x, z, 0)) {
      if (Math.abs(b.x - x) <= b.hx && Math.abs(b.z - z) <= b.hz) top = Math.max(top, b.y + b.hy);
    }
    return top;
  }

  dispose(): void {
    this.texture.dispose();
  }
}
