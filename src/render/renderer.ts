/**
 * WebGL2 renderer (ROADMAP M2, DECISIONS D-14, D-35): HalfFloat HDR targets, emissive-only
 * bloom (threshold at luminance 1, which in this scene only stars and other emitters exceed),
 * a hue-preserving display transform, then the engraved overlay drawn in exact token colours. The overlay is depth-tested
 * against a depth-only redraw of the bodies, so a trail passing behind a planet is hidden.
 */
import { BloomEffect, Effect, EffectComposer, EffectPass, RenderPass } from 'postprocessing';
import {
  HalfFloatType,
  MeshDepthMaterial,
  NoToneMapping,
  SRGBColorSpace,
  Uniform,
  Vector3,
  WebGLRenderer,
} from 'three';
import { color, linearRgb } from '../ui/tokens';
import type { CameraRig } from './camera';
import { BODY_LAYER, type World } from './world';

/** Luminance up to which the display transform is the identity. */
const KNEE = 0.7;

/**
 * Display transform (DECISIONS D-35), one pass after bloom:
 *
 * 1. Tone curve on luminance only, so hue is kept at every level: the identity up to KNEE, then
 *    an exponential shoulder that is C¹ at the knee and tends to 1. Surface colours below the
 *    knee reach the screen exactly as computed (token-true), and a star's limb darkening stays
 *    visible above it. Off-the-shelf curves failed one or the other: AgX flattens everything
 *    above ≈ 1 to one grey, and Khronos PBR Neutral's toe subtracts the smallest channel from
 *    dim colours, which turned glare wings and faint stars red.
 * 2. Colours still out of gamut (a channel above 1) are desaturated towards their luminance just
 *    enough to fit, as overexposed film goes white.
 * 3. The display floor: empty sky is exactly ink950. A screen blend lifts black to ink950 and
 *    leaves white white.
 */
class DisplayEffect extends Effect {
  constructor(floor: readonly [number, number, number]) {
    super(
      'DisplayEffect',
      /* glsl */ `
uniform vec3 uFloor;
const float KNEE = ${KNEE.toFixed(3)};
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  vec3 c = max(inputColor.rgb, 0.0);
  float l = dot(c, LUMA);
  if (l > KNEE) {
    float lt = KNEE + (1.0 - KNEE) * (1.0 - exp(-(l - KNEE) / (1.0 - KNEE)));
    c *= lt / l;
    l = lt;
  }
  float m = max(max(c.r, c.g), c.b);
  if (m > 1.0) c = mix(c, vec3(l), clamp((m - 1.0) / max(m - l, 1e-6), 0.0, 1.0));
  c = min(c, 1.0);
  outputColor = vec4(c + uFloor * (1.0 - c), inputColor.a);
}
`,
      { uniforms: new Map([['uFloor', new Uniform(new Vector3(...floor))]]) },
    );
  }
}

export class Renderer {
  readonly gl: WebGLRenderer;
  private readonly composer: EffectComposer;
  private readonly depthOnly = new MeshDepthMaterial({ colorWrite: false });
  readonly bloom: BloomEffect;
  width = 1;
  height = 1;
  pixelRatio = 1;

  constructor(
    readonly canvas: HTMLCanvasElement,
    private readonly world: World,
    private readonly rig: CameraRig,
  ) {
    this.gl = new WebGLRenderer({
      canvas,
      antialias: false,
      stencil: false,
      depth: true,
      alpha: false,
      logarithmicDepthBuffer: true,
      powerPreference: 'high-performance',
    });
    this.gl.toneMapping = NoToneMapping;
    this.gl.outputColorSpace = SRGBColorSpace;
    // The scene is cleared to true black; DisplayEffect sets the sky's display colour.
    this.gl.setClearColor(0x000000, 1);
    const samples = Math.min(4, this.gl.capabilities.maxSamples);
    this.composer = new EffectComposer(this.gl, {
      frameBufferType: HalfFloatType,
      multisampling: samples,
    });
    this.composer.addPass(new RenderPass(world.world, rig.camera));
    const bloom = (this.bloom = new BloomEffect({
      luminanceThreshold: 1.0,
      // Soft knee: granulation crossing the threshold must not draw a ragged edge.
      luminanceSmoothing: 0.25,
      mipmapBlur: true,
      intensity: 0.6,
      radius: 0.5,
      levels: 6,
    }));
    const display = new DisplayEffect(linearRgb(color.ink950));
    this.composer.addPass(new EffectPass(rig.camera, bloom, display));
  }

  resize(widthCss: number, heightCss: number, pixelRatio: number): void {
    this.width = widthCss;
    this.height = heightCss;
    this.pixelRatio = pixelRatio;
    this.gl.setPixelRatio(pixelRatio);
    this.gl.setSize(widthCss, heightCss, false);
    this.composer.setSize(widthCss, heightCss, false);
    this.rig.camera.aspect = widthCss / heightCss;
    this.rig.camera.updateProjectionMatrix();
    this.world.setViewport(widthCss, heightCss, pixelRatio);
  }

  render(dtS: number): void {
    const gl = this.gl;
    const cam = this.rig.camera;
    this.composer.render(dtS);
    // Depth of the bodies only, into the canvas depth buffer, for the overlay's depth test.
    gl.autoClear = false;
    gl.clearDepth();
    const world = this.world.world;
    const prevOverride = world.overrideMaterial;
    cam.layers.set(BODY_LAYER);
    world.overrideMaterial = this.depthOnly;
    gl.render(world, cam);
    world.overrideMaterial = prevOverride;
    cam.layers.enableAll();
    cam.layers.set(0);
    gl.render(this.world.overlay, cam);
    gl.autoClear = true;
  }

  dispose(): void {
    this.composer.dispose();
    this.gl.dispose();
  }
}
