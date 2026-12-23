import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { type BoxKind, type GameMap, terrainHeight } from "../shared/map";
import { seededRandom } from "../shared/math";
import {
  barkTexture,
  crateTexture,
  groundTexture,
  metalTexture,
  plantTexture,
  rockTexture,
  sandbagTexture,
  wallTexture,
} from "./textures";

const HAZE = 0xd9a878;
const SUN_OFFSET = new THREE.Vector3(-42, 38, -30);

/** Static scenery and light for one map. */
export function buildScene(map: GameMap): { scene: THREE.Scene; sun: THREE.DirectionalLight } {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(HAZE);
  scene.fog = new THREE.Fog(HAZE, 22, 150);
  scene.add(sky(), terrain(map), new THREE.HemisphereLight(0xf2cfa6, 0x7a5c3c, 1.5));

  const sun = new THREE.DirectionalLight(0xffd3a0, 2.5);
  sun.castShadow = true;
  sun.shadow.mapSize.setScalar(1024);
  sun.shadow.bias = -0.0008;
  sun.shadow.normalBias = 0.04;
  const c = sun.shadow.camera;
  c.left = c.bottom = -32;
  c.right = c.top = 32;
  c.far = 140;
  scene.add(sun, sun.target);

  addProps(scene, map);
  addPlants(scene, map);
  return { scene, sun };
}

/** Keep the shadow area around the camera's subject. Snapping stops shadow edges crawling. */
export function moveSun(sun: THREE.DirectionalLight, x: number, y: number, z: number): void {
  const snap = 2;
  sun.target.position.set(Math.round(x / snap) * snap, y, Math.round(z / snap) * snap);
  sun.position.copy(sun.target.position).add(SUN_OFFSET);
  sun.target.updateMatrixWorld();
}

function sky(): THREE.Mesh {
  const mesh = new THREE.Mesh(
    new THREE.SphereGeometry(400, 24, 12),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      vertexShader: `varying vec3 d; void main() {
        d = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `varying vec3 d;
        float h(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float n(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
        void main() {
          vec3 v = normalize(d);
          float up = max(v.y, 0.0);
          vec3 c = mix(vec3(0.695, 0.392, 0.188), vec3(0.36, 0.33, 0.36), smoothstep(0.0, 0.55, up));
          vec2 p = v.xz / (up + 0.18) * 1.5;
          float cloud = n(p) * 0.55 + n(p * 2.3) * 0.3 + n(p * 5.1) * 0.15;
          c = mix(c, vec3(0.86, 0.5, 0.3), smoothstep(0.45, 0.8, cloud) * smoothstep(0.02, 0.2, up) * 0.6);
          gl_FragColor = vec4(c, 1.0);
          #include <colorspace_fragment>
        }`,
    }),
  );
  mesh.frustumCulled = false;
  mesh.onBeforeRender = (_r, _s, camera) => {
    mesh.position.setFromMatrixPosition(camera.matrixWorld);
    mesh.updateMatrixWorld();
  };
  return mesh;
}

function terrain(map: GameMap): THREE.Mesh {
  const n = map.samples;
  const cell = map.size / (n - 1);
  const position = new Float32Array(n * n * 3);
  const uv = new Float32Array(n * n * 2);
  const color = new Float32Array(n * n * 3);
  const index: number[] = [];
  for (let iz = 0; iz < n; iz++) {
    for (let ix = 0; ix < n; ix++) {
      const i = iz * n + ix;
      const x = ix * cell - map.size / 2;
      const z = iz * cell - map.size / 2;
      position.set([x, map.heights[i], z], i * 3);
      uv.set([x / 5, z / 5], i * 2);
      const slope = Math.hypot(
        terrainHeight(map, x + 1, z) - terrainHeight(map, x - 1, z),
        terrainHeight(map, x, z + 1) - terrainHeight(map, x, z - 1),
      );
      const shade = THREE.MathUtils.clamp(1.02 - slope * 0.22, 0.6, 1);
      color.set([shade, shade * 0.97, shade * 0.92], i * 3);
      // Same diagonal as terrainHeight(), so feet meet the surface.
      if (ix < n - 1 && iz < n - 1) index.push(i, i + n, i + 1, i + 1, i + n, i + n + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(position, 3));
  g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  g.setAttribute("color", new THREE.BufferAttribute(color, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  const mesh = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ map: groundTexture(), vertexColors: true }));
  mesh.receiveShadow = true;
  return mesh;
}

/** Scale box UVs to metres so textures keep one density on every prop. */
function metreUvs(g: THREE.BoxGeometry, w: number, h: number, d: number, metres: number): void {
  const uv = g.attributes.uv;
  const sizes = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
  for (let i = 0; i < uv.count; i++) {
    const [u, v] = sizes[Math.floor(i / 4)];
    uv.setXY(i, (uv.getX(i) * u) / metres, (uv.getY(i) * v) / metres);
  }
}

function addProps(scene: THREE.Scene, map: GameMap): void {
  const textures: Record<BoxKind, [THREE.Texture, number]> = {
    wall: [wallTexture(), 3],
    roof: [metalTexture(), 3],
    metal: [metalTexture(), 3],
    crate: [crateTexture(), 1.3],
    sandbag: [sandbagTexture(), 1.2],
    rock: [rockTexture(), 3],
    trunk: [barkTexture(), 1],
  };
  const parts = new Map<BoxKind, THREE.BufferGeometry[]>();
  const random = seededRandom(4);
  for (const b of map.boxes) {
    const [w, h, d] = [b.hx * 2, b.hy * 2, b.hz * 2];
    let g: THREE.BufferGeometry;
    if (b.kind === "trunk") {
      g = new THREE.CylinderGeometry(0.13, 0.22, h, 6, 3);
    } else if (b.kind === "rock") {
      g = boulder(w, h, d, random);
    } else {
      const box = new THREE.BoxGeometry(w, h, d);
      metreUvs(box, w, h, d, textures[b.kind][1]);
      g = box;
    }
    g.translate(b.x, b.y, b.z);
    const list = parts.get(b.kind) ?? [];
    list.push(g);
    parts.set(b.kind, list);
  }
  for (const [kind, list] of parts) {
    const material = new THREE.MeshLambertMaterial({ map: textures[kind][0], flatShading: kind === "rock" });
    const mesh = new THREE.Mesh(mergeGeometries(list), material);
    mesh.castShadow = mesh.receiveShadow = true;
    scene.add(mesh);
  }
}

/** A box with its top pinched and corners jittered, close to its collision shape. */
function boulder(w: number, h: number, d: number, random: () => number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d, 2, 2, 2);
  metreUvsLoose(g);
  const p = g.attributes.position;
  const moved = new Map<string, [number, number, number]>();
  for (let i = 0; i < p.count; i++) {
    const [x, y, z] = [p.getX(i), p.getY(i), p.getZ(i)];
    const key = `${x.toFixed(2)},${y.toFixed(2)},${z.toFixed(2)}`;
    let to = moved.get(key);
    if (!to) {
      const pinch = y > h * 0.4 ? 0.72 : y > -h * 0.1 ? 0.98 : 1.06;
      const j = () => (random() - 0.5) * 0.24;
      to = [x * (pinch + j()), y * (y > 0 ? 1 + j() * 0.5 : 1), z * (pinch + j())];
      moved.set(key, to);
    }
    p.setXYZ(i, ...to);
  }
  g.computeVertexNormals();
  return g;
}

function metreUvsLoose(g: THREE.BufferGeometry): void {
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 0.8, uv.getY(i) * 0.6);
}

function addPlants(scene: THREE.Scene, map: GameMap): void {
  const random = seededRandom(8);
  const grass: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 1100; i++) {
    const x = (random() - 0.5) * (map.size - 16);
    const z = (random() - 0.5) * (map.size - 16);
    if (map.boxes.some((b) => Math.abs(x - b.x) < b.hx + 0.3 && Math.abs(z - b.z) < b.hz + 0.3)) continue;
    const s = 0.35 + random() * 0.55;
    for (const turn of [0, Math.PI / 2]) {
      const card = new THREE.PlaneGeometry(s * 1.3, s);
      card.rotateY(turn + i);
      card.translate(x, terrainHeight(map, x, z) + s * 0.44, z);
      grass.push(card);
    }
  }
  scene.add(cards(grass, plantTexture("grass"), false));

  const fronds: THREE.BufferGeometry[] = [];
  for (const b of map.boxes) {
    if (b.kind !== "trunk") continue;
    for (let i = 0; i < 9; i++) {
      const leaf = new THREE.PlaneGeometry(2.7, 0.95, 3, 1);
      leaf.translate(1.35, 0, 0);
      const p = leaf.attributes.position;
      for (let k = 0; k < p.count; k++) p.setZ(k, -((p.getX(k) / 2.7) ** 2) * (0.9 + (i % 3) * 0.45));
      leaf.rotateX(-Math.PI / 2);
      leaf.rotateY((i / 9) * Math.PI * 2 + b.x);
      leaf.translate(b.x, b.y + b.hy, b.z);
      fronds.push(leaf);
    }
  }
  scene.add(cards(fronds, plantTexture("frond"), true));
}

function cards(list: THREE.BufferGeometry[], map: THREE.Texture, shadow: boolean): THREE.Mesh {
  // Each card gets a reversed twin, because a double-sided material would darken the back.
  const backs = list.map((card) => {
    const back = card.clone();
    back.setIndex(Array.from(card.index!.array).reverse());
    return back;
  });
  const g = mergeGeometries([...list, ...backs]);
  // Light plants like the ground they grow from, so card angles don't show.
  const normal = g.attributes.normal;
  for (let i = 0; i < normal.count; i++) normal.setXYZ(i, 0, 1, 0);
  const mesh = new THREE.Mesh(
    g,
    new THREE.MeshLambertMaterial({ map, alphaTest: 0.4 }),
  );
  mesh.castShadow = shadow;
  mesh.receiveShadow = true;
  return mesh;
}
