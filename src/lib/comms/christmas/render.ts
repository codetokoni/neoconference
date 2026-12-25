// Draws one person's Christmas card: 1200 × 1350 JPEG. Server only.
// The same file is copied into each Neo app. Artwork, fonts and the app's own
// logo are trusted files shipped with it; nothing here takes a path or
// address from a profile.
//
// A name with a character none of the shipped fonts can draw is refused
// (CardRenderError "glyphs") instead of printing empty boxes.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createCanvas, GlobalFonts, loadImage, type Image, type SKRSContext2D } from "@napi-rs/canvas";

export const CARD_WIDTH = 1200;
export const CARD_HEIGHT = 1350;

export class CardRenderError extends Error {
  readonly why: "glyphs" | "too_long";
  constructor(why: "glyphs" | "too_long", message: string) {
    super(message);
    this.why = why;
    this.name = "CardRenderError";
  }
}

const FONTS: Array<[family: string, file: string]> = [
  ["XmasDisplay", "PlayfairDisplay_700Bold_Italic.ttf"],
  ["XmasNotoSerif", "NotoSerif_700Bold_Italic.ttf"],
  ["XmasArabic", "NotoNaskhArabic_700Bold.ttf"],
  ["XmasHebrew", "NotoSerifHebrew_700Bold.ttf"],
  ["XmasDevanagari", "NotoSerifDevanagari_700Bold.ttf"],
  ["XmasEthiopic", "NotoSerifEthiopic_700Bold.ttf"],
  ["XmasHan", "NotoSerifSC_700Bold_subset.ttf"],
  ["XmasBody", "Lora_400Regular.ttf"],
  ["XmasSign", "Lora_400Regular_Italic.ttf"],
  ["XmasSans", "DMSans_700Bold.ttf"],
];
/** Fonts a name may use, in order of preference. */
const NAME_FONTS = FONTS.slice(0, 7).map(([f]) => f);

/** Code points a TrueType file has glyphs for (cmap formats 4 and 12). */
export function coveredCodePoints(b: Buffer): Set<number> {
  const out = new Set<number>();
  const tables = b.readUInt16BE(4);
  let cmap = -1;
  for (let i = 0; i < tables; i++) if (b.toString("latin1", 12 + i * 16, 16 + i * 16) === "cmap") cmap = b.readUInt32BE(12 + i * 16 + 8);
  if (cmap < 0) return out;
  const offsets = new Set<number>();
  for (let i = 0; i < b.readUInt16BE(cmap + 2); i++) offsets.add(cmap + b.readUInt32BE(cmap + 4 + i * 8 + 4));
  for (const t of offsets) {
    const format = b.readUInt16BE(t);
    if (format === 12) {
      for (let i = 0; i < b.readUInt32BE(t + 12); i++) {
        const g = t + 16 + i * 12;
        for (let c = b.readUInt32BE(g); c <= b.readUInt32BE(g + 4); c++) out.add(c);
      }
    } else if (format === 4) {
      const n = b.readUInt16BE(t + 6) / 2;
      const [ends, starts, deltas, ranges] = [t + 14, t + 16 + n * 2, t + 16 + n * 4, t + 16 + n * 6];
      for (let i = 0; i < n; i++) {
        const end = b.readUInt16BE(ends + i * 2);
        const start = b.readUInt16BE(starts + i * 2);
        const delta = b.readUInt16BE(deltas + i * 2);
        const range = b.readUInt16BE(ranges + i * 2);
        for (let c = start; c <= end && c !== 0xffff; c++) {
          let g = c;
          if (range) {
            const at = ranges + i * 2 + range + (c - start) * 2;
            g = at + 2 <= b.length ? b.readUInt16BE(at) : 0;
            if (!g) continue;
          }
          if ((g + delta) & 0xffff) out.add(c);
        }
      }
    }
  }
  return out;
}

interface Kit {
  art: Promise<Image>;
  covers: Map<string, Set<number>>;
}
const kits = new Map<string, Kit>();

function kit(dir: string): Kit {
  let k = kits.get(dir);
  if (!k) {
    const covers = new Map<string, Set<number>>();
    for (const [family, file] of FONTS) {
      const bytes = readFileSync(join(dir, "fonts", file));
      if (!GlobalFonts.register(bytes, family)) throw new Error(`Could not load the card font ${family}`);
      covers.set(family, coveredCodePoints(bytes));
    }
    k = { art: loadImage(readFileSync(join(dir, "bethlehem.jpg"))), covers };
    kits.set(dir, k);
  }
  return k;
}

const IGNORABLE = /[\s\u200c\u200d\ufe00-\ufe0f]/u;

/** The font list for a line of text, or the characters nothing can draw. */
export function fontsFor(text: string, dir: string): { families: string } | { missing: string[] } {
  const { covers } = kit(dir);
  const need = [...new Set(text)].filter((c) => !IGNORABLE.test(c));
  const missing = need.filter((c) => !NAME_FONTS.some((f) => covers.get(f)!.has(c.codePointAt(0)!)));
  if (missing.length) return { missing };
  // One font for the whole line when one has everything, so letters and
  // their accents are never drawn from two different fonts.
  const whole = NAME_FONTS.find((f) => need.every((c) => covers.get(f)!.has(c.codePointAt(0)!)));
  const order = whole ? [whole, ...NAME_FONTS.filter((f) => f !== whole)] : NAME_FONTS;
  return { families: order.join(", ") };
}

const TEAL = "#073e36";
const DARK = "#183d34";
const RED = "#942032";
const GILT = "#b58436";
type G = SKRSContext2D;

function fit(g: G, text: string, style: (px: number) => string, max: number, min: number, limit: number, lines: 1 | 2 = 1) {
  const splits: string[][] = [];
  if (lines === 2) {
    const words = text.split(" ");
    for (let i = 1; i < words.length; i++) if (!(words[0] === "Dear" && i === 1)) splits.push([words.slice(0, i).join(" "), words.slice(i).join(" ")]);
    const parts = Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text), (s) => s.segment);
    if (words.length <= 2 && parts.length > 22) {
      const mid = Math.floor(parts.length / 2);
      splits.push([parts.slice(0, mid).join(""), parts.slice(mid).join("")]);
    }
  }
  for (let size = max; size >= min; size--) {
    g.font = style(size);
    const w = g.measureText(text).width;
    if (w <= limit) return { font: g.font, lines: [text], w, size };
    if (size > 61) continue;
    let best: { font: string; lines: string[]; w: number; size: number } | null = null;
    for (const s of splits) {
      const sw = Math.max(...s.map((t) => g.measureText(t).width));
      if (sw <= limit && (!best || sw < best.w)) best = { font: g.font, lines: s, w: sw, size };
    }
    if (best) return best;
  }
  throw new CardRenderError("too_long", "The text does not fit the card");
}

function line(g: G, x: number, y: number, x2: number, y2: number, color: string, w: number) {
  g.beginPath();
  g.moveTo(x, y);
  g.lineTo(x2, y2);
  g.lineWidth = w;
  g.strokeStyle = color;
  g.stroke();
}
function star(g: G, x: number, y: number, size: number) {
  g.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4;
    const r = i % 2 ? size * 0.29 : size;
    g.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r * 1.2);
  }
  g.closePath();
  g.fillStyle = GILT;
  g.fill();
}
function centered(g: G, s: string, x: number, y: number) {
  const m = g.measureText(s);
  g.fillText(s, x, y + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2);
}

export interface CardText {
  salutation: string;
  blessing: readonly string[];
  app: string;
}

/** `logo`: the app's own approved mark (PNG or SVG bytes). Without it the name stands alone. */
export async function renderCard(copy: CardText, logo: Buffer | null, assetDir: string): Promise<Buffer> {
  const fonts = fontsFor(copy.salutation, assetDir);
  if ("missing" in fonts) throw new CardRenderError("glyphs", `No font for ${fonts.missing.map((c) => "U+" + c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")).join(" ")}`);
  const [art, mark] = await Promise.all([kit(assetDir).art, logo ? loadImage(logo) : null]);
  const c = createCanvas(CARD_WIDTH, CARD_HEIGHT);
  const g = c.getContext("2d");
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = "high";
  g.drawImage(art, 0, 0, 1200, 800);
  const paper = g.createLinearGradient(0, 800, 0, CARD_HEIGHT);
  paper.addColorStop(0, "#fff9e9");
  paper.addColorStop(0.4, "#fffdf5");
  paper.addColorStop(1, "#fbefd6");
  g.fillStyle = paper;
  g.fillRect(0, 800, CARD_WIDTH, CARD_HEIGHT - 800);
  line(g, 0, 801, CARD_WIDTH, 801, "#dcb65e", 4);
  for (const side of [-1, 1]) {
    const x = 600 + side * 564;
    line(g, x, 801, x, CARD_HEIGHT - 36, GILT, 2);
    line(g, x - side * 9, 801, x - side * 9, 862, "#dcbb71", 1.4);
    line(g, x - side * 9, CARD_HEIGHT - 45, x - side * 9, CARD_HEIGHT - 106, "#dcbb71", 1.4);
    line(g, x - side * 9, CARD_HEIGHT - 45, x - side * 70, CARD_HEIGHT - 45, "#dcbb71", 1.4);
    star(g, x - side * 9, 869, 6);
    star(g, x - side * 9, CARD_HEIGHT - 112, 6);
    star(g, x - side * 76, CARD_HEIGHT - 45, 6);
  }
  line(g, 36, CARD_HEIGHT - 36, 1164, CARD_HEIGHT - 36, GILT, 2);
  g.textAlign = "center";
  g.textBaseline = "alphabetic";
  g.direction = "ltr";

  // "Dear أمينة," is an English line with a name inside: the name runs right
  // to left, the line does not, so its comma stays at the end.
  const h = fit(g, copy.salutation, (s) => `italic bold ${s}px ${fonts.families}`, 96, 32, 990, 2);
  g.font = h.font;
  if (h.w < 845) {
    for (const side of [-1, 1]) {
      const x = 600 + side * (h.w / 2 + 42);
      line(g, x, 914, 600 + side * Math.min(500, h.w / 2 + 158), 914, GILT, 1.65);
      star(g, x, 914, 9);
    }
  }
  g.fillStyle = RED;
  h.lines.forEach((t, i) => centered(g, /[\u0590-\u08ff\ufb1d-\ufefc]/u.test(t) && t.endsWith(",") ? `${t.slice(0, -1)}\u200e,` : t, 600, 911 + (i - (h.lines.length - 1) / 2) * h.size * 1.16));
  g.fillStyle = DARK;
  copy.blessing.forEach((t, i) => {
    g.font = fit(g, t, (s) => `${s}px XmasBody`, 46, 36, 1046).font;
    centered(g, t, 600, 1039 + i * 64);
  });
  g.font = "italic 39px XmasSign";
  g.fillStyle = "#795320";
  centered(g, "With love from", 600, 1195);
  const logoW = mark ? Math.min(170, (70 * mark.width) / mark.height) : 0;
  const logoH = mark ? (logoW * mark.height) / mark.width : 0;
  const extra = mark ? logoW + 20 : 0;
  const brand = fit(g, copy.app, (s) => `bold ${s}px XmasSans`, 54, 24, 1020 - extra);
  g.font = brand.font;
  g.fillStyle = TEAL;
  if (mark) g.drawImage(mark, 600 - (extra + brand.w) / 2, 1259 - logoH / 2, logoW, logoH);
  centered(g, copy.app, 600 + extra / 2, 1259);
  return c.encode("jpeg", 88);
}
