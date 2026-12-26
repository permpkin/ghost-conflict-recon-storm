import * as THREE from "three";
import { damp } from "../shared/math";
import { graphics } from "./graphics";

/** Pictures taken around each point. */
const TAPS = 14;

/**
 * Draws the scene, with whatever is out of focus blurred when that is on. Without any blur the scene goes straight to
 * the screen and nothing here costs anything.
 */
export class Lens {
  private readonly target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4, depthTexture: new THREE.DepthTexture(1, 1) });
  private readonly material = new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    uniforms: {
      picture: { value: this.target.texture }, depth: { value: this.target.depthTexture },
      size: { value: new THREE.Vector2() }, range: { value: new THREE.Vector2() },
      focus: { value: 10 }, aimed: { value: 0 }, distant: { value: 0 }, far: { value: 100 },
    },
    vertexShader: "varying vec2 at; void main() { at = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
    fragmentShader: `
      uniform sampler2D picture, depth;
      uniform vec2 size, range;
      uniform float focus, aimed, distant, far;
      varying vec2 at;
      float metres(vec2 p) {
        float z = texture2D(depth, p).r * 2.0 - 1.0;
        return 2.0 * range.x * range.y / (range.y + range.x - z * (range.y - range.x));
      }
      /** How far a point spreads, as a share of the height of the picture. */
      float spread(float d) {
        float lens = aimed * 0.011 * clamp(abs(1.0 / focus - 1.0 / d) * min(focus, 25.0) * 1.2 - 0.12, 0.0, 1.0);
        return max(lens, distant * 0.0045 * smoothstep(far * 0.22, far * 0.8, d));
      }
      void main() {
        float own = metres(at);
        float wide = spread(own);
        vec3 sum = texture2D(picture, at).rgb;
        float weight = 1.0;
        // Neighbours in front may spread over this point, so look as far as they could reach.
        float most = max(wide, max(aimed * 0.011, distant * 0.0045) * 0.5);
        float turn = 6.2831853 * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
        for (int i = 0; i < ${TAPS}; i++) {
          float out_ = sqrt((float(i) + 0.5) / ${TAPS}.0) * most;
          float a = turn + float(i) * 2.3999632;
          vec2 p = at + vec2(cos(a) * size.y / size.x, sin(a)) * out_;
          float d = metres(p);
          // What is behind a sharp point must not take its colour.
          float reach = d > own ? min(spread(d), wide) : spread(d);
          float share = smoothstep(out_ - 1.5 / size.y, out_ + 0.5 / size.y, reach);
          sum += texture2D(picture, p).rgb * share;
          weight += share;
        }
        gl_FragColor = vec4(sum / weight, 1.0);
        #include <colorspace_fragment>
      }`,
  });
  private readonly screen = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material);
  private readonly camera = new THREE.OrthographicCamera();
  private aimed = 0;
  private focus = 10;

  constructor(private readonly renderer: THREE.WebGLRenderer) {
    this.screen.frustumCulled = false;
  }

  /** `focus` gives how far away the aim is, or null when not aiming. It is only asked for when it is needed. */
  draw(dt: number, scene: THREE.Scene, camera: THREE.PerspectiveCamera, focus: () => number | null, sharp = false): void {
    const { renderer } = this;
    const at = !sharp && graphics.focus === "on" ? focus() : null;
    this.aimed = damp(this.aimed, at === null ? 0 : 1, 9, dt);
    if (at !== null) this.focus = damp(this.focus, at, 8, dt);
    const distant = !sharp && graphics.distance === "on";
    if (!distant && this.aimed < 0.02) return renderer.render(scene, camera);
    const { uniforms } = this.material;
    const size = renderer.getDrawingBufferSize(uniforms.size.value as THREE.Vector2);
    this.target.setSize(size.x, size.y);
    (uniforms.range.value as THREE.Vector2).set(camera.near, camera.far);
    uniforms.focus.value = this.focus;
    uniforms.aimed.value = this.aimed;
    uniforms.distant.value = distant ? 1 : 0;
    uniforms.far.value = (scene.fog as THREE.Fog).far;
    renderer.setRenderTarget(this.target);
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    renderer.render(this.screen, this.camera);
  }
}
