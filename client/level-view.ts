import * as THREE from "three";
import { isMadeId, type Level } from "../shared/level";
import { cover } from "./ground-weather";
import { fetchLevel, loadLocalModel, MISSING } from "./local-files";
import { joinModel, type OriginalTree } from "./originals";
import type { Zones } from "./zones";

/** A converted level and everything to draw of it. */
export interface LevelFiles {
  level: Level;
  /** The meshes of each zone, by its number. */
  pieces: { zone: number; mesh: THREE.Mesh }[];
  /** Models for `Box.tree`. */
  trees: OriginalTree[];
  sky: THREE.Object3D[];
}

export async function loadLevel(id: string): Promise<LevelFiles> {
  if (isMadeId(id)) return (await import("./level-made")).loadMade(id);
  const [level, { pieces, trees, sky, paint }] = await Promise.all([fetchLevel(id), loadLevelModel(id)]);
  return { level, pieces: pieces.map(({ zone, geometry, from }) => ({ zone, mesh: new THREE.Mesh(geometry, paint(from)) })), trees, sky };
}

/** What a converted level looks like. */
export interface LevelModel extends Pick<LevelFiles, "trees" | "sky"> {
  pieces: { zone: number; geometry: THREE.BufferGeometry; from: THREE.MeshStandardMaterial }[];
  /** The material to draw something with, which is made once. */
  paint: (from: THREE.MeshStandardMaterial) => THREE.Material;
}

export async function loadLevelModel(id: string): Promise<LevelModel> {
  const model = await loadLocalModel(`levels/${id}`);
  if (!model) throw new Error(MISSING);
  const materials = new Map<THREE.Material, THREE.Material>();
  const paint = (from: THREE.MeshStandardMaterial): THREE.Material => {
    const material = materials.get(from) ?? baked(from);
    materials.set(from, material);
    return material;
  };
  const out: LevelModel = { pieces: [], trees: [], sky: [], paint };
  for (const root of [...model.scene.children]) {
    const [kind, number] = (root.userData.name as string).split(":");
    if (kind === "sky") out.sky.push(root);
    else if (kind === "tree") {
      const { geometry, meshes } = joinModel(root);
      out.trees[Number(number)] = { geometry, material: meshes.map((m) => paint(m.material as THREE.MeshStandardMaterial)) };
    } else {
      root.traverse((o) => {
        if (o instanceof THREE.Mesh) out.pieces.push({ zone: Number(number), geometry: o.geometry as THREE.BufferGeometry, from: o.material as THREE.MeshStandardMaterial });
      });
    }
  }
  return out;
}

/** Put a level's floors, walls and sky into the scene. */
export function showLevel({ pieces, sky }: LevelFiles, scene: THREE.Scene, zones: Zones): void {
  for (const { zone, mesh } of pieces) {
    const clear = (mesh.material as THREE.Material).transparent;
    mesh.receiveShadow = true;
    mesh.castShadow = !clear;
    zones.addMesh(zone, mesh);
  }
  for (const root of sky) {
    root.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      const { map } = o.material as THREE.MeshStandardMaterial;
      o.material = new THREE.MeshBasicMaterial({ map, fog: false, depthWrite: false, depthTest: false, side: THREE.DoubleSide });
      o.renderOrder = -1;
      o.frustumCulled = false;
      o.onBeforeRender = (_r, _s, camera) => o.matrixWorld.copyPosition(camera.matrixWorld);
    });
    scene.add(root);
  }
}

/** Where the light of a material comes from: a picture of it, the corners, nowhere, or the texture with a grain over it. */
export type Lit = "light" | "corners" | "self" | "detail";
export const litBy = (from: THREE.Material): Lit => (from.userData as { lit?: Lit }).lit ?? "self";

/**
 * The original kept its light in pictures and at the corners of its models, and laid it over the texture twice as
 * bright, with the colours as they were stored. Sunlight here only takes away: where something moves through it.
 */
export function baked(from: THREE.MeshStandardMaterial, lit = litBy(from)): THREE.ShaderMaterial {
  const { map, emissiveMap: over } = from;
  const { opacity = 1 } = from.userData as { opacity?: number };
  // The shader works with the stored colours.
  for (const texture of [map, over]) {
    if (!texture) continue;
    texture.colorSpace = THREE.NoColorSpace;
    texture.anisotropy = 4;
  }
  const material = new THREE.ShaderMaterial({
    name: from.name,
    lights: true,
    fog: true,
    // For the level editor, which cuts away what is above a height.
    clipping: true,
    side: from.side,
    transparent: opacity < 1,
    depthWrite: opacity === 1,
    alphaTest: from.alphaTest,
    defines: { [`LIT_${lit.toUpperCase()}`]: "" },
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.lights, THREE.UniformsLib.fog, { picture: { value: null }, over: { value: null }, opacity: { value: opacity } }]),
    vertexShader: `
      #include <common>
      #include <fog_pars_vertex>
      #include <shadowmap_pars_vertex>
      #include <clipping_planes_pars_vertex>
      varying vec2 at;
      varying vec3 facing, seenFrom;
      #if defined(LIT_LIGHT) || defined(LIT_DETAIL)
        attribute vec2 uv1;
        varying vec2 overAt;
      #elif defined(LIT_CORNERS)
        attribute vec3 color;
        varying vec3 glow;
      #endif
      void main() {
        at = uv;
        #if defined(LIT_LIGHT) || defined(LIT_DETAIL)
          overAt = uv1;
        #elif defined(LIT_CORNERS)
          glow = color;
        #endif
        #include <beginnormal_vertex>
        #include <defaultnormal_vertex>
        #include <begin_vertex>
        #include <project_vertex>
        #include <worldpos_vertex>
        #include <shadowmap_vertex>
        #include <fog_vertex>
        #include <clipping_planes_vertex>
        facing = transformedNormal;
        seenFrom = -mvPosition.xyz;
      }`,
    fragmentShader: `
      #include <common>
      #include <packing>
      #include <fog_pars_fragment>
      #include <bsdfs>
      #include <lights_pars_begin>
      #include <shadowmap_pars_fragment>
      #include <clipping_planes_pars_fragment>
      uniform sampler2D picture, over;
      uniform float opacity;
      varying vec2 at;
      varying vec3 facing, seenFrom;
      #if defined(LIT_LIGHT) || defined(LIT_DETAIL)
        varying vec2 overAt;
      #elif defined(LIT_CORNERS)
        varying vec3 glow;
      #endif
      uniform vec3 painted;
      uniform float lieSnow, lieWet, sunny;
      const float SHADE = 0.6, DIM = 0.35;
      void main() {
        #include <clipping_planes_fragment>
        // The original drew nothing past the fog, only its sky.
        if (vFogDepth > fogFar) discard;
        vec4 own = texture2D(picture, at);
        #ifdef USE_ALPHATEST
          if (own.a < 0.4) discard;
        #endif
        // Only the sun's shadow. Each of the other lights below has its own.
        float open = 1.0;
        #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
          if (receiveShadow) {
            DirectionalLightShadow s = directionalLightShadows[0];
            open = mix(1.0, getShadow(directionalShadowMap[0], s.shadowMapSize, s.shadowIntensity, s.shadowBias, s.shadowRadius, vDirectionalShadowCoord[0]), sunny);
          }
        #endif
        float upright = transformNormalByInverseViewMatrix(normalize(facing), viewMatrix).y;
        own.rgb = mix(own.rgb * (1.0 - 0.3 * lieWet), vec3(0.6, 0.62, 0.66), smoothstep(0.35, 0.8, upright) * lieSnow * 0.9);
        vec3 color = own.rgb;
        #if defined(LIT_SELF)
          color *= mix(SHADE, 1.0, open);
        #elif defined(LIT_DETAIL)
          // Bright sand would lose its grain, and ground at night would be black.
          float gain = mix(2.0, 1.3, own.g) + 1.0 - smoothstep(0.0, 0.15, own.g);
          color *= texture2D(over, overAt).rgb * gain * mix(SHADE, 1.0, open);
        #else
          #ifdef LIT_LIGHT
            vec3 light = texture2D(over, overAt).rgb;
          #else
            vec3 light = glow;
          #endif
          // What is dark already gets no darker.
          color *= mix(max(light * SHADE, min(light, vec3(DIM))), light, open) * 2.0;
        #endif
        vec4 result = sRGBTransferEOTF(vec4(min(color, 1.0), own.a * opacity));
        result.rgb *= painted;
        #if NUM_POINT_LIGHTS > 0 || NUM_SPOT_LIGHTS > 0
          IncidentLight flash;
          vec3 tone = sRGBTransferEOTF(own).rgb;
        #endif
        #if NUM_SPOT_LIGHTS > 0
          #pragma unroll_loop_start
          for (int i = 0; i < NUM_SPOT_LIGHTS; i++) {
            getSpotLightInfo(spotLights[i], -seenFrom, flash);
            #if defined(USE_SHADOWMAP) && (UNROLLED_LOOP_INDEX < NUM_SPOT_LIGHT_SHADOWS)
              if (receiveShadow && flash.visible) flash.color *= getShadow(spotShadowMap[i], spotLightShadows[i].shadowMapSize, spotLightShadows[i].shadowIntensity, spotLightShadows[i].shadowBias, spotLightShadows[i].shadowRadius, vSpotLightCoord[i]);
            #endif
            result.rgb += tone * RECIPROCAL_PI * flash.color * max(0.0, dot(normalize(facing), flash.direction));
          }
          #pragma unroll_loop_end
        #endif
        #if NUM_POINT_LIGHTS > 0
          for (int i = 0; i < NUM_POINT_LIGHTS; i++) {
            getPointLightInfo(pointLights[i], -seenFrom, flash);
            result.rgb += tone * RECIPROCAL_PI * flash.color * max(0.0, dot(normalize(facing), flash.direction));
          }
        #endif
        gl_FragColor = result;
        #include <colorspace_fragment>
        #include <fog_fragment>
      }`,
  });
  Object.assign(material.uniforms, { picture: { value: map }, over: { value: over }, painted: cover.painted, sunny: cover.sunny, lieSnow: cover.snow, lieWet: cover.wet });
  // The shadows look for holes here.
  Object.assign(material, { map });
  material.addEventListener("dispose", () => over?.dispose());
  return material;
}
