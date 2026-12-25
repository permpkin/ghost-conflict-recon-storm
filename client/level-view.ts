import * as THREE from "three";
import { type Level, parseLevel } from "../shared/level";
import { fetchLocal, loadLocalModel } from "./local-files";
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
  const [bytes, model] = await Promise.all([fetchLocal(`levels/${id}.bin`, "GRLV"), loadLocalModel(`levels/${id}`)]);
  if (!bytes || !model) throw new Error("This level is only in games started at home, after npm run convert");
  const files: LevelFiles = { level: parseLevel(id, bytes), pieces: [], trees: [], sky: [] };
  const materials = new Map<THREE.Material, THREE.Material>();
  const paint = (from: THREE.Material): THREE.Material => {
    const material = materials.get(from) ?? baked(from as THREE.MeshStandardMaterial);
    materials.set(from, material);
    return material;
  };
  for (const root of [...model.scene.children]) {
    const [kind, number] = (root.userData.name as string).split(":");
    if (kind === "sky") files.sky.push(root);
    else if (kind === "tree") {
      const { geometry, meshes } = joinModel(root);
      files.trees[Number(number)] = { geometry, material: meshes.map((m) => paint(m.material as THREE.Material)) };
    } else {
      root.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        files.pieces.push({ zone: Number(number), mesh: new THREE.Mesh(o.geometry as THREE.BufferGeometry, paint(o.material as THREE.Material)) });
      });
    }
  }
  return files;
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

/**
 * The original kept its light in pictures and at the corners of its models, and laid it over the texture twice as
 * bright, with the colours as they were stored. Sunlight here only takes away: where something moves through it.
 */
function baked(from: THREE.MeshStandardMaterial): THREE.ShaderMaterial {
  const { map, emissiveMap: over } = from;
  const { lit = "self", opacity = 1 } = from.userData as { lit?: "light" | "corners" | "self" | "detail"; opacity?: number };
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
      #include <shadowmask_pars_fragment>
      uniform sampler2D picture, over;
      uniform float opacity;
      varying vec2 at;
      varying vec3 facing, seenFrom;
      #if defined(LIT_LIGHT) || defined(LIT_DETAIL)
        varying vec2 overAt;
      #elif defined(LIT_CORNERS)
        varying vec3 glow;
      #endif
      const float SHADE = 0.6, DIM = 0.35;
      void main() {
        // The original drew nothing past the fog, only its sky.
        if (vFogDepth > fogFar) discard;
        vec4 own = texture2D(picture, at);
        #ifdef USE_ALPHATEST
          if (own.a < 0.4) discard;
        #endif
        float open = getShadowMask();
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
        #if NUM_POINT_LIGHTS > 0
          IncidentLight flash;
          vec3 tone = sRGBTransferEOTF(own).rgb;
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
  Object.assign(material.uniforms, { picture: { value: map }, over: { value: over } });
  // The shadows look for holes here.
  Object.assign(material, { map });
  material.addEventListener("dispose", () => over?.dispose());
  return material;
}
