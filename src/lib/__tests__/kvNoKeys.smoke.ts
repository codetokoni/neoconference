// src/lib/__tests__/kvNoKeys.smoke.ts
//
// No app code lists keys with KEYS. Upstash refuses it on a database with
// more than 100,000 keys, and the live one has far more, so code that uses it
// passes every small test and fails only in production. Until 2026-12-22 that
// stopped an account deletion half-way (src/lib/finance/governance.ts). Use
// scanKeys (src/lib/ops/util.ts).
//
// Run: node scripts/run-smoke.mjs kvNoKeys.smoke.ts

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const KEYS_CALL = /\bkv(Raw)?\s*\.\s*keys\s*\(/;

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === "__tests__" || e.name === "node_modules") return [];
    const p = join(dir, e.name);
    return e.isDirectory() ? files(p) : /\.(ts|tsx|mjs|js)$/.test(e.name) ? [p] : [];
  });
}

// The search itself: finds the call it is for, and not Object.keys or a Map's.
assert.ok(KEYS_CALL.test('await kv.keys("billing:*")') && KEYS_CALL.test("kvRaw.keys(p)"));
assert.ok(!KEYS_CALL.test("Object.keys(kv)") && !KEYS_CALL.test("store.keys()"));

const all = files(join(process.cwd(), "src"));
assert.ok(all.length > 300, `only ${all.length} files looked at`);
const users = all.filter((f) => KEYS_CALL.test(readFileSync(f, "utf8")));
assert.deepEqual(users, [], "these use KEYS, which the live database refuses; use scanKeys from @/lib/ops/util");
console.log(`  ok - none of ${all.length} source files uses KEYS`);
