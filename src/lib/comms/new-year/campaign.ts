// src/lib/comms/new-year/campaign.ts
//
// Happy New Year 2027: the greeting engine
// (../greetings/engine.ts) with the supplied artwork kit and the approved
// words. Its records live under neo:newyear:<env>:2027: and its pictures
// under new-year/2027/, apart from Christmas's. It stays a draft until the
// platform owner confirms it. See docs/new-year-2027.md.

import { join } from "node:path";
import { greetingEngine } from "@/lib/comms/greetings/engine";
import type { Design } from "@/lib/comms/greetings/season";
import { loadKit } from "@/lib/comms/new-year/kit";
import { NEW_YEAR, NEW_YEAR_LATEST_END, NEW_YEAR_WINDOW, NEW_YEAR_YEAR, newYearChat, newYearCopy, newYearEmail, shownName } from "@/lib/comms/new-year/words";

/** The name on the artwork, whatever the site is called. */
export const NEW_YEAR_APP = "NeoLinguaMeet";
/** Tests may point at a stand-in kit. Nothing else can. */
export const kitFolder = () => (process.env.NODE_ENV === "test" && process.env.NEW_YEAR_KIT_DIR) || join(process.cwd(), "assets", "new-year-2027");

async function design(): Promise<Design> {
  const kit = await loadKit(kitFolder(), NEW_YEAR_APP);
  return {
    revision: kit.revision,
    problem: kit.problem,
    resolveName(p) {
      const best = kit.resolveName(p);
      const shown = best.fallback ? shownName([p.preferredName, p.firstName, p.fullName, p.kcProfileName, p.username, p.kcUsername]) : null;
      return shown ? kit.resolveName({ preferredName: shown }) : best;
    },
    drawable: kit.drawable,
    alt: (name) => newYearCopy(name, NEW_YEAR_APP).alt,
    async greet(name, stored) {
      const copy = newYearCopy(name, NEW_YEAR_APP);
      const picture = stored ? { jpeg: stored, width: kit.width, height: kit.height } : await kit.draw(name);
      return { jpeg: picture.jpeg, alt: copy.alt, mail: (o) => newYearEmail(copy, picture, o), chat: (o) => newYearChat(copy, o) };
    },
  };
}

export const newYear = greetingEngine({
  id: NEW_YEAR,
  campaign: NEW_YEAR,
  product: "neolinguameet",
  year: NEW_YEAR_YEAR,
  prefix: (env) => `neo:newyear:${env}:${NEW_YEAR_YEAR}:`,
  objects: `new-year/${NEW_YEAR_YEAR}/`,
  dated: true,
  window: NEW_YEAR_WINDOW,
  latestEnd: NEW_YEAR_LATEST_END,
  words: (messages) => `SEND ${messages}`,
  // KingsChat accepted roughly this many an hour from one account at Christmas.
  perHour: { email: 1_500, kingschat: 90 },
  messageRef: (env, uid) => ({ newYear: env, userId: uid }),
  design,
});
