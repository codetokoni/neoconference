// Run: npx tsx src/lib/__tests__/falfTvLanguages.smoke.ts
//
// falf.tv's language menu (public/falf-tv/languages.js) and the player link
// it makes (/video/dashboard?room=…&lang=…). The script is loaded the way a
// page without a DOM would load it, for its data only; the page itself is
// checked in a browser. What this holds:
// - the eight languages (Africa's five most spoken, French, Portuguese and
//   Igbo), each phrase translated into all eight;
// - a phrase keeps the spaces around it, and unknown words stay as they are;
// - "Listen in …" is offered exactly for the languages the player can open
//   on (a booth or captions), so Amharic and Yorùbá, which DeepL does not
//   translate into, get no button that would open the player in English;
// - captions on falf.tv's own player exactly for the languages the player
//   captions (its "-t-" channels), the same feed, and a natural voice for
//   Igbo, the language /api/video/speak offers (src/lib/videoVoice.ts).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { channelIdForLang, channelsForRoom, machineChannelsForRoom } from "../simulcast";

type Menu = {
  languages: { code: string; name: string; listen: boolean; captions: boolean; natural: boolean }[];
  rows: string[][];
  lookup: (text: string, lang: string) => string | null;
};

const source = readFileSync(join(process.cwd(), "public", "falf-tv", "languages.js"), "utf8");
const sandbox: { window: { FalfTvLanguages?: Menu } } = { window: {} };
vm.runInNewContext(source, sandbox, { filename: "languages.js" });
const menu = sandbox.window.FalfTvLanguages;
assert.ok(menu, "the script sets window.FalfTvLanguages");

// The languages, in the menu's order.
// (Joined: arrays made in the sandbox are another realm's.)
assert.equal(menu.languages.map((l) => l.code).join(","), "en,sw,ar,ha,am,yo,ig,fr,pt");

// Every phrase in all eight, once.
const seen = new Set<string>();
for (const row of menu.rows) {
  assert.equal(row.length, 9, `nine columns: ${row[0]}`);
  for (const cell of row) assert.ok(cell && cell.trim() === cell, `a filled, trimmed cell in "${row[0]}"`);
  const key = row[0].replace(/\s+/g, " ");
  assert.ok(!seen.has(key), `"${row[0]}" appears once`);
  seen.add(key);
  // At least four of eight differ from the English ("Menu" is Hausa, French and Portuguese too).
  assert.ok(row.slice(1).filter((t) => t !== row[0]).length >= 4, `"${row[0]}" is translated`);
}
assert.ok(menu.rows.length >= 60, `the page's phrases are there (${menu.rows.length})`);

// Lookups.
assert.equal(menu.lookup("Sign in", "sw"), "Ingia");
assert.equal(menu.lookup("\n      Sign in   ", "ha"), "\n      Shiga   ", "keeps the spaces around it");
assert.equal(menu.lookup("Live   TV", "yo"), "Tẹlifíṣọ̀n Láàyè", "inner spaces are folded");
assert.equal(menu.lookup("Sign in", "en"), null, "English is the page itself");
assert.equal(menu.lookup("Sign in", "fr"), "Se connecter");
assert.equal(menu.lookup("Sign in", "pt"), "Entrar");
assert.equal(menu.lookup("Sign in", "ig"), "Banye");
assert.equal(menu.lookup("Live now", "ig"), "Ndụ ugbu a");
assert.equal(menu.lookup("Sign in", "es"), null, "not one of the eight");
assert.equal(menu.lookup("Grace Okafor: hello all", "sw"), null, "unknown words stay");
assert.equal(menu.lookup("   ", "sw"), null);
const year = menu.lookup("© 2027 Future Africa Leaders Foundation. FALF TV. All rights reserved.", "am");
assert.ok(year && year.startsWith("© 2027 ") && year.includes("የተጠበቀ"), `the year is kept: ${year}`);
assert.equal(
  menu.lookup("© 2026 Future Africa Leaders Foundation. FALF TV. All rights reserved.", "pt"),
  "© 2026 Future Africa Leaders Foundation. FALF TV. Todos os direitos reservados.",
);
assert.equal(
  menu.lookup("© 2026 Future Africa Leaders Foundation. FALF TV. All rights reserved.", "ig"),
  "© 2026 Future Africa Leaders Foundation. FALF TV. Ikike niile echekwara.",
);

// "Listen in …" only where the player opens on that language.
const room = "fala2026";
const booths = channelsForRoom(room);
const more = machineChannelsForRoom(room);
for (const l of menu.languages) {
  if (l.code === "en") continue;
  const id = channelIdForLang(l.code, booths, more);
  if (l.listen) assert.ok(id, `${l.code}: the player has it`);
  else assert.equal(id, null, `${l.code}: the player gained it; give it a Listen button in languages.js`);
  // Captions over falf.tv's player: where the player's channel is captions.
  assert.equal(l.captions, Boolean(id && id.includes("-t-")), `${l.code}: captions on falf.tv as on the player`);
}
assert.equal(menu.languages.filter((l) => l.captions).map((l) => l.code).join(","), "sw,ha,ig");
// A natural voice (Spitch, /api/video/speak) where the server offers one.
assert.equal(menu.languages.filter((l) => l.natural).map((l) => l.code).join(","), "ig");
assert.ok(source.includes('"/api/video/speak?lang="'), "the route the natural voice comes from");
assert.ok(source.includes('"https://translate.neoconference.app"'), "the captions feed the player reads");

// The player's side of the link.
assert.equal(channelIdForLang("ar", booths, more), "fala2026-a-ar", "Arabic: the interpreter booth");
assert.equal(channelIdForLang("fr", booths, more), "fala2026-a-fr", "French: the interpreter booth");
assert.equal(channelIdForLang("pt", booths, more), "fala2026-a-pt", "Portuguese: the interpreter booth");
assert.equal(channelIdForLang("sw", booths, more), "fala2026-t-sw", "Kiswahili: captions");
assert.equal(channelIdForLang("SW", booths, more), "fala2026-t-sw");
assert.equal(channelIdForLang("ha-NG", booths, more), "fala2026-t-ha", "a region falls back to the language");
assert.equal(channelIdForLang("ig", booths, more), "fala2026-t-ig", "Igbo: captions");
assert.equal(channelIdForLang("en", booths, more), null, "English is the floor");
assert.equal(channelIdForLang("", booths, more), null);
assert.equal(channelIdForLang(undefined, booths, more), null);
assert.equal(channelIdForLang("xx", booths, more), null);

console.log(`falfTvLanguages: ${menu.rows.length} phrases in 8 languages; Listen for ${menu.languages.filter((l) => l.listen).map((l) => l.code).join(", ")}; captions on falf.tv for ${menu.languages.filter((l) => l.captions).map((l) => l.code).join(", ")}`);
