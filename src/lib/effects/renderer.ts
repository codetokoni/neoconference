// src/lib/effects/renderer.ts
//
// Draws one camera picture with every chosen effect at once (WebGL 2). One
// renderer serves both the picture others receive and the private preview:
// each camera picture is loaded once and drawn with either set of choices.

import { faceShapes, lensPlace, PARTS, type Part, type TrackedFace } from './faceGeometry';
import { drawLens, LENS_ART } from './lensArt';
import { sceneSprites, SCENE_ART, drawSceneArt } from './sceneArt';
import {
  BEHIND_FS,
  BLUR_FS,
  COMPOSE_FS,
  COPY_FS,
  LOOK_NUMBERS,
  OUTLINE_FS,
  QUAD_VS,
  SHAPE_FS,
  SHAPE_VS,
  SMOOTH_FS,
  SPRITE_FS,
  SPRITE_VS,
} from './shaders';
import { SHADES, type EffectsSettings, type LensSlot, type ShadedKey } from './settings';

type GL = WebGL2RenderingContext;
type Canvas = OffscreenCanvas | HTMLCanvasElement;
export type Picture = VideoFrame | HTMLVideoElement | ImageBitmap | HTMLCanvasElement | OffscreenCanvas;

interface Program {
  use(): void;
  set(name: string, ...v: number[]): void;
  int(name: string, v: number): void;
  /** Binds a texture to the unit this name always has. */
  tex(name: string, t: WebGLTexture | null): void;
}
interface Target {
  tex: WebGLTexture;
  fb: WebGLFramebuffer;
  w: number;
  h: number;
}

const rgb = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];

/** A canvas nobody sees; on the page's own kind where the other cannot do WebGL 2. */
export function makeCanvas(w: number, h: number): Canvas {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

let supported: boolean | null = null;
/** WebGL 2 is here. Asked once: each answer costs a graphics context. */
export function effectsSupported(): boolean {
  if (supported !== null) return supported;
  if (typeof document === 'undefined') return false;
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    supported = !!gl;
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch {
    supported = false;
  }
  return supported;
}

export interface DrawOptions {
  /** The person is not known: send only the background (a blur blurs everyone). */
  cover: boolean;
  now: number;
  fullSkin: boolean;
}

export class Renderer {
  readonly canvas: Canvas;
  lost = false;
  private gl: GL;
  private programs = new Map<string, Program>();
  private targets = new Map<string, Target>();
  private quad: WebGLVertexArrayObject;
  private shapes: WebGLVertexArrayObject;
  private shapeBuffer: WebGLBuffer;
  private src: WebGLTexture;
  private mask: WebGLTexture;
  private hasMask = false;
  private blank: WebGLTexture;
  private pictures = new Map<string, { tex: WebGLTexture; w: number; h: number }>();
  private sprites = new Map<string, WebGLTexture>();
  private faces: TrackedFace[] = [];
  private w = 0;
  private h = 0;
  /** What is already worked out for the picture loaded now. */
  private done = new Set<string>();
  private half: number;

  constructor() {
    this.canvas = makeCanvas(16, 16);
    const gl = this.canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: true, powerPreference: 'high-performance', premultipliedAlpha: true }) as GL | null;
    if (!gl) throw new Error('no WebGL 2');
    this.gl = gl;
    (this.canvas as HTMLCanvasElement).addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.lost = true;
    });
    // Weighted colours need more than 8 bits; without it the blur is only a little coarser.
    this.half = gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float') ? gl.RGBA16F : gl.RGBA8;
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    this.quad = gl.createVertexArray()!;
    gl.bindVertexArray(this.quad);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.shapes = gl.createVertexArray()!;
    gl.bindVertexArray(this.shapes);
    this.shapeBuffer = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.shapeBuffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    this.src = this.texture();
    this.mask = this.texture();
    this.blank = this.texture();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
  }

  /* ---- plumbing ---- */

  private texture(): WebGLTexture {
    const gl = this.gl;
    const t = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, t);
    for (const [k, v] of [
      [gl.TEXTURE_MIN_FILTER, gl.LINEAR],
      [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
    ])
      gl.texParameteri(gl.TEXTURE_2D, k, v);
    return t;
  }

  private program(name: string, vs: string, fs: string): Program {
    const had = this.programs.get(name);
    if (had) return had;
    const gl = this.gl;
    const p = gl.createProgram()!;
    for (const [type, source] of [
      [gl.VERTEX_SHADER, vs],
      [gl.FRAGMENT_SHADER, fs],
    ] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, source);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(`${name}: ${gl.getShaderInfoLog(s)}`);
      gl.attachShader(p, s);
      gl.deleteShader(s);
    }
    gl.bindAttribLocation(p, 0, 'p');
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(`${name}: ${gl.getProgramInfoLog(p)}`);
    const where = new Map<string, WebGLUniformLocation | null>();
    const loc = (n: string) => {
      if (!where.has(n)) where.set(n, gl.getUniformLocation(p, n));
      return where.get(n)!;
    };
    const units = new Map<string, number>();
    const made: Program = {
      use: () => gl.useProgram(p),
      set: (n, ...v) => {
        const l = loc(n);
        if (v.length === 1) gl.uniform1f(l, v[0]);
        else if (v.length === 2) gl.uniform2f(l, v[0], v[1]);
        else if (v.length === 3) gl.uniform3f(l, v[0], v[1], v[2]);
        else gl.uniform4f(l, v[0], v[1], v[2], v[3]);
      },
      int: (n, v) => gl.uniform1i(loc(n), v),
      tex: (n, t) => {
        if (!units.has(n)) units.set(n, units.size);
        const u = units.get(n)!;
        gl.activeTexture(gl.TEXTURE0 + u);
        gl.bindTexture(gl.TEXTURE_2D, t ?? this.blank);
        gl.uniform1i(loc(n), u);
      },
    };
    this.programs.set(name, made);
    return made;
  }

  private target(name: string, w: number, h: number, format?: number): Target {
    const gl = this.gl;
    w = Math.max(1, Math.round(w));
    h = Math.max(1, Math.round(h));
    const had = this.targets.get(name);
    if (had && had.w === w && had.h === h) return had;
    const tex = had?.tex ?? this.texture();
    const fb = had?.fb ?? gl.createFramebuffer()!;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    const f = format ?? gl.RGBA8;
    gl.texImage2D(gl.TEXTURE_2D, 0, f, w, h, 0, gl.RGBA, f === gl.RGBA8 ? gl.UNSIGNED_BYTE : gl.HALF_FLOAT, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const t = { tex, fb, w, h };
    this.targets.set(name, t);
    return t;
  }

  private to(t: Target | null): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, t?.fb ?? null);
    gl.viewport(0, 0, t?.w ?? this.w, t?.h ?? this.h);
  }

  private quadPass(p: Program, t: Target | null): void {
    const gl = this.gl;
    p.set('uFlip', t ? 1 : -1);
    this.to(t);
    gl.bindVertexArray(this.quad);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private blur(name: string, t: Target, radius: number, times = 1, format?: number): void {
    const p = this.program('blur', QUAD_VS, BLUR_FS);
    const other = this.target(`${name}~`, t.w, t.h, format);
    p.use();
    for (let i = 0; i < times; i++) {
      p.tex('uSrc', t.tex);
      p.set('uStep', radius / t.w, 0);
      this.quadPass(p, other);
      p.tex('uSrc', other.tex);
      p.set('uStep', 0, radius / t.h);
      this.quadPass(p, t);
    }
  }

  /* ---- what comes in ---- */

  /** A new camera picture, drawn at w × h. */
  load(picture: Picture, w: number, h: number): void {
    const gl = this.gl;
    if (this.w !== w || this.h !== h) {
      this.w = this.canvas.width = w;
      this.h = this.canvas.height = h;
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.src);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, picture as TexImageSource);
    this.done.clear();
  }

  setPerson(mask: Uint8Array | null, w = 0, h = 0): void {
    const gl = this.gl;
    this.hasMask = !!mask;
    this.done.delete('outline');
    if (!mask) return;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.mask);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, w, h, 0, gl.RED, gl.UNSIGNED_BYTE, mask);
  }

  setFaces(faces: TrackedFace[]): void {
    this.faces = faces;
    this.done.delete('faces');
  }

  /** A replacement background, kept under its name until dropped. */
  setPicture(key: string, picture: Picture, w: number, h: number): void {
    const gl = this.gl;
    const tex = this.pictures.get(key)?.tex ?? this.texture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, picture as TexImageSource);
    this.pictures.set(key, { tex, w, h });
  }
  hasPicture = (key: string): boolean => this.pictures.has(key);
  keepPictures(keys: Set<string>): void {
    this.pictures.forEach((p, k) => {
      if (keys.has(k)) return;
      this.gl.deleteTexture(p.tex);
      this.pictures.delete(k);
    });
  }

  /* ---- steps, each worked out at most once a picture ---- */

  private once(name: string, make: () => void): void {
    if (this.done.has(name)) return;
    make();
    this.done.add(name);
  }

  private shrink(name: string, h: number): Target {
    const k = Math.min(1, h / this.h);
    const t = this.target(name, this.w * k, this.h * k);
    this.once(name, () => {
      const p = this.program('copy', QUAD_VS, COPY_FS);
      p.use();
      p.tex('uSrc', this.src);
      this.quadPass(p, t);
    });
    return t;
  }

  private wide(): Target {
    // In steps, so nothing small sparkles in the big blur.
    const a = this.shrink('small', 270);
    const t = this.target('wide', a.w / 3, a.h / 3);
    this.once('wide', () => {
      const p = this.program('copy', QUAD_VS, COPY_FS);
      p.use();
      p.tex('uSrc', a.tex);
      this.quadPass(p, t);
      this.blur('wide', t, 1.4, 2);
    });
    return t;
  }

  private smooth(full: boolean): Target {
    const from = this.shrink(full ? 'mid' : 'small', full ? 540 : 270);
    const name = full ? 'smooth' : 'smooth-';
    const a = this.target(`${name}a`, from.w, from.h);
    const b = this.target(name, from.w, from.h);
    this.once(name, () => {
      const p = this.program('smooth', QUAD_VS, SMOOTH_FS);
      p.use();
      p.tex('uSrc', from.tex);
      p.set('uStep', 1 / from.w, 0);
      this.quadPass(p, a);
      p.tex('uSrc', a.tex);
      p.set('uStep', 0, 1 / from.h);
      this.quadPass(p, b);
    });
    return b;
  }

  private outline(): Target {
    const small = this.shrink('small', 270);
    const t = this.target('outline', small.w, small.h);
    this.once('outline', () => {
      const gl = this.gl;
      if (!this.hasMask) {
        this.to(t);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        return;
      }
      const p = this.program('outline', QUAD_VS, OUTLINE_FS);
      p.use();
      p.tex('uMask', this.mask);
      p.tex('uSmall', small.tex);
      p.set('uCell', 1.2 / t.w, 1.2 / t.h);
      this.quadPass(p, t);
    });
    return t;
  }

  private faceMasks(): [Target, Target] {
    const k = Math.min(1, 540 / this.h);
    const a = this.target('faceA', this.w * k, this.h * k);
    const b = this.target('faceB', this.w * k, this.h * k);
    this.once('faces', () => {
      const gl = this.gl;
      const p = this.program('shape', SHAPE_VS, SHAPE_FS);
      const all = this.faces.map((f) => ({ f, s: faceShapes(f.points, this.w / this.h) }));
      gl.enable(gl.BLEND);
      for (const [t, parts] of [
        [a, PARTS.slice(0, 4)],
        [b, PARTS.slice(4)],
      ] as [Target, Part[]][]) {
        this.to(t);
        gl.colorMask(true, true, true, true);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        p.use();
        gl.bindVertexArray(this.shapes);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.shapeBuffer);
        const draw = (v: number[], shown: number) => {
          gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STREAM_DRAW);
          p.set('uShown', shown);
          gl.drawArrays(gl.TRIANGLES, 0, v.length / 3);
        };
        for (const { f, s } of all) {
          parts.forEach((part, i) => {
            gl.colorMask(i === 0, i === 1, i === 2, i === 3);
            // The strongest, not the sum, where two triangles share an edge.
            gl.blendEquation(gl.MAX);
            gl.blendFunc(gl.ONE, gl.ONE);
            draw(s.add[part], f.shown);
            if (part !== 'skin') return;
            gl.blendEquation(gl.FUNC_ADD);
            gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_COLOR);
            draw(s.notSkin, 1);
          });
        }
      }
      gl.blendEquation(gl.FUNC_ADD);
      gl.colorMask(true, true, true, true);
      gl.disable(gl.BLEND);
      // Softened by the size of the face: a far face has finer edges.
      const span = Math.max(0.03, ...this.faces.map((f) => Math.abs(f.points[454 * 3] - f.points[234 * 3]))) * a.w;
      this.blur('faceA', a, Math.min(3, span / 110));
      this.blur('faceB', b, Math.min(1.2, span / 260));
    });
    return [a, b];
  }

  /* ---- drawing it ---- */

  draw(s: EffectsSettings, o: DrawOptions): void {
    const gl = this.gl;
    gl.disable(gl.BLEND);
    const { touchUp: t, makeup: m, background: bg } = s;
    const wide = this.wide();
    const smooth = this.smooth(o.fullSkin);
    const hasFace = this.faces.length > 0;
    const [fa, fb] = hasFace ? this.faceMasks() : [null, null];
    const back = bg.type === 'none' || (bg.type === 'blur' && bg.amount === 0 && !o.cover) ? 0 : bg.type === 'blur' ? 1 : bg.type === 'colour' ? 3 : 2;
    const outline = back ? this.outline() : null;

    let behind: Target | null = null;
    if (back === 1) {
      const amount = o.cover ? 100 : bg.type === 'blur' ? bg.amount : 0;
      const small = this.shrink('small', 270);
      behind = this.target('behind', small.w / 2, small.h / 2, this.half);
      const p = this.program('behind', QUAD_VS, BEHIND_FS);
      p.use();
      p.tex('uSrc', small.tex);
      p.tex('uOutline', outline!.tex);
      p.set('uCover', o.cover ? 1 : 0);
      this.quadPass(p, behind);
      // The spread, as a share of the picture's height, so it is as strong at
      // every size: 3% light, 5% medium, 8% strong. Each pass is wider than
      // the one before, which is smooth in four where equal ones need ten.
      const spread = (o.cover ? 0.14 : 0.01 + (amount / 100) * 0.075) * behind.h;
      for (const step of [0.4, 0.8, 1.2, 1.6]) this.blur('behind', behind, (spread / 4.27) * step, 1, this.half);
    }

    const p = this.program('compose', QUAD_VS, COMPOSE_FS);
    p.use();
    p.tex('uSrc', this.src);
    p.tex('uSmooth', smooth.tex);
    p.tex('uWide', wide.tex);
    p.tex('uFaceA', fa?.tex ?? null);
    p.tex('uFaceB', fb?.tex ?? null);
    p.tex('uOutline', outline?.tex ?? null);
    p.tex('uBehind', behind?.tex ?? null);
    p.set('uHasFace', hasFace ? 1 : 0);
    const n = (v: number) => v / 100;
    p.set('uSkin', n(t.smooth));
    p.set('uBlemish', n(t.blemish));
    p.set('uLight', n(t.light));
    p.set('uUnderEye', n(t.underEye));
    p.set('uGlow', n(t.glow));
    p.set('uLowLight', n(t.lowLight));
    p.set('uSharp', n(t.sharpness));
    p.set('uExposure', (t.exposure - 50) / 50);
    p.set('uTemp', (t.temperature - 50) / 50);
    const shaded = (name: string, k: ShadedKey, strength: number) =>
      p.set(name, ...rgb((SHADES[k].find((x) => x.id === m[k].shade) ?? SHADES[k][0]).hex), n(m[k].amount) * strength);
    shaded('uLip', 'lipstick', 0.85);
    shaded('uBlush', 'blush', 0.5);
    shaded('uShadow', 'eyeshadow', 0.7);
    shaded('uLiner', 'eyeliner', 0.95);
    p.set('uGloss', n(m.gloss));
    p.set('uBrows', n(m.brows));
    p.set('uFoundation', n(m.foundation));
    p.set('uHighlight', n(m.highlighter));
    const look = LOOK_NUMBERS[s.look.id] ?? LOOK_NUMBERS.original;
    p.set('uLook', s.look.id === 'original' ? 0 : n(s.look.amount));
    p.set('uSat', look.sat);
    p.set('uContrast', look.contrast);
    p.set('uGamma', look.gamma);
    p.set('uGain', ...look.gain);
    p.set('uLift', ...look.lift);
    p.set('uVignette', look.vignette);
    p.set('uSoft', look.soft);
    p.int('uBack', back);
    p.set('uCover', o.cover ? 1 : 0);
    const pic = bg.type === 'preset' || bg.type === 'custom' ? this.pictures.get(pictureKey(bg)) : undefined;
    p.tex('uPicture', pic?.tex ?? null);
    p.set('uPicReady', pic ? 1 : 0);
    // Until the picture is here, and round one shown whole: a quiet dark colour.
    p.set('uColour', ...(bg.type === 'colour' ? rgb(bg.colour) : ([0.055, 0.075, 0.12] as [number, number, number])));
    const out = this.w / this.h;
    const its = pic ? pic.w / pic.h : out;
    const contain = bg.type === 'custom' && bg.fit === 'contain';
    const wider = its > out;
    const fit: [number, number] = wider === contain ? [1, its / out] : [out / its, 1];
    p.set('uFit', fit[0], fit[1], 0, 0);
    this.quadPass(p, null);

    if (!o.cover) this.wear(s);
    this.scene(s, o.now);
  }

  /* ---- lenses ---- */

  private sprite(id: string, size: number, art: (c: CanvasRenderingContext2D, size: number) => void): WebGLTexture {
    const had = this.sprites.get(id);
    if (had) return had;
    const c = makeCanvas(size, size);
    art(c.getContext('2d') as CanvasRenderingContext2D, size);
    const gl = this.gl;
    const t = this.texture();
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c as TexImageSource);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    this.sprites.set(id, t);
    return t;
  }

  private put(tex: WebGLTexture, mid: number[], right: number[], up: number[], shown: number): void {
    const gl = this.gl;
    const p = this.program('sprite', SPRITE_VS, SPRITE_FS);
    p.use();
    p.tex('uSrc', tex);
    p.set('uMid', mid[0], mid[1]);
    p.set('uRight', right[0], right[1]);
    p.set('uUp', up[0], up[1]);
    p.set('uPart', 0, 0, 1, 1);
    p.set('uShown', shown);
    this.to(null);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(this.quad);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.disable(gl.BLEND);
  }

  private wear(s: EffectsSettings): void {
    for (const f of this.faces) {
      // Hats last: over the arms of glasses.
      for (const slot of ['face', 'eyes', 'head'] as Exclude<LensSlot, 'scene'>[]) {
        const id = s.lenses[slot];
        const art = id ? LENS_ART[id] : null;
        if (!id || !art) continue;
        const at = lensPlace(f.points, slot, this.w / this.h);
        const mid = [at.x + at.right[0] * art.x + at.up[0] * art.y, at.y + at.right[1] * art.x + at.up[1] * art.y];
        const k = art.size;
        this.put(this.sprite(id, 512, (c, size) => drawLens(id, c, size)), mid, [at.right[0] * k, at.right[1] * k], [at.up[0] * k, at.up[1] * k], f.shown);
      }
    }
  }

  private scene(s: EffectsSettings, now: number): void {
    const id = s.lenses.scene;
    if (!id || !SCENE_ART[id]) return;
    const aspect = this.w / this.h;
    for (const q of sceneSprites(id, now / 1000)) {
      const [c, n] = [Math.cos(q.turn) * q.size, Math.sin(q.turn) * q.size];
      this.put(
        this.sprite(`${id}:${q.art}`, 128, (ctx, size) => drawSceneArt(id, q.art, ctx, size)),
        [q.x, q.y],
        [(c * q.squash) / aspect, n * q.squash],
        [n / aspect, -c],
        q.shown,
      );
    }
  }

  destroy(): void {
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
    this.lost = true;
    this.programs.clear();
    this.targets.clear();
    this.sprites.clear();
    this.pictures.clear();
  }
}

export const pictureKey = (b: { type: 'preset'; key: string } | { type: 'custom'; id: string }): string => (b.type === 'preset' ? `preset:${b.key}` : `custom:${b.id}`);
