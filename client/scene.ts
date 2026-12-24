import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { type Biome, type Foliage, type GameMap, terrainHeight, waterDepth } from "../shared/map";
import { MAX_DIG } from "../shared/ground";
import { clamp, lerp, seededRandom } from "../shared/math";
import type { Area } from "../shared/scenery";
import { splitMix, surfaceAt, type Surface, SURFACES } from "../shared/surface";
import { type Atmosphere, atmosphere } from "./atmosphere";
import { cardGeometry } from "./scenery-view";
import { coatTextures, grassTexture, groundTexture, leafTexture, rippleTexture, roadTexture, tallGrassTexture } from "./textures";

/** Ground, sky, plants and light for one map. SceneryView draws everything solid. */
export function buildScene(map: GameMap): {
  scene: THREE.Scene;
  sun: THREE.DirectionalLight;
  /** Redraw the ground in an area where its height changed. */
  reshape: (area: Area) => void;
} {
  const air = atmosphere(map.biome, map.hour);
  const scene = new THREE.Scene();
  scene.background = air.haze;
  scene.fog = new THREE.Fog(air.haze, air.near, air.far);
  const ground = terrain(map);
  const coverings: Covering[] = [];
  scene.add(sky(air), ground.mesh, new THREE.HemisphereLight(air.sky, air.ground, air.fill));
  if (map.roads.length > 0) coverings.push(roads(map));
  if (map.water !== null) scene.add(water(map, map.water, air));
  const line = treeLine(map);
  if (line) scene.add(line);

  const sun = new THREE.DirectionalLight(air.sun, air.sunPower);
  sun.userData.offset = air.toSun;
  sun.castShadow = true;
  sun.shadow.mapSize.setScalar(1024);
  sun.shadow.bias = -0.0008;
  sun.shadow.normalBias = 0.04;
  const c = sun.shadow.camera;
  c.left = c.bottom = -32;
  c.right = c.top = 32;
  c.far = 140;
  scene.add(sun, sun.target);

  const grass = plants(map);
  if (grass) coverings.push(grass);
  coverings.push(...foliage(map));
  scene.add(...coverings.map((c) => c.mesh));
  const reshape = (area: Area) => {
    ground.refresh(area);
    for (const c of coverings) settle(c, map, area);
  };
  return { scene, sun, reshape };
}

/** Keep the shadow area around the camera's subject. Snapping stops shadow edges crawling. */
export function moveSun(sun: THREE.DirectionalLight, x: number, y: number, z: number): void {
  const snap = 2;
  sun.target.position.set(Math.round(x / snap) * snap, y, Math.round(z / snap) * snap);
  sun.position.copy(sun.target.position).add(sun.userData.offset as THREE.Vector3);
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
      },
      vertexShader: `varying vec3 d; void main() {
        d = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `varying vec3 d;
        uniform vec3 haze, zenith, clouds;
        uniform float stars;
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
          c = mix(c, clouds, smoothstep(0.45, 0.8, cloud) * smoothstep(0.02, 0.2, up) * 0.6);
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

function terrain(map: GameMap): { mesh: THREE.Mesh; refresh: (area: Area) => void } {
  // One extra ring of vertices carries the edge heights outward.
  const n = map.samples + 2;
  const cell = map.size / (map.samples - 1);
  const place = (i: number) => (i === 0 ? -SKIRT : i === n - 1 ? map.size + SKIRT : (i - 1) * cell) - map.size / 2;
  const position = new Float32Array(n * n * 3);
  const uv = new Float32Array(n * n * 2);
  const color = new Float32Array(n * n * 3);
  const index: number[] = [];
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
  for (let iz = 0; iz < n; iz++) {
    for (let ix = 0; ix < n; ix++) {
      const i = iz * n + ix;
      uv.set([place(ix) / 5, place(iz) / 5], i * 2);
      setVertex(ix, iz);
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
    coats.forEach((c, i) => g.setAttribute(`coat${i}`, new THREE.BufferAttribute(c, 4)));
    showCoats(material);
  }
  const mesh = new THREE.Mesh(g, material);
  mesh.receiveShadow = true;
  const refresh = (area: Area) => {
    const first = (v: number) => clamp(Math.floor((v + map.size / 2) / cell), 0, n - 1);
    const last = (v: number) => clamp(Math.ceil((v + map.size / 2) / cell) + 2, 0, n - 1);
    for (let iz = first(area.minZ); iz <= last(area.maxZ); iz++) {
      for (let ix = first(area.minX); ix <= last(area.maxX); ix++) setVertex(ix, iz);
    }
    for (const name of ["position", "color"]) g.attributes[name].needsUpdate = true;
    g.computeVertexNormals();
  };
  return { mesh, refresh };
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

/** Strips that follow the ground closely enough to look painted on. */
function roads(map: GameMap): Covering {
  const strips = map.roads.map(({ x, z, w, d }, i) => {
    const g = new THREE.PlaneGeometry(w, d, Math.ceil(w), Math.ceil(d)).rotateX(-Math.PI / 2).translate(x, 0, z);
    const { position: p, uv } = g.attributes;
    const along = d >= w;
    for (let k = 0; k < p.count; k++) {
      const [px, pz] = [p.getX(k), p.getZ(k)];
      // Crossing roads get slightly different heights, so they don't flicker.
      p.setY(k, terrainHeight(map, px, pz) + 0.025 + (i % 4) * 0.008);
      const [across, on] = along ? [(px - x) / w, pz] : [(pz - z) / d, px];
      uv.setXY(k, across + 0.5, on / 6);
    }
    g.computeVertexNormals();
    return g;
  });
  const material = new THREE.MeshLambertMaterial({
    map: roadTexture(), vertexColors: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  const mesh = new THREE.Mesh(mergeGeometries(strips), material);
  const p = mesh.geometry.attributes.position;
  return covering(mesh, map, (i) => [p.getX(i), p.getZ(i)]);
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
function treeLine(map: GameMap): THREE.Mesh | null {
  if (map.biome !== "forest" && map.biome !== "swamp") return null;
  const kind = map.biome === "forest" ? "pine" : "cypress";
  const random = seededRandom(23);
  const cards: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 420; i++) {
    const out = map.size / 2 + 2 + random() * 50;
    const along = (random() * 2 - 1) * out;
    const [x, z] = [[along, -out], [along, out], [-out, along], [out, along]][i % 4];
    const h = 8 + random() * 6;
    const card = new THREE.PlaneGeometry(h * 0.55, h).rotateY(Math.atan2(-x, -z) + (random() - 0.5) * 0.6);
    cards.push(card.translate(x, terrainHeight(map, x, z) + h * 0.47, z));
  }
  return new THREE.Mesh(cardGeometry(cards), new THREE.MeshLambertMaterial({ map: leafTexture(kind), alphaTest: 0.4 }));
}

/** Nothing grows here. */
const BARE: readonly (Surface | null)[] = ["mud", "rubble", "sand", "rock", "snow", "tarmac"];
const TUFTS: Record<Biome, number> = { desert: 1100, forest: 2600, swamp: 2200, city: 260 };

function plants(map: GameMap): Covering | null {
  const random = seededRandom(8);
  const grass: THREE.BufferGeometry[] = [];
  const roots: [number, number][] = [];
  const count = Math.round(TUFTS[map.biome] * (map.size / 180) ** 2);
  for (let i = 0; i < count; i++) {
    const x = (random() - 0.5) * (map.size - 16);
    const z = (random() - 0.5) * (map.size - 16);
    const s = 0.35 + random() * 0.55;
    const under = (b: { x: number; z: number }, hx: number, hz: number) => Math.abs(x - b.x) < hx + 0.3 && Math.abs(z - b.z) < hz + 0.3;
    if (map.boxes.some((b) => under(b, b.hx, b.hz)) || map.roads.some((r) => under(r, r.w / 2, r.d / 2))) continue;
    if (waterDepth(map, x, z) > 0.3 || BARE.includes(surfaceAt(map, x, z))) continue;
    for (const turn of [0, Math.PI / 2]) {
      const card = new THREE.PlaneGeometry(s * 1.3, s);
      card.rotateY(turn + i);
      card.translate(x, terrainHeight(map, x, z) + s * 0.44, z);
      grass.push(card);
      roots.push([x, z]);
    }
  }
  if (grass.length === 0) return null;
  const mesh = new THREE.Mesh(
    cardGeometry(grass),
    new THREE.MeshLambertMaterial({ map: grassTexture(map.biome), alphaTest: 0.4, vertexColors: true }),
  );
  // Four corners to a card. The second half of the mesh repeats every card for its back.
  return covering(mesh, map, (i) => roots[Math.floor(i / 4) % roots.length]);
}

/** Foliage is drawn in squares this wide, so what is off screen costs nothing. */
const PLOT = 45;
/** Cards per square metre. */
const DENSITY = { grass: 1.5, bush: 2.6 } as const;

/** The bushes and tall grass that people hide in. */
function foliage(map: GameMap): Covering[] {
  const random = seededRandom(31);
  const plots = new Map<string, { kind: Foliage["kind"]; cards: THREE.BufferGeometry[]; roots: [number, number][] }>();
  for (const f of map.foliage) {
    const key = [f.kind, Math.floor(f.x / PLOT), Math.floor(f.z / PLOT)].join();
    const plot = plots.get(key) ?? { kind: f.kind, cards: [], roots: [] };
    plots.set(key, plot);
    const nearby = map.boxes.filter((b) => Math.abs(b.x - f.x) < b.hx + f.rx && Math.abs(b.z - f.z) < b.hz + f.rz);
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
  const material = {
    grass: seeThrough(new THREE.MeshLambertMaterial({ map: tallGrassTexture(map.biome), alphaTest: 0.4, vertexColors: true })),
    bush: seeThrough(new THREE.MeshLambertMaterial({ map: leafTexture("oak"), color: BUSH[map.biome], alphaTest: 0.4, vertexColors: true })),
  };
  return [...plots.values()].filter((p) => p.cards.length > 0).map(({ kind, cards, roots }) =>
    covering(new THREE.Mesh(cardGeometry(cards), material[kind]), map, (i) => roots[Math.floor(i / 4) % roots.length]));
}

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
