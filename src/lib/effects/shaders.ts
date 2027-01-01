// src/lib/effects/shaders.ts
//
// The drawing itself (WebGL 2). Pictures are kept top row first; only the
// last pass, onto the canvas, turns them over.
//
// Skin work and light are done by multiplying and by easing towards the
// person's own surrounding skin, never towards a fixed skin colour: a tone is
// evened and lit, not changed or lightened to another.

const HEAD = `#version 300 es
precision highp float;
`;

export const QUAD_VS = `${HEAD}
in vec2 p;
uniform float uFlip;
out vec2 uv;
void main() {
  uv = p * 0.5 + 0.5;
  gl_Position = vec4(p.x, p.y * uFlip, 0.0, 1.0);
}`;

export const COPY_FS = `${HEAD}
in vec2 uv; out vec4 o;
uniform sampler2D uSrc;
void main() { o = vec4(texture(uSrc, uv).rgb, 1.0); }`;

/** Along one direction; everything a pixel holds, alpha too. */
export const BLUR_FS = `${HEAD}
in vec2 uv; out vec4 o;
uniform sampler2D uSrc;
uniform vec2 uStep;
void main() {
  vec4 c = texture(uSrc, uv) * 0.1964825501511404;
  c += (texture(uSrc, uv + uStep * 1.411764705882353) + texture(uSrc, uv - uStep * 1.411764705882353)) * 0.2969069646728344;
  c += (texture(uSrc, uv + uStep * 3.2941176470588234) + texture(uSrc, uv - uStep * 3.2941176470588234)) * 0.09447039785044732;
  c += (texture(uSrc, uv + uStep * 5.176470588235294) + texture(uSrc, uv - uStep * 5.176470588235294)) * 0.010381362401148057;
  o = c;
}`;

/** Smooths small differences and keeps edges, along one direction. */
export const SMOOTH_FS = `${HEAD}
in vec2 uv; out vec4 o;
uniform sampler2D uSrc;
uniform vec2 uStep;
void main() {
  vec3 mid = texture(uSrc, uv).rgb;
  vec3 sum = mid; float total = 1.0;
  for (int i = 1; i <= 5; i++) {
    float d = float(i);
    float g = exp(-d * d / 14.0);
    for (int s = -1; s <= 1; s += 2) {
      vec3 c = texture(uSrc, uv + uStep * d * float(s)).rgb;
      vec3 e = c - mid;
      float w = g * exp(-dot(e, e) / 0.018);
      sum += c * w; total += w;
    }
  }
  o = vec4(sum / total, 1.0);
}`;

/** The person's outline, drawn to the edges in the picture rather than the finder's coarse squares. */
export const OUTLINE_FS = `${HEAD}
in vec2 uv; out vec4 o;
uniform sampler2D uMask;
uniform sampler2D uSmall;
uniform vec2 uCell;
void main() {
  vec3 mid = texture(uSmall, uv).rgb;
  float sum = 0.0, total = 0.0;
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
    vec2 at = uv + vec2(float(x), float(y)) * uCell;
    vec3 e = texture(uSmall, at).rgb - mid;
    float w = exp(-dot(e, e) / 0.012) * exp(-float(x * x + y * y) / 5.0);
    sum += texture(uMask, at).r * w; total += w;
  }
  float a = sum / total;
  // Rather a little of the person's edge than any of the room.
  o = vec4(smoothstep(0.42, 0.82, a));
}`;

/** Only what is not the person, so their colours do not glow into the blur around them. */
export const BEHIND_FS = `${HEAD}
in vec2 uv; out vec4 o;
uniform sampler2D uSrc;
uniform sampler2D uOutline;
uniform float uCover;
void main() {
  float w = mix(1.0 - texture(uOutline, uv).r, 1.0, uCover);
  w = max(w * w, 0.002);
  o = vec4(texture(uSrc, uv).rgb * w, w);
}`;

export const SHAPE_VS = `${HEAD}
in vec3 p;
out float s;
void main() { s = p.z; gl_Position = vec4(p.xy * 2.0 - 1.0, 0.0, 1.0); }`;
export const SHAPE_FS = `${HEAD}
in float s; out vec4 o;
uniform float uShown;
void main() { o = vec4(s * uShown); }`;

export const COMPOSE_FS = `${HEAD}
in vec2 uv; out vec4 o;
uniform sampler2D uSrc, uSmooth, uWide, uFaceA, uFaceB, uOutline, uBehind, uPicture;
uniform float uHasFace;
// touch up
uniform float uSkin, uBlemish, uLight, uUnderEye, uGlow, uLowLight, uSharp, uExposure, uTemp;
// makeup: colour and strength together
uniform vec4 uLip, uBlush, uShadow, uLiner;
uniform float uGloss, uBrows, uFoundation, uHighlight;
// colour look
uniform float uLook, uSat, uContrast, uGamma, uVignette, uSoft;
uniform vec3 uGain, uLift;
// background: 0 none, 1 blur, 2 picture, 3 colour. uCover: the person is not
// known yet (or not any more), so nothing of the camera shows as it is.
uniform int uBack;
uniform float uCover;
uniform vec3 uColour;
uniform vec4 uFit;
uniform float uPicReady;

float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }
/** Brighter without washing out: highlights ease off, the hue stays. */
vec3 lift(vec3 c, float k) { return c * (1.0 + k) / (1.0 + k * max(c.r, max(c.g, c.b))); }
vec3 tint(vec3 c, vec4 shade, float mask, float low, float high) {
  return mix(c, shade.rgb * mix(low, high, smoothstep(0.02, 0.8, luma(c))), shade.a * mask);
}

vec3 colourLook(vec3 c, vec3 wide) {
  vec3 g = mix(c, 1.0 - (1.0 - c) * (1.0 - wide * 0.45), uSoft);
  g = pow(max(g, 0.0), vec3(uGamma)) * uGain + uLift * (1.0 - g);
  g = mix(vec3(luma(g)), g, uSat);
  g = (g - 0.5) * uContrast + 0.5;
  vec2 d = uv - 0.5;
  g *= 1.0 - uVignette * smoothstep(0.15, 0.62, dot(d, d) * 1.6);
  return mix(c, clamp(g, 0.0, 1.0), uLook);
}

void main() {
  vec3 src = texture(uSrc, uv).rgb;
  vec3 sm = texture(uSmooth, uv).rgb;
  vec3 wide = texture(uWide, uv).rgb;
  vec4 fa = texture(uFaceA, uv) * uHasFace;
  vec4 fb = texture(uFaceB, uv) * uHasFace;
  float skin = fa.r;

  // Skin: fine grain is kept, blotches and rough patches ease into what is around them.
  vec3 detail = src - sm;
  detail = mix(detail, max(detail, vec3(-0.012)), uBlemish * skin);
  detail *= 1.0 - uSkin * 0.72 * skin;
  detail *= 1.0 - uLowLight * 0.55;
  vec3 c = sm + detail;
  float near = luma(wide);
  // Even tone: towards this person's own skin around here, at the same brightness.
  c = mix(c, wide * (luma(c) / max(near, 0.02)), uFoundation * 0.55 * skin);
  c = mix(c, mix(c, wide, 0.35), uBlemish * 0.35 * skin * step(luma(c), near));

  float dark = clamp(near / max(luma(c), 0.02), 1.0, 1.4);
  c *= mix(1.0, dark, uUnderEye * fa.a * 0.85);
  c = lift(c, uLight * 0.42 * skin);

  c = tint(c, uShadow, fb.r, 0.35, 1.25);
  c = tint(c, uBlush, fa.b, 0.45, 1.5);
  c = tint(c, uLip, fa.g, 0.45, 1.45);
  float shine = smoothstep(0.02, 0.22, luma(src) - near * 0.82);
  c += uGloss * fa.g * (shine * 0.34 + 0.035);
  c = tint(c, uLiner, fb.g, 0.5, 0.9);
  c *= 1.0 - uBrows * 0.42 * fb.b;
  c = lift(c, uHighlight * 0.75 * fb.a);

  // The whole camera picture.
  c = mix(c, pow(max(c, 0.0), vec3(0.58)), uLowLight * (1.0 - 0.55 * near));
  c += uSharp * 0.95 * (src - sm) * (1.0 - 0.75 * skin);
  c = uExposure >= 0.0 ? lift(c, uExposure * 1.1) : c * (1.0 + uExposure * 0.6);
  c *= vec3(1.0 + 0.13 * uTemp, 1.0 + 0.015 * uTemp, 1.0 - 0.15 * uTemp);
  c = 1.0 - (1.0 - clamp(c, 0.0, 1.0)) * (1.0 - wide * wide * uGlow * 0.5);

  vec3 back = c;
  if (uBack == 1) {
    vec4 b = texture(uBehind, uv);
    back = b.rgb / max(b.a, 1e-4);
  }
  c = colourLook(c, wide);
  back = colourLook(back, wide);
  if (uBack == 2) {
    // The picture keeps its own colours: a company's colours stay theirs.
    vec2 q = (uv - 0.5) * uFit.xy + 0.5;
    vec2 in01 = step(vec2(0.0), q) * step(q, vec2(1.0));
    back = mix(uColour, texture(uPicture, q).rgb, in01.x * in01.y * uPicReady);
  } else if (uBack == 3) back = uColour;

  float a = uBack == 0 ? 1.0 : texture(uOutline, uv).r * (1.0 - uCover);
  o = vec4(mix(back, c, a), 1.0);
}`;

export const SPRITE_VS = `${HEAD}
in vec2 p;
uniform vec2 uMid, uRight, uUp;
uniform vec4 uPart;
out vec2 uv;
void main() {
  // Half a unit each way from the middle, in units of the face (or picture).
  vec2 at = uMid + uRight * p.x * 0.5 + uUp * p.y * 0.5;
  uv = vec2(mix(uPart.x, uPart.z, p.x * 0.5 + 0.5), mix(uPart.w, uPart.y, p.y * 0.5 + 0.5));
  gl_Position = vec4(at.x * 2.0 - 1.0, 1.0 - at.y * 2.0, 0.0, 1.0);
}`;
export const SPRITE_FS = `${HEAD}
in vec2 uv; out vec4 o;
uniform sampler2D uSrc;
uniform float uShown;
void main() { o = texture(uSrc, uv) * uShown; }`;

/** Colour looks: numbers rather than files, the same in the Android app. */
export interface LookNumbers {
  sat: number;
  contrast: number;
  gamma: number;
  gain: [number, number, number];
  lift: [number, number, number];
  vignette: number;
  soft: number;
}
const PLAIN: LookNumbers = { sat: 1, contrast: 1, gamma: 1, gain: [1, 1, 1], lift: [0, 0, 0], vignette: 0, soft: 0 };
export const LOOK_NUMBERS: Record<string, LookNumbers> = {
  original: PLAIN,
  natural: { ...PLAIN, sat: 1.06, contrast: 1.04, gamma: 0.96 },
  studio: { ...PLAIN, sat: 1.04, contrast: 1.08, gamma: 0.88, vignette: 0.12 },
  warm: { ...PLAIN, sat: 1.08, gain: [1.08, 1.01, 0.9], lift: [0.015, 0.005, 0] },
  cool: { ...PLAIN, sat: 1.02, gain: [0.93, 1.0, 1.08], lift: [0, 0.004, 0.015] },
  cinematic: { ...PLAIN, sat: 0.92, contrast: 1.14, gain: [1.05, 1.0, 0.94], lift: [0, 0.018, 0.035], vignette: 0.3 },
  portrait: { ...PLAIN, sat: 1.05, contrast: 1.03, gamma: 0.93, gain: [1.03, 1, 0.98], vignette: 0.24, soft: 0.12 },
  mono: { ...PLAIN, sat: 0, contrast: 1.1 },
  vintage: { ...PLAIN, sat: 0.72, contrast: 0.94, gain: [1.05, 1.0, 0.86], lift: [0.06, 0.045, 0.03], vignette: 0.2 },
  golden: { ...PLAIN, sat: 1.04, gamma: 0.95, gain: [1.08, 1.01, 0.87], lift: [0.02, 0.008, 0], soft: 0.08 },
  contrast: { ...PLAIN, sat: 1.02, contrast: 1.22 },
  soft: { ...PLAIN, sat: 1, contrast: 0.98, gamma: 0.98, soft: 0.42 },
};
