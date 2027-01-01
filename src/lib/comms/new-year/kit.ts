// Loads the supplied New Year artwork kit (render.mjs, compose.mjs, the
// artwork and fonts) from a folder shipped with the server. Server only.
// The same file is copied into each Neo app.
//
// The kit is replaced as a folder when the artwork changes. Nothing here
// knows its size or layout: both come from the kit, and only the approved
// edition (words.ts) may go to everyone.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isJpeg, type NameSource } from "../christmas/core";
import { APPROVED_REVISION, APPROVED_SIZE, NEW_YEAR } from "./words";

export interface Picture {
  jpeg: Buffer;
  width: number;
  height: number;
}
export interface Kit {
  revision: string;
  width: number;
  height: number;
  /** Why this edition may not go to everyone; null when it may. */
  problem: "artwork_not_approved" | null;
  resolveName(p: NameSource): { name: string; fallback: boolean };
  /** Do the shipped fonts have every character? */
  drawable(name: string): boolean;
  draw(name: string): Promise<Picture>;
}

/** The name cannot be printed: the person waits for review. Nothing was sent. */
export class KitNameError extends Error {
  constructor() {
    super("The card cannot print this name");
    this.name = "CardRenderError"; // what the sender recognises, as for Christmas
  }
}

interface Composed {
  name: string;
  salutation: string;
  width: number;
  height: number;
  file(): { content: Buffer };
}

const loaded = new Map<string, Promise<Kit>>();

export function loadKit(dir: string, app: string): Promise<Kit> {
  const key = `${dir}\n${app}`;
  let kit = loaded.get(key);
  if (!kit) {
    kit = load(dir, app);
    loaded.set(key, kit);
    kit.catch(() => loaded.delete(key));
  }
  return kit;
}

async function load(dir: string, app: string): Promise<Kit> {
  // The address is only known when running, so no bundler may follow it.
  const file = (name: string) => pathToFileURL(join(dir, name)).href;
  const render = (await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ file("render.mjs"))) as { WIDTH: number; HEIGHT: number; resolveName: Kit["resolveName"] };
  const { prepareGreeting } = (await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ file("compose.mjs"))) as { prepareGreeting(o: { app: string; profile: NameSource }): Promise<Composed> };
  const campaign = JSON.parse(readFileSync(join(dir, app, "Campaign.json"), "utf8")) as { campaign?: string; app?: string; templateRevision?: string };
  if (campaign.campaign !== NEW_YEAR || campaign.app !== app) throw new Error("These are not this app's New Year materials");
  const fonts = JSON.parse(readFileSync(join(dir, "fonts", "coverage.json"), "utf8")) as Array<{ ranges: Array<[number, number]> }>;
  const { WIDTH: width, HEIGHT: height } = render;
  const approved = campaign.templateRevision === APPROVED_REVISION && width === APPROVED_SIZE.width && height === APPROVED_SIZE.height;
  return {
    revision: String(campaign.templateRevision),
    width,
    height,
    problem: approved ? null : "artwork_not_approved",
    resolveName: (p) => render.resolveName(p),
    drawable: (name) =>
      Array.from(name, (c) => c.codePointAt(0)!).every((cp) => cp === 0x200c || cp === 0x200d || fonts.some((f) => f.ranges.some(([a, b]) => cp >= a && cp <= b))),
    async draw(name) {
      let g: Composed;
      try {
        g = await prepareGreeting({ app, profile: { preferredName: name } });
      } catch (e) {
        if (/^name_needs_review/.test((e as Error).message)) throw new KitNameError();
        throw e;
      }
      const jpeg = g.file().content;
      // Never the blank artwork, and never someone else's name.
      if (g.name !== name || g.salutation !== `Dear ${name},` || !isJpeg(jpeg)) throw new Error("The card did not render");
      return { jpeg, width: g.width, height: g.height };
    },
  };
}
