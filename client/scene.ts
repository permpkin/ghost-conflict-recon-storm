import * as THREE from "three";
import { type GameMap, terrainHeight } from "../shared/map";
import { seededRandom } from "../shared/math";
import { cardGeometry } from "./scenery-view";
import { groundTexture, plantTexture } from "./textures";

const HAZE = 0xd9a878;
const SUN_OFFSET = new THREE.Vector3(-42, 38, -30);

/** Ground, sky, plants and light for one map. SceneryView draws everything solid. */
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
  const mesh = new THREE.Mesh(
    cardGeometry(grass),
    new THREE.MeshLambertMaterial({ map: plantTexture("grass"), alphaTest: 0.4 }),
  );
  mesh.receiveShadow = true;
  scene.add(mesh);
}
