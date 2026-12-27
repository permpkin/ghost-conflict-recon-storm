import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { type Biome, type Foliage, type GameMap, type Road, terrainHeight, waterDepth } from "../shared/map";
import { MAX_DIG } from "../shared/ground";
import { clamp, lerp, seededRandom } from "../shared/math";
import { ZONE } from "../shared/level";
import type { Area } from "../shared/scenery";
import { solidsAround } from "../shared/solids";
import { splitMix, surfaceAt, type Surface, SURFACES } from "../shared/surface";
import { climateOf } from "../shared/conditions";
import { type Atmosphere, airOf, paintedLight } from "./atmosphere";
import { graphics } from "./graphics";
import { setGroundWeather, weathering } from "./ground-weather";
import { type LevelFiles, showLevel } from "./level-view";
import { originalCard, originalTrees } from "./originals";
import { cardGeometry } from "./scenery-view";
import { coatTextures, GRASS, grassTexture, groundTexture, leafTexture, rippleTexture, roadTexture, tallGrassTexture } from "./textures";
import { Zones } from "./zones";

/** Ground, sky, plants and light for one map. SceneryView draws everything solid. */
export function buildScene(map: GameMap, files?: LevelFiles): {
  scene: THREE.Scene;
  sun: THREE.DirectionalLight;
  /** Holds everything on the map that stays in place. */
  zones: Zones;
  /** Redraw the ground in an area where its height changed. */
  reshape: (area: Area) => void;
  /** Add bushes and tall grass. Returns what takes them away again. */
  grow: (list: readonly Foliage[]) => () => void;
} {
  const air = airOf(map);
  setGroundWeather(climateOf(map), paintedLight(map));
  const scene = new THREE.Scene();
  scene.background = air.haze;
  scene.fog = new THREE.Fog(air.haze, air.near, air.far);
  const zones = new Zones(scene, map.size, air.far, Boolean(files));
  const coverings = new Set<Covering>();
  const reshape = files ? () => {} : landscape(map, zones, coverings);
  // The sky of a converted level is a picture of one hour in one weather.
  const original = files !== undefined && files.sky.length > 0 && map.hour === files.level.info.hour && !map.weather;
  if (files) showLevel(original ? files : { ...files, sky: [] }, scene, zones);
  if (!original) scene.add(sky(air));
  scene.add(new THREE.HemisphereLight(air.sky, air.ground, air.fill));
  if (map.water !== null) scene.add(water(map, map.water, air));

  const sun = new THREE.DirectionalLight(air.sun, air.sunPower);
  sun.userData.offset = air.toSun;
  sun.castShadow = graphics.shadows !== "off";
  sun.shadow.mapSize.setScalar(graphics.shadows === "fine" ? 2048 : 1024);
  sun.shadow.bias = -0.0008;
  sun.shadow.normalBias = 0.04;
  const c = sun.shadow.camera;
  c.left = c.bottom = -32;
  c.right = c.top = 32;
  c.far = 140;
  scene.add(sun, sun.target);
  let coats: FoliageCoats | null = null;
  const grow = (list: readonly Foliage[]) => {
    const grown = foliage(map, zones, list, (coats ??= foliageCoats(map)));
    for (const c of grown) coverings.add(c);
    return () => {
      for (const c of grown) {
        coverings.delete(c);
        c.mesh.removeFromParent();
        c.mesh.geometry.dispose();
      }
    };
  };
  if (!files) grow(map.foliage);
  return { scene, sun, zones, reshape, grow };
}

/** Adds the ground and what grows and lies on it. Returns a function that redraws an area where the height changed. */
function landscape(map: GameMap, zones: Zones, coverings: Set<Covering>): (area: Area) => void {
  const reshapeGround = terrain(map, zones);
  for (const c of [...roads(map, zones), ...plants(map, zones)]) coverings.add(c);
  treeLine(map, zones);
  return (area) => {
    reshapeGround(area);
    for (const c of coverings) settle(c, map, area);
  };
}

const ORIGIN = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

/**
 * Keep the shadow area around the camera's subject. It only moves by whole pixels of the shadow picture, as seen from the
 * sun, or the edges of shadows would crawl over walls.
 */
export function moveSun(sun: THREE.DirectionalLight, x: number, y: number, z: number): void {
  const offset = sun.userData.offset as THREE.Vector3;
  const { camera, mapSize } = sun.shadow;
  const pixel = (camera.right - camera.left) / mapSize.x;
  const turned = new THREE.Matrix4().lookAt(offset, ORIGIN, UP);
  const at = new THREE.Vector3(x, y, z).applyMatrix4(turned.clone().transpose());
  at.set(Math.round(at.x / pixel) * pixel, Math.round(at.y / pixel) * pixel, Math.round(at.z));
  sun.target.position.copy(at.applyMatrix4(turned));
  sun.position.copy(sun.target.position).add(offset);
  sun.target.updateMatrixWorld();
}

function sky(air: Atmosphere): THREE.Mesh {
  const mesh = new THREE.Mesh(
    new THREE.SphereGeometry(400, 24, 12),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        haze: { value: air.haze },
        zenith: { value: air.zenith },
        clouds: { value: air.cloud },
        stars: { value: air.stars },
        overcast: { value: air.overcast },
        toSun: { value: air.toSun.clone().normalize() },
        sun: { value: air.sun },
      },
      vertexShader: `varying vec3 d; void main() {
        d = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `varying vec3 d;
        uniform vec3 haze, zenith, clouds, toSun, sun;
        uniform float stars, overcast;
        float h(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float n(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
        void main() {
          vec3 v = normalize(d);
          float up = max(v.y, 0.0);
          vec3 c = mix(haze, zenith, smoothstep(0.0, 0.55, up));
          vec2 p = v.xz / (up + 0.18) * 1.5;
          float cloud = n(p) * 0.55 + n(p * 2.3) * 0.3 + n(p * 5.1) * 0.15;
          vec2 cell = v.xz / (up + 0.4) * 70.0;
          float star = step(0.985, h(floor(cell))) * smoothstep(0.35, 0.05, length(fract(cell) - 0.5));
          c += star * stars * 0.7 * smoothstep(0.12, 0.4, up) * (1.0 - smoothstep(0.4, 0.6, cloud));
          float near = max(dot(v, toSun), 0.0);
          c += sun * (1.0 - overcast) * (pow(near, 24.0) * 0.16 + smoothstep(0.9993, 0.9997, near));
          float cover = mix(smoothstep(0.45, 0.8, cloud) * 0.6, 0.72 + 0.28 * smoothstep(0.3, 0.7, cloud), overcast);
          c = mix(c, clouds * mix(1.0, 0.72 + 0.5 * cloud, overcast), cover * smoothstep(0.02, 0.2, up));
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

/** How far the ground is drawn past the edge of the map, to meet the fog. */
const SKIRT = 170;

/** Craters are dark with turned earth and soot. Returns a brightness for ground that sank by `depth`. */
const soot = (depth: number) => 1 - 0.68 * clamp(depth / (MAX_DIG * 0.4), 0, 1);

/**
 * Adds the ground to the zones. Its pieces share one set of vertices, so there are no seams between them.
 * Returns a function that redraws an area where the height changed.
 */
function terrain(map: GameMap, zones: Zones): (area: Area) => void {
  // One extra ring of vertices carries the edge heights outward.
  const n = map.samples + 2;
  const cell = map.size / (map.samples - 1);
  const place = (i: number) => (i === 0 ? -SKIRT : i === n - 1 ? map.size + SKIRT : (i - 1) * cell) - map.size / 2;
  const position = new Float32Array(n * n * 3);
  const uv = new Float32Array(n * n * 2);
  const color = new Float32Array(n * n * 3);
  const normal = new Float32Array(n * n * 3);
  const indices = new Map<number, number[]>();
  const undisturbed = map.heights.slice();
  const setVertex = (ix: number, iz: number) => {
    const i = iz * n + ix;
    const [x, z] = [place(ix), place(iz)];
    const sample = clamp(iz - 1, 0, n - 3) * map.samples + clamp(ix - 1, 0, n - 3);
    const h = map.heights[sample];
    position.set([x, h, z], i * 3);
    const slope = Math.hypot(
      terrainHeight(map, x + 1, z) - terrainHeight(map, x - 1, z),
      terrainHeight(map, x, z + 1) - terrainHeight(map, x, z - 1),
    );
    const wet = map.water === null ? 1 : lerp(0.55, 1, clamp((h - map.water + 0.1) / 0.6, 0, 1));
    const shade = clamp(1.02 - slope * 0.22, 0.6, 1) * wet * soot(undisturbed[sample] - h);
    color.set([shade, shade * 0.97, shade * 0.92], i * 3);
  };
  /** Work out the slopes of a block of vertices from the triangles around them. */
  const setNormals = (x0: number, x1: number, z0: number, z1: number) => {
    for (let iz = z0; iz <= z1; iz++) normal.fill(0, (iz * n + x0) * 3, (iz * n + x1 + 1) * 3);
    const add = (a: number, b: number, c: number) => {
      const [ux, uy, uz] = [0, 1, 2].map((k) => position[b * 3 + k] - position[a * 3 + k]);
      const [vx, vy, vz] = [0, 1, 2].map((k) => position[c * 3 + k] - position[a * 3 + k]);
      for (const i of [a, b, c]) {
        const [ix, iz] = [i % n, Math.floor(i / n)];
        if (ix < x0 || ix > x1 || iz < z0 || iz > z1) continue;
        normal[i * 3] += uy * vz - uz * vy;
        normal[i * 3 + 1] += uz * vx - ux * vz;
        normal[i * 3 + 2] += ux * vy - uy * vx;
      }
    };
    for (let iz = Math.max(0, z0 - 1); iz <= Math.min(n - 2, z1); iz++) {
      for (let ix = Math.max(0, x0 - 1); ix <= Math.min(n - 2, x1); ix++) {
        const i = iz * n + ix;
        add(i, i + n, i + 1);
        add(i + 1, i + n, i + n + 1);
      }
    }
    for (let iz = z0; iz <= z1; iz++) {
      for (let i = iz * n + x0; i <= iz * n + x1; i++) {
        const length = Math.hypot(normal[i * 3], normal[i * 3 + 1], normal[i * 3 + 2]);
        for (let k = 0; k < 3; k++) normal[i * 3 + k] /= length;
      }
    }
  };
  for (let iz = 0; iz < n; iz++) {
    for (let ix = 0; ix < n; ix++) {
      const i = iz * n + ix;
      uv.set([place(ix) / 5, place(iz) / 5], i * 2);
      setVertex(ix, iz);
      // Same diagonal as terrainHeight(), so feet meet the surface.
      if (ix === n - 1 || iz === n - 1) continue;
      const zone = zones.indexAt((place(ix) + place(ix + 1)) / 2, (place(iz) + place(iz + 1)) / 2);
      const index = indices.get(zone) ?? [];
      indices.set(zone, index);
      index.push(i, i + n, i + 1, i + 1, i + n, i + n + 1);
    }
  }
  setNormals(0, n - 1, 0, n - 1);
  const attributes: Record<string, THREE.BufferAttribute> = {
    position: new THREE.BufferAttribute(position, 3),
    normal: new THREE.BufferAttribute(normal, 3),
    uv: new THREE.BufferAttribute(uv, 2),
    color: new THREE.BufferAttribute(color, 3),
  };
  const material = new THREE.MeshLambertMaterial({ map: groundTexture(map.biome), vertexColors: true });
  if (map.ground) {
    const coats = [new Float32Array(n * n * 4), new Float32Array(n * n * 4)];
    for (let i = 0; i < n * n; i++) {
      const [ix, iz] = [i % n, Math.floor(i / n)].map((v) => clamp(v - 1, 0, n - 3));
      const { under, over, cover } = splitMix(map.ground[iz * map.samples + ix]);
      for (const [id, share] of [[under, 1 - cover / 255], [over, cover / 255]]) {
        if (id > 0) coats[(id - 1) >> 2][i * 4 + ((id - 1) & 3)] += share;
      }
    }
    coats.forEach((c, i) => (attributes[`coat${i}`] = new THREE.BufferAttribute(c, 4)));
    showCoats(material);
  }
  weathering(material);
  const corner = new THREE.Vector3();
  for (const [zone, index] of indices) {
    const g = new THREE.BufferGeometry();
    for (const [name, a] of Object.entries(attributes)) g.setAttribute(name, a);
    g.setIndex(index);
    // Worked out here, because it would otherwise cover every vertex on the map. Leaves room for craters.
    const box = new THREE.Box3();
    for (const i of index) box.expandByPoint(corner.fromArray(position, i * 3));
    g.boundingSphere = box.expandByScalar(MAX_DIG).getBoundingSphere(new THREE.Sphere());
    const mesh = new THREE.Mesh(g, material);
    mesh.receiveShadow = true;
    zones.addMesh(zone, mesh, box);
  }
  return (area) => {
    const first = (v: number) => clamp(Math.floor((v + map.size / 2) / cell), 0, n - 1);
    const last = (v: number) => clamp(Math.ceil((v + map.size / 2) / cell) + 2, 0, n - 1);
    const [x0, x1, z0, z1] = [first(area.minX), last(area.maxX), first(area.minZ), last(area.maxZ)];
    for (let iz = z0; iz <= z1; iz++) for (let ix = x0; ix <= x1; ix++) setVertex(ix, iz);
    setNormals(x0, x1, z0, z1);
    for (const name of ["position", "color", "normal"]) {
      for (let iz = z0; iz <= z1; iz++) attributes[name].addUpdateRange((iz * n + x0) * 3, (x1 - x0 + 1) * 3);
      attributes[name].needsUpdate = true;
    }
  };
}

/** Blend painted surfaces over the ground's own texture. Where two meet, the parts that stand out win. */
function showCoats(material: THREE.MeshLambertMaterial): void {
  const textures = coatTextures();
  material.addEventListener("dispose", () => textures.dispose());
  material.onBeforeCompile = (shader) => {
    shader.uniforms.coatTextures = { value: textures };
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>
        attribute vec4 coat0, coat1;
        varying vec4 vCoat0, vCoat1;`)
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvCoat0 = coat0; vCoat1 = coat1;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
        uniform sampler2DArray coatTextures;
        varying vec4 vCoat0, vCoat1;`)
      .replace("#include <map_fragment>", `
        vec4 bare = texture2D(map, vMapUv);
        vec2 across = dFdx(vMapUv), down = dFdy(vMapUv);
        float shares[${SURFACES.length}] = float[](${SURFACES.map((_, i) => `vCoat${i >> 2}[${i & 3}]`).join(", ")});
        vec4 coats[${SURFACES.length}];
        float left = 1.0;
        for (int i = 0; i < ${SURFACES.length}; i++) left -= shares[i];
        float stands = 0.3 + (bare.r + bare.g + bare.b) * 0.4;
        float bareTop = left > 0.01 ? left + stands * min(1.0, left * 4.0) : 0.0;
        float top = bareTop;
        for (int i = 0; i < ${SURFACES.length}; i++) {
          if (shares[i] < 0.01) continue;
          coats[i] = textureGrad(coatTextures, vec3(vMapUv, float(i)), across, down);
          shares[i] += coats[i].a * min(1.0, shares[i] * 4.0);
          top = max(top, shares[i]);
        }
        float floorAt = top - 0.35;
        float weight = max(0.0, bareTop - floorAt);
        vec3 blend = bare.rgb * weight;
        for (int i = 0; i < ${SURFACES.length}; i++) {
          float w = max(0.0, shares[i] - floorAt);
          if (shares[i] < 0.01 || w == 0.0) continue;
          blend += coats[i].rgb * w;
          weight += w;
        }
        diffuseColor.rgb *= blend / weight;`);
  };
}

/** Something lying on or growing from the ground, which sinks when the ground does. */
interface Covering {
  mesh: THREE.Mesh;
  /** For each vertex, the spot on the ground that carries it (x, z) and its height above that spot,
   *  then how high that spot was to begin with. */
  anchors: Float32Array;
}

function covering(mesh: THREE.Mesh, map: GameMap, spot: (vertex: number) => [number, number]): Covering {
  const p = mesh.geometry.attributes.position;
  const anchors = new Float32Array(p.count * 4);
  for (let i = 0; i < p.count; i++) {
    const [x, z] = spot(i);
    const ground = terrainHeight(map, x, z);
    anchors.set([x, z, p.getY(i) - ground, ground], i * 4);
  }
  mesh.geometry.setAttribute("color", new THREE.BufferAttribute(new Float32Array(p.count * 3).fill(1), 3));
  mesh.receiveShadow = true;
  return { mesh, anchors };
}

function settle({ mesh, anchors }: Covering, map: GameMap, area: Area): void {
  const { position: p, color } = mesh.geometry.attributes;
  if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
  const { min, max } = mesh.geometry.boundingBox!;
  if (max.x < area.minX || min.x > area.maxX || max.z < area.minZ || min.z > area.maxZ) return;
  for (let i = 0; i < p.count; i++) {
    const [x, z, above, before] = anchors.subarray(i * 4, i * 4 + 4);
    if (x < area.minX || x > area.maxX || z < area.minZ || z > area.maxZ) continue;
    const ground = terrainHeight(map, x, z);
    p.setY(i, ground + above);
    const shade = soot(before - ground);
    color.setXYZ(i, shade, shade, shade);
  }
  p.needsUpdate = true;
  color.needsUpdate = true;
}

/** Cut a span where it crosses from one zone into the next. */
function cutByZone(map: GameMap, middle: number, width: number): { at: number; long: number }[] {
  const [from, to] = [middle - width / 2, middle + width / 2];
  const first = Math.floor((from + map.size / 2) / ZONE) + 1;
  const cuts = [from];
  for (let line = first * ZONE - map.size / 2; line < to; line += ZONE) cuts.push(line);
  return cuts.map((start, i) => {
    const end = cuts[i + 1] ?? to;
    return { at: (start + end) / 2, long: end - start };
  }).filter((c) => c.long > 0.01);
}

/** Strips that follow the ground closely enough to look painted on. */
function roads(map: GameMap, zones: Zones): Covering[] {
  const strips = new Map<number, THREE.BufferGeometry[]>();
  const strip = (road: Road, layer: number, x: number, z: number, w: number, d: number) => {
    const g = new THREE.PlaneGeometry(w, d, Math.ceil(w), Math.ceil(d)).rotateX(-Math.PI / 2).translate(x, 0, z);
    const { position: p, normal, uv } = g.attributes;
    const along = road.d >= road.w;
    const slope = new THREE.Vector3();
    for (let k = 0; k < p.count; k++) {
      const [px, pz] = [p.getX(k), p.getZ(k)];
      // Crossing roads get slightly different heights, so they don't flicker.
      p.setY(k, terrainHeight(map, px, pz) + 0.025 + (layer % 4) * 0.008);
      const [across, on] = along ? [(px - road.x) / road.w, pz] : [(pz - road.z) / road.d, px];
      uv.setXY(k, across + 0.5, on / 6);
      // From the ground itself, so that the light doesn't change where a strip was cut.
      slope.set(
        terrainHeight(map, px - 0.5, pz) - terrainHeight(map, px + 0.5, pz), 1,
        terrainHeight(map, px, pz - 0.5) - terrainHeight(map, px, pz + 0.5),
      ).normalize();
      normal.setXYZ(k, slope.x, slope.y, slope.z);
    }
    const zone = zones.indexAt(x, z);
    strips.set(zone, [...(strips.get(zone) ?? []), g]);
  };
  map.roads.forEach((r, i) => {
    for (const x of cutByZone(map, r.x, r.w)) for (const z of cutByZone(map, r.z, r.d)) strip(r, i, x.at, z.at, x.long, z.long);
  });
  if (strips.size === 0) return [];
  const material = new THREE.MeshLambertMaterial({
    map: roadTexture(), vertexColors: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  weathering(material);
  return [...strips].map(([zone, list]) => {
    const mesh = new THREE.Mesh(mergeGeometries(list), material);
    zones.addMesh(zone, mesh);
    const p = mesh.geometry.attributes.position;
    return covering(mesh, map, (i) => [p.getX(i), p.getZ(i)]);
  });
}

function water(map: GameMap, level: number, air: Atmosphere): THREE.Mesh {
  const color = new THREE.Color(map.biome === "desert" ? 0x4d6a66 : 0x3a4a3e).lerp(air.haze, 0.4);
  const side = map.size + SKIRT * 2;
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(side, side).rotateX(-Math.PI / 2).translate(0, level, 0),
    new THREE.MeshPhongMaterial({
      color, specular: air.sun, shininess: 90, transparent: true, opacity: 0.8, depthWrite: false, map: rippleTexture(side / 9),
    }),
  );
  mesh.receiveShadow = true;
  return mesh;
}

/** Trees in the mist beyond the edge, so wooded maps don't end in a bare plain. */
function treeLine(map: GameMap, zones: Zones): void {
  if (map.biome !== "forest" && map.biome !== "swamp") return;
  const kind = map.biome === "forest" ? "pine" : "cypress";
  const [original] = originalTrees(map.biome === "forest" ? "farPine" : "farCypress");
  const random = seededRandom(23);
  const cards = new Map<number, THREE.BufferGeometry[]>();
  // As dense along a larger map's edge.
  const count = Math.round(420 * Math.max(1, map.size / 180));
  for (let i = 0; i < count; i++) {
    const out = map.size / 2 + 2 + random() * 50;
    const along = (random() * 2 - 1) * out;
    const [x, z] = [[along, -out], [along, out], [-out, along], [out, along]][i % 4];
    const h = 8 + random() * 6;
    const turn = Math.atan2(-x, -z) + (random() - 0.5) * 0.6;
    const card = original ? original.geometry.clone().scale(h, h, h) : new THREE.PlaneGeometry(h * 0.55, h).translate(0, h * 0.47, 0);
    card.rotateY(turn).translate(x, terrainHeight(map, x, z), z);
    const zone = zones.indexAt(x, z);
    cards.set(zone, [...(cards.get(zone) ?? []), card]);
  }
  const material = original?.material ?? new THREE.MeshLambertMaterial({ map: leafTexture(kind), alphaTest: 0.4 });
  weathering(material as THREE.MeshLambertMaterial, 0.6);
  for (const [zone, list] of cards) zones.addMesh(zone, new THREE.Mesh(original ? mergeGeometries(list) : cardGeometry(list), material));
}

/** Nothing grows here. */
const BARE: readonly (Surface | null)[] = ["mud", "rubble", "sand", "rock", "snow", "tarmac"];
const TUFTS: Record<Biome, number> = { desert: 1100, forest: 2600, swamp: 2200, city: 260 };

interface Patch {
  cards: THREE.BufferGeometry[];
  /** Where each card grows. */
  roots: [number, number][];
}

/** Draw a patch of cards in its zone. */
function growIn(zones: Zones, zone: number, { cards, roots }: Patch, material: THREE.Material, map: GameMap): Covering {
  const mesh = new THREE.Mesh(cardGeometry(cards), material);
  zones.addMesh(zone, mesh);
  // Four corners to a card. The second half of the mesh repeats every card for its back.
  return covering(mesh, map, (i) => roots[Math.floor(i / 4) % roots.length]);
}

function plants(map: GameMap, zones: Zones): Covering[] {
  const random = seededRandom(8);
  const patches = new Map<number, Patch>();
  const count = Math.round(TUFTS[map.biome] * (map.size / 180) ** 2);
  for (let i = 0; i < count; i++) {
    const x = (random() - 0.5) * (map.size - 16);
    const z = (random() - 0.5) * (map.size - 16);
    const s = 0.35 + random() * 0.55;
    const under = (b: { x: number; z: number }, hx: number, hz: number) => Math.abs(x - b.x) < hx + 0.3 && Math.abs(z - b.z) < hz + 0.3;
    if (solidsAround(map, x, z, 0.3).some((b) => under(b, b.hx, b.hz)) || map.roads.some((r) => under(r, r.w / 2, r.d / 2))) continue;
    if (waterDepth(map, x, z) > 0.3 || BARE.includes(surfaceAt(map, x, z))) continue;
    const zone = zones.indexAt(x, z);
    const patch = patches.get(zone) ?? { cards: [], roots: [] };
    patches.set(zone, patch);
    for (const turn of [0, Math.PI / 2]) {
      const card = new THREE.PlaneGeometry(s * 1.3, s);
      card.rotateY(turn + i);
      card.translate(x, terrainHeight(map, x, z) + s * 0.44, z);
      patch.cards.push(card);
      patch.roots.push([x, z]);
    }
  }
  if (patches.size === 0) return [];
  const material = plantMaterial(originalCard("tuft"), () => grassTexture(map.biome), GRASS[map.biome][0]);
  weathering(material, 0.6);
  return [...patches].map(([zone, patch]) => growIn(zones, zone, patch, material, map));
}

/** Cards per square metre. */
const DENSITY = { grass: 1.5, bush: 2.6 } as const;

type FoliageCoats = Record<Foliage["kind"], THREE.Material>;
function foliageCoats(map: GameMap): FoliageCoats {
  const material = {
    grass: seeThrough(plantMaterial(originalCard("tallGrass"), () => tallGrassTexture(map.biome), GRASS[map.biome][0])),
    bush: seeThrough(plantMaterial(originalCard("bush"), () => leafTexture("oak"), LEAF[map.biome], BUSH[map.biome])),
  };
  for (const m of Object.values(material)) weathering(m, 0.55);
  return material;
}

/** The bushes and tall grass that people hide in. */
function foliage(map: GameMap, zones: Zones, list: readonly Foliage[], material: FoliageCoats): Covering[] {
  const random = seededRandom(31);
  const plots = new Map<string, Patch & { kind: Foliage["kind"]; zone: number }>();
  for (const f of list) {
    const zone = zones.indexAt(f.x, f.z);
    const key = `${f.kind},${zone}`;
    const plot = plots.get(key) ?? { kind: f.kind, zone, cards: [], roots: [] };
    plots.set(key, plot);
    const nearby = solidsAround(map, f.x, f.z, Math.max(f.rx, f.rz)).filter((b) => Math.abs(b.x - f.x) < b.hx + f.rx && Math.abs(b.z - f.z) < b.hz + f.rz);
    const count = Math.ceil(Math.PI * f.rx * f.rz * DENSITY[f.kind]) + 3;
    for (let i = 0; i < count; i++) {
      const [turn, out] = [random() * Math.PI * 2, Math.sqrt(random())];
      const [x, z] = [f.x + Math.cos(turn) * out * f.rx, f.z + Math.sin(turn) * out * f.rz];
      const [size, up, spin] = [random(), random(), random() * Math.PI];
      if (nearby.some((b) => Math.abs(x - b.x) < b.hx + 0.1 && Math.abs(z - b.z) < b.hz + 0.1)) continue;
      const ground = terrainHeight(map, x, z);
      if (f.kind === "grass") {
        const h = f.h * (0.7 + size * 0.5) * (1.05 - out * out * 0.3);
        plot.cards.push(new THREE.PlaneGeometry(1.5, h).rotateY(spin).translate(x, ground + h * 0.48, z));
      } else {
        // Lower towards the edge, so a clump looks rounded.
        const top = f.h * (1.05 - out * out * 0.4);
        const s = Math.min(top, 0.9 + size * 0.6);
        const card = new THREE.PlaneGeometry(s * 1.15, s).rotateX((up - 0.5) * 0.7).rotateY(spin);
        plot.cards.push(card.translate(x, ground + s * 0.42 + up * (top - s * 0.9), z));
      }
      plot.roots.push([x, z]);
    }
  }
  return [...plots.values()].filter((p) => p.cards.length > 0).map((p) => growIn(zones, p.zone, p, material[p.kind], map));
}

/** Our own textures come in the right colours. Original ones are grey, and get `tint`. */
function plantMaterial(original: THREE.Texture | undefined, own: () => THREE.Texture, tint: THREE.ColorRepresentation, ownTint: THREE.ColorRepresentation = 0xffffff): THREE.MeshLambertMaterial {
  const material = new THREE.MeshLambertMaterial({ map: original ?? own(), color: original ? tint : ownTint, alphaTest: 0.4, vertexColors: true });
  if (original) material.color.multiplyScalar(PALE);
  return material;
}

/** Makes up for the shadows in the original pictures. */
const PALE = 2;

/** Colour of the leaves on the original bushes. */
const LEAF: Record<Biome, string> = { desert: "#6d6a3c", forest: "#4a5a30", swamp: "#535c34", city: "#55603a" };

/** Tint of the bushes, over the broadleaf texture. */
export const BUSH: Record<Biome, number> = { desert: 0xd8c08c, forest: 0xc4d0a4, swamp: 0xb8bf94, city: 0xc6c8a6 };

/** Thins leaves out close to the camera, so someone hiding can still see what's around them. */
function seeThrough(material: THREE.MeshLambertMaterial): THREE.MeshLambertMaterial {
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <alphatest_fragment>",
      `#include <alphatest_fragment>
      float grain = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
      if (smoothstep(1.2, 5.0, length(vViewPosition)) < grain) discard;`,
    );
  };
  return material;
}

/** Free the graphics memory of a scene that is no longer shown. */
export function disposeScene(scene: THREE.Scene): void {
  scene.traverse((o) => {
    if (o instanceof THREE.DirectionalLight) o.dispose();
    if (!(o instanceof THREE.Mesh || o instanceof THREE.Line || o instanceof THREE.Sprite)) return;
    if (o instanceof THREE.InstancedMesh) o.dispose();
    (o.geometry as THREE.BufferGeometry).dispose();
    for (const m of [o.material].flat() as (THREE.Material & { map?: THREE.Texture | null })[]) {
      m.map?.dispose();
      m.dispose();
    }
  });
}
