// src/lib/comms/christmas/campaign.ts
//
// The Christmas 2026 cards: the greeting engine (../greetings/engine.ts) with
// Christmas's own artwork, words, day and storage. The keys, links and
// records are the ones the campaign was sent with, so cards already out keep
// opening and nobody can be sent a second one.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BRAND } from "@/lib/brand";
import { greetingEngine } from "@/lib/comms/greetings/engine";
import type { Design } from "@/lib/comms/greetings/season";
import { CAMPAIGN, emailContent, isJpeg, kingsChatMessage, personalize, resolveName, sendWindow } from "@/lib/comms/christmas/core";

export { CARD_CHANNELS, PACE, isLiveEnvironment, namedAccounts, type CardChannel, type ConfirmError } from "@/lib/comms/greetings/engine";
export const YEAR = 2026;
export const CONFIRM_WORDS = "SEND CHRISTMAS CARDS";
const ASSETS = join(process.cwd(), "assets", "christmas");

let logo: Buffer | null = null;
async function design(): Promise<Design> {
  const { fontsFor, renderCard } = await import("@/lib/comms/christmas/render");
  return {
    revision: "christmas",
    problem: null,
    // Christmas went out without asking for the chosen meeting name; it stays so.
    resolveName: (p) => resolveName({ ...p, preferredName: null }),
    drawable: (name) => !("missing" in fontsFor(personalize(name, BRAND.name).salutation, ASSETS)),
    alt: (name) => personalize(name, BRAND.name).alt,
    async greet(name, stored) {
      const copy = personalize(name, BRAND.name);
      logo ??= readFileSync(join(ASSETS, "neolinguameet.svg"));
      const jpeg = stored ?? (await renderCard(copy, logo, ASSETS));
      if (!isJpeg(jpeg)) throw new Error("The card did not render");
      return { jpeg, alt: copy.alt, mail: (o) => emailContent(copy, jpeg, o), chat: (o) => kingsChatMessage(copy, o) };
    },
  };
}

export const christmas = greetingEngine({
  id: "christmas",
  campaign: CAMPAIGN,
  product: "neolinguameet",
  year: YEAR,
  prefix: (env) => `neo:xmas:${env}:${YEAR}:`,
  objects: `christmas/${YEAR}/`,
  dated: false,
  window: sendWindow(YEAR),
  latestEnd: sendWindow(YEAR).end,
  words: () => CONFIRM_WORDS,
  messageRef: (env, uid) => ({ christmas: env, userId: uid }),
  design,
});
