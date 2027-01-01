package app.neoconference.effects

/**
 * The GPU programs, all OpenGL ES 2.0: WebRTC's own contexts are ES 2, and
 * textures are shared with them.
 *
 * Texture coordinates run from the bottom left throughout.
 */
internal object Shaders {
    const val VERTEX = """
attribute vec2 aPos;
varying vec2 uv;
void main() {
  uv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}"""

    private const val HEAD = """
precision highp float;
varying vec2 uv;
float lum(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }
"""

    /** Copies, or with uFlip turns the picture over so reading it back gives the top row first. */
    const val COPY = HEAD + """
uniform sampler2D uTex;
uniform float uFlip;
void main() {
  vec2 p = uFlip > 0.5 ? vec2(uv.x, 1.0 - uv.y) : uv;
  gl_FragColor = vec4(texture2D(uTex, p).rgb, 1.0);
}"""

    /** Blur that stops at edges: a neighbour counts less the more its colour differs. */
    const val SOFTEN = HEAD + """
uniform sampler2D uTex;
uniform vec2 uStep;
void main() {
  vec3 c = texture2D(uTex, uv).rgb;
  vec3 sum = c;
  float total = 1.0;
  for (int i = 1; i <= 5; i++) {
    float k = float(i);
    float near = exp(-k * k / 14.0);
    vec3 a = texture2D(uTex, uv + uStep * k).rgb;
    vec3 b = texture2D(uTex, uv - uStep * k).rgb;
    vec3 da = a - c;
    vec3 db = b - c;
    float wa = near * exp(-dot(da, da) * 55.0);
    float wb = near * exp(-dot(db, db) * 55.0);
    sum += a * wa + b * wb;
    total += wa + wb;
  }
  gl_FragColor = vec4(sum / total, 1.0);
}"""

    /** Plain gaussian, colour and weight together. */
    const val BLUR = HEAD + """
uniform sampler2D uTex;
uniform vec2 uStep;
void main() {
  vec4 s = texture2D(uTex, uv) * 0.2042;
  s += (texture2D(uTex, uv + uStep) + texture2D(uTex, uv - uStep)) * 0.1802;
  s += (texture2D(uTex, uv + uStep * 2.0) + texture2D(uTex, uv - uStep * 2.0)) * 0.1238;
  s += (texture2D(uTex, uv + uStep * 3.0) + texture2D(uTex, uv - uStep * 3.0)) * 0.0663;
  s += (texture2D(uTex, uv + uStep * 4.0) + texture2D(uTex, uv - uStep * 4.0)) * 0.0276;
  gl_FragColor = s;
}"""

    /**
     * The room without the person in it, for blurring: otherwise the
     * person's own colours smear into a halo around them.
     */
    const val ROOM_ONLY = HEAD + """
uniform sampler2D uTex;
uniform sampler2D uMask;
uniform vec2 uTexel;
void main() {
  vec3 c = texture2D(uTex, uv + uTexel * vec2(-1.0, -1.0)).rgb;
  c += texture2D(uTex, uv + uTexel * vec2(1.0, -1.0)).rgb;
  c += texture2D(uTex, uv + uTexel * vec2(-1.0, 1.0)).rgb;
  c += texture2D(uTex, uv + uTexel * vec2(1.0, 1.0)).rgb;
  float room = 1.0 - smoothstep(0.08, 0.5, texture2D(uMask, uv).r);
  gl_FragColor = vec4(c * 0.25 * room, room);
}"""

    /**
     * Fits the 256x256 mask to the picture's own edges: each point takes the
     * mask from neighbours that look like it.
     */
    const val FIT_MASK = HEAD + """
uniform sampler2D uTex;
uniform sampler2D uMask;
uniform vec2 uCell;
void main() {
  vec3 c = texture2D(uTex, uv).rgb;
  float sum = 0.0;
  float total = 0.0;
  for (int y = -2; y <= 2; y++) {
    for (int x = -2; x <= 2; x++) {
      vec2 o = vec2(float(x), float(y));
      vec2 p = uv + o * uCell;
      vec3 d = texture2D(uTex, p).rgb - c;
      float w = exp(-dot(o, o) / 5.0) * exp(-dot(d, d) * 40.0) + 0.0001;
      sum += texture2D(uMask, p).r * w;
      total += w;
    }
  }
  float m = sum / total;
  gl_FragColor = vec4(m, m, m, 1.0);
}"""

    /** Face regions: a soft-edged shape written into one channel of a map. */
    const val REGION_VERTEX = """
attribute vec3 aPos;
varying float vA;
void main() {
  vA = aPos.z;
  gl_Position = vec4(aPos.xy * 2.0 - 1.0, 0.0, 1.0);
}"""
    const val REGION = """
precision mediump float;
varying float vA;
uniform vec4 uChannel;
void main() { gl_FragColor = uChannel * vA; }"""

    /**
     * Touch up and makeup, in one pass over the face.
     *
     * uA: skin, keep-out (eyes, brows, mouth), lips, eyelids.
     * uB: inside of the mouth, liner, brows, under the eyes.
     *
     * Light only multiplies a colour, never moves it towards white, so every
     * skin tone keeps its own hue. What goes on the lips keeps the lips' own
     * light and dark, and nothing is painted where uB.r says the mouth is
     * open.
     */
    const val FACE = HEAD + """
uniform sampler2D uTex;
uniform sampler2D uSoft;
uniform sampler2D uA;
uniform sampler2D uB;
uniform float uFace;
uniform float uSmooth;
uniform float uBlemish;
uniform float uLight;
uniform float uUnder;
uniform float uFoundation;
uniform float uGloss;
uniform float uBrows;
uniform float uHigh;
uniform vec4 uLip;
uniform vec4 uBlush;
uniform vec4 uShadow;
uniform vec4 uLiner;
uniform float uAspect;
uniform vec2 uRoll;
uniform vec4 uCheek[2];
uniform vec4 uShine[3];
uniform vec4 uFront;
uniform vec4 uLowerLip;

float spot(vec4 e) {
  vec2 d = (uv - e.xy) * vec2(uAspect, 1.0);
  d = vec2(d.x * uRoll.x + d.y * uRoll.y, d.y * uRoll.x - d.x * uRoll.y) / max(e.zw, vec2(0.0001));
  return exp(-1.6 * dot(d, d));
}
vec3 lit(vec3 c, float gain) {
  float y = lum(c);
  return c * (1.0 + (gain - 1.0) * (1.0 - smoothstep(0.62, 0.98, y)));
}

void main() {
  vec3 c = texture2D(uTex, uv).rgb;
  vec4 a = texture2D(uA, uv) * uFace;
  vec4 b = texture2D(uB, uv) * uFace;
  float skin = a.r * (1.0 - clamp(texture2D(uA, uv).g, 0.0, 1.0));
  vec3 s = texture2D(uSoft, uv).rgb;

  if (skin > 0.002) {
    // Small marks: darker than what is around them, but only a little.
    float mark = lum(s) - lum(c);
    c = mix(c, s, uBlemish * skin * smoothstep(0.012, 0.05, mark) * (1.0 - smoothstep(0.16, 0.26, mark)));
    // Texture is turned down, not removed; strong edges are left alone.
    vec3 detail = c - s;
    float fine = 1.0 - smoothstep(0.07, 0.18, abs(lum(detail)));
    c -= detail * 0.72 * uSmooth * skin * fine;
    // Foundation evens the colour and keeps the light and dark.
    c = mix(c, s * (lum(c) / max(lum(s), 0.02)), 0.75 * uFoundation * skin);
    c -= (c - s) * 0.3 * uFoundation * skin * fine;
    c = lit(c, 1.0 + 0.24 * uLight * skin * spot(uFront));
  }

  float under = b.a * (1.0 - clamp(texture2D(uA, uv).g, 0.0, 1.0));
  if (under * uUnder > 0.002) {
    float here = lum(c);
    float want = max(here, lum(texture2D(uSoft, uv - vec2(0.0, uFront.w * 0.22)).rgb));
    c *= mix(1.0, min(want / max(here, 0.02), 1.35), under * uUnder * 0.7);
  }

  if (uBlush.a > 0.0) {
    float k = max(spot(uCheek[0]), spot(uCheek[1])) * skin * uBlush.a * 0.55;
    c = mix(c, uBlush.rgb * (0.35 + 0.85 * lum(c)), k);
  }
  if (uHigh > 0.0) {
    float k = max(spot(uShine[0]), max(spot(uShine[1]), spot(uShine[2]))) * skin * uHigh;
    c = lit(c, 1.0 + 0.38 * k);
  }
  if (uShadow.a > 0.0) {
    float k = a.a * uShadow.a * 0.7;
    c = mix(c, uShadow.rgb * (0.4 + 0.8 * lum(c)), k);
  }
  c = mix(c, uLiner.rgb, b.g * uLiner.a * 0.85);
  c *= 1.0 - 0.45 * uBrows * b.b * (1.0 - smoothstep(0.55, 0.9, lum(c)));

  float inside = texture2D(uB, uv).r;
  float lips = a.b * (1.0 - inside);
  if (lips > 0.002 && (uLip.a > 0.0 || uGloss > 0.0)) {
    // Teeth beside the lip's edge: bright and nearly colourless. Only there,
    // where the lip fades out: light shining on a lip is bright and nearly
    // colourless too, and left out it would be a hole in the lipstick.
    float hi = max(c.r, max(c.g, c.b));
    float lo = min(c.r, min(c.g, c.b));
    float tooth = smoothstep(0.5, 0.68, lum(c)) * (1.0 - smoothstep(0.16, 0.3, (hi - lo) / max(hi, 0.01)));
    lips *= 1.0 - tooth * (1.0 - smoothstep(0.6, 0.95, a.b));
    float y = lum(c);
    c = mix(c, uLip.rgb * (0.42 + 1.15 * y), lips * uLip.a * 0.85);
    float wet = smoothstep(0.02, 0.12, y - lum(s)) + 0.45 * spot(uLowerLip);
    c = lit(c + vec3(0.16) * wet * uGloss * lips, 1.0 + 0.12 * uGloss * lips);
  }
  gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}"""

    /** Everything after the face: the picture's own light, the background, the colour look. */
    const val COMPOSE = HEAD + """
uniform sampler2D uTex;
uniform sampler2D uWide;
uniform sampler2D uMask;
uniform sampler2D uBack;
uniform vec2 uTexel;
uniform float uExposure;
uniform float uTemperature;
uniform float uLowLight;
uniform float uGlow;
uniform float uSharp;
/* 0: none, 1: blurred room (colour and weight), 2: a picture, 3: a flat colour. */
uniform float uMode;
uniform vec3 uColour;
/* Where the picture sits: scale, offset. */
uniform vec4 uFit;
uniform float uLook;
uniform vec4 uGrade;   /* saturation, contrast, vignette, soft */
uniform float uGamma;
uniform vec3 uGain;
uniform vec3 uLift;

vec3 own(vec3 c, vec3 wide) {
  if (uLowLight > 0.0) {
    float y = max(lum(c), 0.004);
    float up = y + 1.7 * uLowLight * y * (1.0 - y) * (1.0 - y);
    c *= up / y;
  }
  c *= pow(2.0, uExposure * 0.9);
  if (uTemperature != 0.0) {
    float y = lum(c);
    c *= vec3(1.0 + 0.16 * uTemperature, 1.0, 1.0 - 0.16 * uTemperature);
    c *= y / max(lum(c), 0.004);
  }
  if (uGlow > 0.0) c = mix(c, 1.0 - (1.0 - c) * (1.0 - wide * 0.55), uGlow * 0.45);
  return c;
}

/* The same sums in the same order as colourLook() in src/lib/effects/shaders.ts. */
vec3 colourLook(vec3 c, vec3 wide) {
  if (uLook <= 0.0) return c;
  vec3 g = mix(c, 1.0 - (1.0 - c) * (1.0 - wide * 0.45), uGrade.w);
  g = pow(max(g, 0.0), vec3(uGamma)) * uGain + uLift * (1.0 - g);
  g = mix(vec3(lum(g)), g, uGrade.x);
  g = (g - 0.5) * uGrade.y + 0.5;
  vec2 d = uv - 0.5;
  g *= 1.0 - uGrade.z * smoothstep(0.15, 0.62, dot(d, d) * 1.6);
  return mix(c, clamp(g, 0.0, 1.0), uLook);
}

void main() {
  vec3 wide = texture2D(uWide, uv).rgb;
  vec3 c = texture2D(uTex, uv).rgb;
  if (uSharp > 0.0) {
    vec3 n = texture2D(uTex, uv + vec2(uTexel.x, 0.0)).rgb + texture2D(uTex, uv - vec2(uTexel.x, 0.0)).rgb
      + texture2D(uTex, uv + vec2(0.0, uTexel.y)).rgb + texture2D(uTex, uv - vec2(0.0, uTexel.y)).rgb;
    c += clamp(c - n * 0.25, -0.12, 0.12) * 1.3 * uSharp;
  }
  c = colourLook(clamp(own(clamp(c, 0.0, 1.0), wide), 0.0, 1.0), wide);

  if (uMode > 0.5) {
    float person = smoothstep(0.42, 0.82, texture2D(uMask, uv).r);
    /* A replacement picture or colour keeps its own colours: a company's stay theirs. */
    vec3 back = uColour;
    if (uMode < 1.5) {
      vec4 r = texture2D(uBack, uv);
      back = r.a < 0.02 ? uColour : colourLook(clamp(own(r.rgb / r.a, wide), 0.0, 1.0), wide);
    } else if (uMode < 2.5) {
      vec2 p = (uv - uFit.zw) * uFit.xy;
      if (p.x >= 0.0 && p.x <= 1.0 && p.y >= 0.0 && p.y <= 1.0) back = texture2D(uBack, p).rgb;
    }
    c = mix(back, c, person);
  }
  gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}"""

    /**
     * The background alone, for whenever there is no mask to cut the person
     * out with. It has no input for the camera's picture at all, so nothing
     * of the room can come through it.
     */
    const val BACKGROUND_ONLY = HEAD + """
uniform sampler2D uBack;
uniform float uHasBack;
uniform vec3 uColour;
uniform vec4 uFit;
void main() {
  vec3 c = uColour;
  if (uHasBack > 0.5) {
    vec2 p = (uv - uFit.zw) * uFit.xy;
    if (p.x >= 0.0 && p.x <= 1.0 && p.y >= 0.0 && p.y <= 1.0) c = texture2D(uBack, p).rgb;
  }
  gl_FragColor = vec4(c, 1.0);
}"""

    /** Lens artwork: position and texture coordinates per corner, colours already multiplied by alpha. */
    const val SPRITE_VERTEX = """
attribute vec4 aPos;
varying vec2 uv;
void main() {
  uv = aPos.zw;
  gl_Position = vec4(aPos.xy * 2.0 - 1.0, 0.0, 1.0);
}"""
    const val SPRITE = """
precision mediump float;
varying vec2 uv;
uniform sampler2D uTex;
uniform float uAlpha;
void main() { gl_FragColor = texture2D(uTex, uv) * uAlpha; }"""
}

/**
 * The numbers behind each colour look: a copy of LOOK_NUMBERS in
 * src/lib/effects/shaders.ts, so a look is the same look on the web and
 * here. test/effects_settings_test.dart fails if the two differ.
 */
internal class Look(
    val sat: Float = 1f,
    val contrast: Float = 1f,
    val gamma: Float = 1f,
    val gain: FloatArray = floatArrayOf(1f, 1f, 1f),
    val lift: FloatArray = floatArrayOf(0f, 0f, 0f),
    val vignette: Float = 0f,
    val soft: Float = 0f,
) {
    companion object {
        private val all = mapOf(
            "natural" to Look(sat = 1.06f, contrast = 1.04f, gamma = 0.96f),
            "studio" to Look(sat = 1.04f, contrast = 1.08f, gamma = 0.88f, vignette = 0.12f),
            "warm" to Look(sat = 1.08f, gain = floatArrayOf(1.08f, 1.01f, 0.9f), lift = floatArrayOf(0.015f, 0.005f, 0f)),
            "cool" to Look(sat = 1.02f, gain = floatArrayOf(0.93f, 1f, 1.08f), lift = floatArrayOf(0f, 0.004f, 0.015f)),
            "cinematic" to Look(sat = 0.92f, contrast = 1.14f, gain = floatArrayOf(1.05f, 1f, 0.94f), lift = floatArrayOf(0f, 0.018f, 0.035f), vignette = 0.3f),
            "portrait" to Look(sat = 1.05f, contrast = 1.03f, gamma = 0.93f, gain = floatArrayOf(1.03f, 1f, 0.98f), vignette = 0.24f, soft = 0.12f),
            "mono" to Look(sat = 0f, contrast = 1.1f),
            "vintage" to Look(sat = 0.72f, contrast = 0.94f, gain = floatArrayOf(1.05f, 1f, 0.86f), lift = floatArrayOf(0.06f, 0.045f, 0.03f), vignette = 0.2f),
            "golden" to Look(sat = 1.04f, gamma = 0.95f, gain = floatArrayOf(1.08f, 1.01f, 0.87f), lift = floatArrayOf(0.02f, 0.008f, 0f), soft = 0.08f),
            "contrast" to Look(sat = 1.02f, contrast = 1.22f),
            "soft" to Look(sat = 1f, contrast = 0.98f, gamma = 0.98f, soft = 0.42f),
        )

        fun of(id: String): Look = all[id] ?: Look()
    }
}
