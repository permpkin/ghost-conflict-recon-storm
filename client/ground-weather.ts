import * as THREE from "three";
import type { Climate } from "../shared/conditions";

/** Shared by every material that lies out in the open. Belongs to the map on screen. */
export const cover = {
  snow: { value: 0 },
  wet: { value: 0 },
  /** How the light painted into converted levels changes, and how much the sun adds to it. */
  painted: { value: new THREE.Color(1, 1, 1) },
  sunny: { value: 1 },
};

export function setGroundWeather({ snow, wet, sun }: Climate, painted: THREE.Color): void {
  cover.snow.value = snow;
  cover.wet.value = wet;
  cover.painted.value.copy(painted);
  cover.sunny.value = Math.sqrt(sun);
}

const done = new WeakSet<THREE.Material>();

const COVER = `
  vec3 upright = transformNormalByInverseViewMatrix(normal, viewMatrix);
  // Snow settles on what stands out first, which is the bright part of a texture.
  float drift = min(1.0, 1.6 * dot(diffuseColor.rgb, vec3(0.3, 0.6, 0.1)));
  diffuseColor.rgb *= 1.0 - 0.38 * lieWet;
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.86, 0.9, 0.96), clamp(smoothstep(0.35, 0.8, upright.y) * lieSnow * (0.75 + 0.35 * drift), 0.0, 0.94));`;

/** Lets snow and rain settle on a textured material, on top of whatever else was changed in its shader. */
export function weathering(material: THREE.MeshLambertMaterial, share = 1): void {
  // Models are shared between maps.
  if (done.has(material)) return;
  done.add(material);
  const before = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    before.call(material, shader, renderer);
    Object.assign(shader.uniforms, { lieSnow: cover.snow, lieWet: cover.wet });
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float lieSnow, lieWet;")
      .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>\n${COVER.replace("* lieSnow", `* lieSnow * ${share.toFixed(2)}`)}`);
  };
  // Both functions look the same to the renderer for different materials, so say what differs.
  material.customProgramCacheKey = () => `${before.toString()} weather ${share}`;
}
