/**
 * GLSL for the world (HDR, tone-mapped, may bloom) and the engraved overlay (token colours,
 * drawn after tone mapping). Every shader that writes depth includes three's logarithmic depth
 * chunks, because the scene spans 10⁻⁷ to 10⁴ AU.
 */

/**
 * 3D simplex noise, after Ashima Arts / Ian McEwan, "webgl-noise" (MIT licence,
 * https://github.com/ashima/webgl-noise), plus a 4-octave fbm.
 */
export const NOISE = /* glsl */ `
vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 mod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 permute(vec4 x) { return mod289(((x * 34.0) + 10.0) * x); }
vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }
float snoise(vec3 v) {
  const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + C.yyy;
  vec3 x3 = x0 - D.yyy;
  i = mod289(i);
  vec4 p = permute(permute(permute(i.z + vec4(0.0, i1.z, i2.z, 1.0)) + i.y +
    vec4(0.0, i1.y, i2.y, 1.0)) + i.x + vec4(0.0, i1.x, i2.x, 1.0));
  float n_ = 0.142857142857;
  vec3 ns = n_ * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);
  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0) * 2.0 + 1.0;
  vec4 s1 = floor(b1) * 2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);
  vec4 norm = taylorInvSqrt(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
  p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
  vec4 m = max(0.5 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
  m = m * m;
  return 105.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
}
float fbm(vec3 p) {
  float s = 0.0;
  float a = 0.5;
  for (int k = 0; k < 4; k++) { s += a * snoise(p); p *= 2.03; a *= 0.5; }
  return s;
}
`;

const BODY_VERTEX = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
varying vec3 vObjNormal;
varying vec3 vViewNormal;
varying vec3 vViewPos;
void main() {
  vObjNormal = normal;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vViewPos = mv.xyz;
  vViewNormal = normalize(normalMatrix * normal);
  gl_Position = projectionMatrix * mv;
  #include <logdepthbuf_vertex>
}
`;

/**
 * Star surface (PHYSICS §14.8): blackbody colour, linear limb darkening u = 0.6, granulation
 * whose cell size follows the pressure scale height (∝ T R / M relative to the radius).
 */
export const STAR = {
  vertex: BODY_VERTEX,
  fragment: /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform vec3 uColor;
uniform float uIntensity;
uniform float uCells;
uniform float uTime;
varying vec3 vObjNormal;
varying vec3 vViewNormal;
varying vec3 vViewPos;
${NOISE}
void main() {
  #include <logdepthbuf_fragment>
  float mu = clamp(dot(normalize(vViewNormal), normalize(-vViewPos)), 0.0, 1.0);
  float limb = 1.0 - 0.6 * (1.0 - mu);
  vec3 p = normalize(vObjNormal) * uCells;
  float cells = 1.0 - abs(snoise(p + vec3(0.0, 0.0, uTime)));
  float g = cells * cells - 0.55 + 0.35 * snoise(p * 0.21 - vec3(uTime * 0.3));
  gl_FragColor = vec4(uColor * uIntensity * limb * (1.0 + 0.07 * g), 1.0);
}
`,
};

/**
 * Planets: Lambert lighting from up to four stars, each coloured by its blackbody and scaled by
 * the exposure the CPU derives from the stellar flux; surface patterns by kind.
 */
export const PLANET = {
  vertex: BODY_VERTEX,
  fragment: /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform int uKind;
uniform vec3 uColA;
uniform vec3 uColB;
uniform float uContrast;
uniform float uBands;
uniform vec3 uSeed;
uniform float uTime;
uniform int uLights;
uniform vec3 uLightDir[4];
uniform vec3 uLightCol[4];
varying vec3 vObjNormal;
varying vec3 vViewNormal;
varying vec3 vViewPos;
${NOISE}
void main() {
  #include <logdepthbuf_fragment>
  vec3 n = normalize(vObjNormal);
  vec3 p = n + uSeed;
  vec3 base;
  if (uKind == 3) {
    // Gas giant: zonal bands sheared by turbulence (spin axis along +z).
    float turb = fbm(vec3(n.xy * 2.5, n.z * 9.0) + uSeed + vec3(uTime * 0.01));
    float b = sin(n.z * uBands + turb * 1.6);
    base = mix(uColA, uColB, clamp(0.5 + 0.5 * b * uContrast, 0.0, 1.0));
  } else if (uKind == 2) {
    // Ice: bright crust with fracture lines.
    float r = 1.0 - abs(snoise(p * 3.0));
    r = pow(r, 14.0);
    base = mix(uColA, uColB, r * 0.8 + 0.15 * fbm(p * 2.0));
  } else if (uKind == 1) {
    // Ocean world: sea with sparse land.
    float h = fbm(p * 1.7);
    base = mix(uColA, uColB, smoothstep(0.22, 0.3, h));
  } else if (uKind == 6) {
    base = vec3(0.0);
  } else {
    // Rocky worlds and comets: multi-octave albedo variation.
    float h = fbm(p * 2.2);
    base = mix(uColB, uColA, smoothstep(-0.45, 0.55, h));
  }
  vec3 lit = vec3(0.0);
  for (int k = 0; k < 4; k++) {
    if (k >= uLights) break;
    lit += uLightCol[k] * max(dot(n, uLightDir[k]), 0.0);
  }
  gl_FragColor = vec4(base * lit, 1.0);
}
`,
};

/** Background stars at infinity: soft points, colour and brightness per star. */
export const STARFIELD = {
  vertex: /* glsl */ `
attribute float aSize;
attribute vec3 aColor;
uniform float uPixelRatio;
varying vec3 vColor;
void main() {
  vColor = aColor;
  vec4 clip = projectionMatrix * vec4(mat3(viewMatrix) * position, 0.0);
  gl_Position = vec4(clip.xy, 0.0, clip.w);
  gl_PointSize = aSize * uPixelRatio;
}
`,
  fragment: /* glsl */ `
uniform float uExposure;
varying vec3 vColor;
void main() {
  vec2 d = gl_PointCoord - 0.5;
  float a = exp(-dot(d, d) * 18.0);
  gl_FragColor = vec4(vColor * (a * uExposure), 1.0);
}
`,
};

/**
 * Engraved ribbon (trails): screen-space quads of constant pixel width with analytic
 * antialiasing; per-vertex alpha fades the tail. Drawn after tone mapping in token colours.
 */
export const RIBBON = {
  vertex: /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute vec3 prev;
attribute vec3 next;
attribute float side;
attribute float alpha;
uniform vec2 uResolution;
uniform float uWidth;
varying float vAlpha;
varying float vDist;
vec2 screen(vec4 c) { return c.xy / max(c.w, 1e-30) * 0.5 * uResolution; }
void main() {
  vec4 c = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  vec4 cp = projectionMatrix * modelViewMatrix * vec4(prev, 1.0);
  vec4 cn = projectionMatrix * modelViewMatrix * vec4(next, 1.0);
  vec2 d = screen(cn) - screen(cp);
  float len = length(d);
  vec2 nrm = len > 1e-6 ? vec2(-d.y, d.x) / len : vec2(0.0, 1.0);
  float half_ = 0.5 * uWidth + 1.0;
  c.xy += nrm * side * half_ * 2.0 / uResolution * c.w;
  vDist = side * half_;
  vAlpha = c.w > 0.0 && cp.w > 0.0 && cn.w > 0.0 ? alpha : 0.0;
  gl_Position = c;
  #include <logdepthbuf_vertex>
}
`,
  fragment: /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform vec3 uColor;
uniform float uOpacity;
uniform float uWidth;
varying float vAlpha;
varying float vDist;
void main() {
  #include <logdepthbuf_fragment>
  float cover = clamp(0.5 * uWidth + 0.5 - abs(vDist), 0.0, 1.0);
  gl_FragColor = vec4(uColor, cover * vAlpha * uOpacity);
  #include <colorspace_fragment>
}
`,
};

/** Position glyphs: an engraved ring with a centre point, for bodies smaller than a few px. */
export const GLYPH = {
  vertex: /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute float aSize;
attribute float aAlpha;
attribute vec3 aColor;
uniform float uPixelRatio;
varying float vAlpha;
varying vec3 vColor;
varying float vSize;
void main() {
  vAlpha = aAlpha;
  vColor = aColor;
  vSize = aSize * uPixelRatio;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = vSize;
  #include <logdepthbuf_vertex>
}
`,
  fragment: /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform float uPixelRatio;
varying float vAlpha;
varying vec3 vColor;
varying float vSize;
void main() {
  #include <logdepthbuf_fragment>
  float d = length(gl_PointCoord - 0.5) * vSize;
  float ringR = 0.5 * vSize - 1.5 * uPixelRatio;
  float ring = clamp(0.5 * uPixelRatio + 0.5 - abs(d - ringR), 0.0, 1.0);
  float dot_ = clamp(1.0 * uPixelRatio + 0.5 - d, 0.0, 1.0);
  float a = max(ring, dot_) * vAlpha;
  if (a <= 0.0) discard;
  gl_FragColor = vec4(vColor, a);
  #include <colorspace_fragment>
}
`,
};

/**
 * Engraved overlay lines (prediction, plane grid, ghost future): a screen-space ribbon like
 * RIBBON, with per-vertex colour, width and a dash pattern measured in screen pixels along the
 * line, so solid, long-dash and dotted read the same at any zoom (DESIGN §3.2).
 */
export const LINE = {
  vertex: /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute vec3 prev;
attribute vec3 next;
attribute float side;
attribute float alpha;
attribute vec3 color;
attribute vec2 dash;
attribute float along;
attribute float width;
uniform vec2 uResolution;
uniform float uPixelRatio;
varying float vAlpha;
varying float vDist;
varying float vWidth;
varying vec3 vColor;
varying vec2 vDash;
varying float vAlong;
vec2 screen(vec4 c) { return c.xy / max(c.w, 1e-30) * 0.5 * uResolution; }
void main() {
  vec4 c = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  vec4 cp = projectionMatrix * modelViewMatrix * vec4(prev, 1.0);
  vec4 cn = projectionMatrix * modelViewMatrix * vec4(next, 1.0);
  vec2 d = screen(cn) - screen(cp);
  float len = length(d);
  vec2 nrm = len > 1e-6 ? vec2(-d.y, d.x) / len : vec2(0.0, 1.0);
  float w = width * uPixelRatio;
  float half_ = 0.5 * w + 1.0;
  c.xy += nrm * side * half_ * 2.0 / uResolution * c.w;
  vDist = side * half_;
  vWidth = w;
  vAlpha = c.w > 0.0 && cp.w > 0.0 && cn.w > 0.0 ? alpha : 0.0;
  vColor = color;
  vDash = dash * uPixelRatio;
  vAlong = along * uPixelRatio;
  gl_Position = c;
  #include <logdepthbuf_vertex>
}
`,
  fragment: /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
varying float vAlpha;
varying float vDist;
varying float vWidth;
varying vec3 vColor;
varying vec2 vDash;
varying float vAlong;
void main() {
  #include <logdepthbuf_fragment>
  if (vDash.x > 0.0 && mod(vAlong, vDash.x + vDash.y) > vDash.x) discard;
  float cover = clamp(0.5 * vWidth + 0.5 - abs(vDist), 0.0, 1.0);
  gl_FragColor = vec4(vColor, cover * vAlpha);
  #include <colorspace_fragment>
}
`,
};
