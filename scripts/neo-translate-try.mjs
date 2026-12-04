// scripts/neo-translate-try.mjs
//
// Try Neo Translate (developers.neotranslate.org) before NeoLinguaMeet uses
// it. Reads your key from NEO_TRANSLATE_KEY and never prints it.
//
//   node scripts/neo-translate-try.mjs                 the standard check
//   node scripts/neo-translate-try.mjs "Your text" fr,sw,yo   your own text
//   node scripts/neo-translate-try.mjs --burst         also: 6 at once (the limit is 4)
//
// It spends a few hundred characters of the 100,000 a month.

import { readFileSync } from "node:fs";

const BASE = "https://api.neotranslate.org/v1";
const KEY = (process.env.NEO_TRANSLATE_KEY || "").trim();
if (!KEY) {
  console.error("Set NEO_TRANSLATE_KEY first (your nt_live_ key from developers.neotranslate.org/keys).");
  process.exit(1);
}

const args = process.argv.slice(2);
const burst = args.includes("--burst");
const plain = args.filter((a) => a !== "--burst");
let spent = 0;

async function call(method, path, body) {
  const t0 = performance.now();
  const res = await fetch(BASE + path, {
    method,
    headers: { Authorization: `Bearer ${KEY}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const ms = Math.round(performance.now() - t0);
  let json = null;
  try { json = await res.json(); } catch {}
  return {
    status: res.status,
    ms,
    json,
    left: res.headers.get("neo-characters-remaining"),
    rate: res.headers.get("ratelimit-remaining"),
    retry: res.headers.get("retry-after"),
  };
}

function line(r) {
  return `${r.status} in ${r.ms} ms` +
    (r.left != null ? `, characters left ${r.left}` : "") +
    (r.rate != null ? `, requests left this minute ${r.rate}` : "") +
    (r.retry ? `, retry after ${r.retry}s` : "");
}

function fail(r) {
  return r.json?.error ? `${r.json.error.status ?? r.status}: ${r.json.error.message}` : `HTTP ${r.status}`;
}

// The languages NeoLinguaMeet offers today (DeepL's).
const ours = new Set(
  [...readFileSync(new URL("../src/lib/translationLanguages.ts", import.meta.url), "utf8")
    .matchAll(/code:\s*"([^"]+)"/g)].map((m) => m[1]),
);

console.log("\n1. Languages");
const langs = await call("GET", "/languages");
console.log("   " + line(langs));
if (langs.status !== 200) {
  console.log("   Failed: " + fail(langs));
  if (langs.status === 401) console.log("   The key is missing, wrong or turned off.");
  process.exit(1);
}
const list = langs.json?.languages ?? [];
const codes = new Set(list.map((l) => l.code));
const name = (c) => list.find((l) => l.code === c)?.name ?? c;
const extra = [...codes].filter((c) => !ours.has(c) && !ours.has(c.split("-")[0]));
const missing = [...ours].filter((c) => !codes.has(c) && !codes.has(c.split("-")[0]));
console.log(`   Neo Translate has ${list.length} languages (${list.filter((l) => l.early).length} early, ${list.filter((l) => l.rtl).length} right-to-left).`);
console.log(`   We offer ${ours.size} today (DeepL).`);
console.log(`   Neo has ${extra.length} we don't: ${extra.map((c) => `${name(c)} (${c})`).join(", ") || "none"}`);
console.log(`   We have ${missing.length} Neo doesn't: ${missing.join(", ") || "none"}`);

// What a meeting sends: short spoken sentences.
const sentences = plain[0]
  ? [plain[0]]
  : [
      "Good morning everyone, you are welcome to today's meeting.",
      "Please turn off your microphone if you are not speaking.",
      "Let us pray.",
    ];
const wanted = (plain[1] ? plain[1].split(",") : ["sw", "fr", "yo", "ha"]).map((s) => s.trim()).filter(Boolean);
const targets = wanted.filter((c) => codes.has(c));
const skipped = wanted.filter((c) => !codes.has(c));
if (skipped.length) console.log(`   Skipping, not offered: ${skipped.join(", ")}`);

console.log("\n2. One language at a time (how a listener's caption works today)");
for (const text of sentences) {
  const to = targets[0];
  if (!to) break;
  const r = await call("POST", "/translate", { text, from: "en", to });
  spent += text.length;
  console.log(`   en→${to}: ${r.status === 200 ? `"${r.json.translation}"${r.json.early ? " [early]" : ""}` : fail(r)}`);
  console.log("     " + line(r));
}

console.log("\n3. Every language in one call (how a shared caption would work)");
{
  const text = sentences[0];
  const r = await call("POST", "/translate", { text, from: "en", to: targets });
  spent += text.length * targets.length;
  console.log("   " + line(r));
  if (r.status === 200) {
    for (const t of r.json.translations ?? []) {
      console.log(`   ${t.to}: ${t.error ? `failed (${t.error.status}: ${t.error.message})` : `"${t.translation}"${t.early ? " [early]" : ""}`}`);
    }
  } else console.log("   Failed: " + fail(r));
}

console.log("\n4. Detect the speaker's language");
for (const text of ["Bonjour à tous, soyez les bienvenus.", "Amen."]) {
  const r = await call("POST", "/detect", { text });
  const d = r.json ?? {};
  console.log(`   "${text}" → ${r.status === 200 ? `${d.language} (${d.name}), confidence ${d.confidence}, reliable ${d.reliable}` : fail(r)}  [${r.ms} ms]`);
}

if (burst && targets[0]) {
  console.log("\n5. Six at once (the limit is 4 at a time per key)");
  const rs = await Promise.all(
    Array.from({ length: 6 }, (_, i) => call("POST", "/translate", { text: `Amen ${i + 1}.`, from: "en", to: targets[0] })),
  );
  spent += rs.reduce((n, _r, i) => n + `Amen ${i + 1}.`.length, 0);
  rs.forEach((r, i) => console.log(`   #${i + 1}: ${r.status === 200 ? "ok" : fail(r)} in ${r.ms} ms${r.retry ? `, retry after ${r.retry}s` : ""}`));
}

console.log(`\nAbout ${spent} characters used by this run.`);
