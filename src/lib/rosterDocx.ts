// src/lib/rosterDocx.ts
//
// A roster that arrives as a Word document: a table with a NAME column
// (S/N, PHOTO, NAME, AGE, COUNTRY, … as an awards list is laid out), one
// row per person, a picture in the PHOTO cell. Read into the same rows a
// spreadsheet gives (src/lib/roster.ts), each with its photo, plus an
// Excel copy of the table so the roster download still has a layout to
// overlay the codes on.

import JSZip from "jszip";
import * as XLSX from "xlsx";
import type { RosterRow } from "@/lib/roster";

export const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export interface RosterPhoto {
  bytes: Buffer;
  /** image/jpeg, image/png, image/gif or image/webp. */
  type: string;
  ext: string;
}

export type DocxRosterRow = RosterRow & { photo?: RosterPhoto };

const NAME_KEYS = ["full name", "fullname", "name", "participant", "child"];
const SN_KEYS = ["s/n", "sn", "s.n.", "s.n", "no", "no.", "num", "#", "id"];
const PHOTO_KEYS = ["photo", "picture", "pic", "image", "passport", "photograph"];

const IMAGE_TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
};

/** A .docx file, by its name, type or its bytes (a zip holding word/document.xml). */
export function looksLikeDocx(file: { name?: string; type?: string }, bytes: Buffer): boolean {
  if (file.type === DOCX_MIME || /\.docx$/i.test(file.name ?? "")) return true;
  // PK\3\4 and a Word part name early in the zip directory.
  return bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes.includes("word/document.xml");
}

function unescapeXml(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, "&");
}

/** The text of a piece of document XML: its runs, tabs and breaks. */
function textOf(xml: string): string {
  let out = "";
  for (const m of xml.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:br\/>/g)) {
    out += m[1] !== undefined ? unescapeXml(m[1]) : " ";
  }
  return out.replace(/\s+/g, " ").trim();
}

/**
 * A header as a word: "N A M E" → "name", "S / N" → "s/n",
 * "F U L L   N A M E" → "full name"; ordinary headers keep their spaces.
 */
export function headerWord(raw: string): string {
  const words = raw.trim().split(/\s{2,}/).map((w) => {
    const parts = w.split(/\s+/);
    return parts.length > 1 && parts.every((p) => p.length === 1) ? parts.join("") : parts.join(" ");
  });
  return words.join(" ").toLowerCase();
}

/** A table's rows, each a list of cells: their text and the picture ids in them. */
function tableRows(tableXml: string): { text: string; images: string[] }[][] {
  // Only this table's own rows: a table inside a cell would read as rows of its own.
  const rows: { text: string; images: string[] }[][] = [];
  for (const tr of tableXml.matchAll(/<w:tr[ >][\s\S]*?<\/w:tr>/g)) {
    const cells: { text: string; images: string[] }[] = [];
    for (const tc of tr[0].matchAll(/<w:tc>[\s\S]*?<\/w:tc>/g)) {
      // A picture: <a:blip r:embed="rId…"> (Word 2007+) or <v:imagedata r:id="rId…"> (older).
      const images = [...tc[0].matchAll(/<a:blip\b[^>]*\br:embed="([^"]+)"|<v:imagedata\b[^>]*\br:id="([^"]+)"/g)].map(
        (m) => m[1] ?? m[2],
      );
      cells.push({ text: textOf(tc[0]), images });
    }
    rows.push(cells);
  }
  return rows;
}

/**
 * Read a Word roster. Every table with a NAME header is read (a list that
 * runs over pages may be split into tables; one with no header of its own
 * that has as many columns carries on the one before). Throws with a
 * sentence the upload screen can show.
 */
export async function parseRosterDocx(buffer: Buffer): Promise<DocxRosterRow[]> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    throw new Error("The file could not be opened as a Word document.");
  }
  const docXml = await zip.file("word/document.xml")?.async("string");
  if (!docXml) throw new Error("The file could not be opened as a Word document.");
  const relsXml = (await zip.file("word/_rels/document.xml.rels")?.async("string")) ?? "";
  const targets = new Map<string, string>();
  for (const m of relsXml.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = /\bId="([^"]+)"/.exec(m[0])?.[1];
    const target = /\bTarget="([^"]+)"/.exec(m[0])?.[1];
    if (id && target) targets.set(id, target);
  }

  const photoFor = async (ids: string[]): Promise<RosterPhoto | undefined> => {
    for (const id of ids) {
      const target = targets.get(id);
      if (!target) continue;
      const path = target.startsWith("/") ? target.slice(1) : `word/${target}`.replace(/\/\.\//g, "/");
      const ext = (path.split(".").pop() ?? "").toLowerCase();
      const type = IMAGE_TYPES[ext];
      const file = zip.file(path);
      if (!type || !file) continue;
      return { bytes: Buffer.from(await file.async("uint8array")), type, ext: ext === "jpeg" ? "jpg" : ext };
    }
    return undefined;
  };

  const out: DocxRosterRow[] = [];
  let headers: string[] | null = null;
  for (const tbl of docXml.matchAll(/<w:tbl>[\s\S]*?<\/w:tbl>/g)) {
    const rows = tableRows(tbl[0]);
    let start = 0;
    const own = rows.findIndex((r) => r.some((c) => {
      const h = headerWord(c.text);
      return NAME_KEYS.includes(h) || h.includes("name");
    }));
    if (own >= 0 && own < 10) {
      headers = rows[own].map((c) => headerWord(c.text));
      start = own + 1;
    } else if (!headers || rows[0]?.length !== headers.length) {
      continue; // a table that is not part of the list (a letterhead, a signature block)
    }
    const h = headers;
    const nameIdx = h.findIndex((x) => NAME_KEYS.includes(x) || x.includes("name"));
    const snIdx = h.findIndex((x) => SN_KEYS.includes(x));
    const photoIdx = h.findIndex((x) => PHOTO_KEYS.includes(x));

    for (const row of rows.slice(start)) {
      const name = row[nameIdx]?.text.trim() ?? "";
      if (!name) continue;
      const rawSlot = snIdx >= 0 ? Number(row[snIdx]?.text) : NaN;
      const slot = Number.isFinite(rawSlot) && rawSlot > 0 ? Math.floor(rawSlot) : out.length + 1;
      const meta: Record<string, string> = {};
      h.forEach((key, i) => {
        if (!key || i === nameIdx || i === snIdx || i === photoIdx) return;
        if (key === "passcode" || key === "code") return;
        const val = row[i]?.text.trim();
        if (val) meta[key] = val;
      });
      // The PHOTO column's picture; without one, the first picture in the row.
      const inColumn = photoIdx >= 0 ? row[photoIdx]?.images ?? [] : [];
      const photo = await photoFor(inColumn.length ? inColumn : row.flatMap((c) => c.images));
      out.push({ slot, name, meta, ...(photo ? { photo } : {}) });
    }
  }
  if (!headers) throw new Error("Could not find a table with a NAME column in the document.");
  return out;
}

/**
 * The rows as an Excel sheet: S/N, NAME and the other columns in the
 * order the document has them. Kept as the upload's template, so the
 * roster download gives the same columns back with the codes beside them.
 */
export function rosterRowsToXlsx(rows: RosterRow[], title?: string): Buffer {
  const keys: string[] = [];
  for (const r of rows) for (const k of Object.keys(r.meta)) if (!keys.includes(k)) keys.push(k);
  const aoa: (string | number)[][] = [];
  if (title) aoa.push([title], []);
  aoa.push(["S/N", "NAME", ...keys.map((k) => k.toUpperCase())]);
  for (const r of rows) aoa.push([r.slot, r.name, ...keys.map((k) => r.meta[k] ?? "")]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), "Roster");
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}
