// In-memory Redis for apiAuth and ncService (which have no fallback of their own).
// A test that sets KV_REST_API_URL/TOKEN after installing the stubs sends
// every store through here instead of its in-memory fallback.
const store = (globalThis.__kvStore ??= new Map());
const sets = () => new Set();
// Which keys are hashes (a hash and a JSON value are both plain objects
// here) and when keys expire — for TYPE, PTTL and SET NX PX (the ops job
// lock and snapshots, src/lib/ops).
const hashes = (globalThis.__kvHashes ??= new Set());
const expires = (globalThis.__kvExpires ??= new Map());
// TTLs are kept only when a test asks (globalThis.__kvTtl = true); the older
// tests were written against a store where nothing expires.
const ttlOn = () => globalThis.__kvTtl === true;
// Upstash refuses a request or reply over 10 MB. A test sets a small limit
// (globalThis.__kvMaxBytes) to prove a caller reads and writes big lists in
// pieces (src/lib/kvList.ts); unset, nothing is refused.
function sizeLimit(v) {
  const max = globalThis.__kvMaxBytes;
  if (max) {
    const n = JSON.stringify(v).length;
    if (n > max) throw new Error(`ERR max request size exceeded. Limit: ${max} bytes, Actual: ${n} bytes.`);
  }
  return v;
}
function alive(k) {
  const at = expires.get(k);
  if (at != null && Date.now() >= at) {
    store.delete(k);
    expires.delete(k);
    hashes.delete(k);
  }
  return store.has(k);
}
// Upstash JSON-parses what it reads back (a string that is valid JSON comes
// back as the value), so a stored '"name"' reads as 'name' and '007' as 7.
const de = (v) => {
  if (typeof v !== "string") return structuredClone(v);
  try { return JSON.parse(v); } catch { return v; }
};
// Redis glob: * matches anything; a backslash escapes the next character.
const globRe = (pattern) => {
  let re = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "\\" && i + 1 < pattern.length) re += pattern[++i].replace(/[.+?^${}()|[\]\\*]/g, "\\$&");
    else if (c === "*") re += ".*";
    else re += c.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp("^" + re + "$");
};
const base = {
  async get(k) { return alive(k) ? de(store.get(k)) : null; },
  async set(k, v, opts) {
    if (opts?.nx && alive(k)) return null;
    store.set(k, structuredClone(v));
    hashes.delete(k);
    expires.delete(k);
    if (ttlOn() && opts?.px) expires.set(k, Date.now() + opts.px);
    else if (ttlOn() && opts?.ex) expires.set(k, Date.now() + opts.ex * 1000);
    return "OK";
  },
  async del(...ks) { let n = 0; for (const k of ks) { hashes.delete(k); expires.delete(k); if (store.delete(k)) n++; } return n; },
  // As Redis: how many members were new.
  async sadd(k, ...m) { const s = store.get(k) ?? sets(); const before = s.size; m.forEach((x) => s.add(x)); store.set(k, s); return s.size - before; },
  // As Redis: how many were actually there to remove.
  async srem(k, ...m) { const s = store.get(k) ?? sets(); let n = 0; m.forEach((x) => { if (s.delete(x)) n++; }); store.set(k, s); return n; },
  async smembers(k) { return [...(store.get(k) ?? [])].map(de); },
  // HyperLogLog, exactly: a set of what was added. As Redis: 1 when the
  // count changed; PFCOUNT over several keys counts their union.
  async pfadd(k, ...m) { alive(k); const s = store.get(k) ?? sets(); const before = s.size; m.forEach((x) => s.add(String(x))); store.set(k, s); return s.size !== before ? 1 : 0; },
  async pfcount(...ks) { const u = new Set(); for (const k of ks) if (alive(k)) for (const x of store.get(k)) u.add(x); return u.size; },
  async sismember(k, m) { return (store.get(k) ?? sets()).has(m) ? 1 : 0; },
  async incr(k) { const n = Number(store.get(k) ?? 0) + 1; store.set(k, n); return n; },
  async incrby(k, by) { const n = Number(store.get(k) ?? 0) + Number(by); store.set(k, n); return n; },
  async scard(k) { return (store.get(k) ?? sets()).size; },
  async expire(k, s) { if (ttlOn() && store.has(k)) expires.set(k, Date.now() + s * 1000); return 1; },
  async pexpire(k, ms) { if (ttlOn() && store.has(k)) expires.set(k, Date.now() + ms); return 1; },
  async pttl(k) { if (!alive(k)) return -2; const at = expires.get(k); return at == null ? -1 : at - Date.now(); },
  async hget(k, f) { const v = (store.get(k) ?? {})[f]; return v == null ? null : de(v); },
  async hset(k, o) { store.set(k, { ...(store.get(k) ?? {}), ...o }); hashes.add(k); return 1; },
  async hsetnx(k, f, v) { const o = store.get(k) ?? {}; if (f in o) return 0; store.set(k, { ...o, [f]: structuredClone(v) }); return 1; },
  async hgetall(k) { const o = store.get(k); return o && Object.keys(o).length ? sizeLimit(Object.fromEntries(Object.entries(o).map(([f, v]) => [f, de(v)]))) : null; },
  // As Upstash: [next cursor, [field, value, field, value, ...]], cursor "0"
  // when done. Pages of `count` fields, so a big hash is read in pieces.
  async hscan(k, cursor, opts = {}) {
    const entries = Object.entries(alive(k) ? store.get(k) ?? {} : {});
    const from = Number(cursor) || 0;
    const to = from + (opts.count ?? 10);
    const page = entries.slice(from, to).flatMap(([f, v]) => [f, de(v)]);
    globalThis.__kvHscanCalls = (globalThis.__kvHscanCalls ?? 0) + 1;
    return [to >= entries.length ? "0" : String(to), sizeLimit(page)];
  },
  async hlen(k) { return Object.keys(store.get(k) ?? {}).length; },
  async hincrby(k, f, by) { const o = { ...(store.get(k) ?? {}) }; o[f] = Number(o[f] ?? 0) + by; store.set(k, o); hashes.add(k); return o[f]; },
  async hdel(k, ...fields) {
    const o = { ...(store.get(k) ?? {}) };
    let n = 0;
    for (const f of fields) if (f in o) { delete o[f]; n++; }
    store.set(k, o);
    return n;
  },
  async rpush(k, ...vals) { sizeLimit(vals); const l = store.get(k) ?? []; for (const v of vals) l.push(structuredClone(v)); store.set(k, l); return l.length; },
  async lpush(k, ...vals) { const l = store.get(k) ?? []; for (const v of vals) l.unshift(structuredClone(v)); store.set(k, l); return l.length; },
  async lrange(k, start, end) { const l = store.get(k) ?? []; return sizeLimit(l.slice(start, end === -1 ? undefined : end + 1).map(de)); },
  // As Redis with count 0: remove every element equal to value.
  async lrem(k, _count, value) { const l = store.get(k) ?? []; const keep = l.filter((x) => JSON.stringify(x) !== JSON.stringify(value)); store.set(k, keep); return l.length - keep.length; },
  async ltrim(k, start, end) { const l = store.get(k) ?? []; store.set(k, l.slice(start, end === -1 ? undefined : end + 1)); return "OK"; },
  // Sorted sets: a Map member -> score. zrange follows Upstash's byScore
  // form: (min, max) ascending, or with rev (max, min) descending; bounds may
  // be "-inf", "+inf" or "(n" (exclusive). Used by userMeetings, scheduler and
  // the subscription indexes (src/lib/billing/subscriptions.ts).
  async zadd(k, ...entries) { const z = store.get(k) ?? new Map(); for (const e of entries) z.set(String(e.member), Number(e.score)); store.set(k, z); return entries.length; },
  async zrem(k, ...members) { const z = store.get(k) ?? new Map(); let n = 0; for (const m of members) if (z.delete(String(m))) n++; store.set(k, z); return n; },
  async zremrangebyscore(k, min, max) { const z = store.get(k); if (!(z instanceof Map)) return 0; let n = 0; for (const [m, s] of [...z]) if (s >= Number(min) && s <= Number(max)) { z.delete(m); n++; } return n; },
  async zscore(k, m) { const z = store.get(k); return z?.has(String(m)) ? z.get(String(m)) : null; },
  async zcard(k) { return (store.get(k) ?? new Map()).size; },
  async zrange(k, a, b, opts = {}) {
    const z = store.get(k) ?? new Map();
    const bound = (x) => (x === "-inf" ? -Infinity : x === "+inf" ? Infinity : String(x).startsWith("(") ? Number(String(x).slice(1)) : Number(x));
    const open = (x) => String(x).startsWith("(");
    let rows = [...z.entries()].sort((x, y) => x[1] - y[1]);
    if (opts.byScore) {
      const [lo, hi] = opts.rev ? [b, a] : [a, b];
      rows = rows.filter(([, s]) => (open(lo) ? s > bound(lo) : s >= bound(lo)) && (open(hi) ? s < bound(hi) : s <= bound(hi)));
      if (opts.rev) rows.reverse();
    } else {
      if (opts.rev) rows.reverse();
      rows = rows.slice(a, b === -1 ? undefined : b + 1);
    }
    rows = rows.slice(opts.offset ?? 0, (opts.offset ?? 0) + (opts.count ?? rows.length));
    return opts.withScores ? rows.flatMap(([m, s]) => [m, s]) : rows.map(([m]) => m);
  },
  async llen(k) { return alive(k) ? (store.get(k) ?? []).length : 0; },
  async lindex(k, i) { const l = store.get(k) ?? []; const v = l[i < 0 ? l.length + i : i]; return v === undefined ? null : de(v); },
  async lset(k, i, v) { const l = store.get(k) ?? []; l[i] = structuredClone(v); store.set(k, l); return "OK"; },
  async exists(...ks) { return ks.filter((k) => alive(k)).length; },
  async keys(pattern) {
    // The live database refuses KEYS once it holds many keys; a test sets
    // __kvKeysDisabled to hold its code to SCAN the same way.
    if (globalThis.__kvKeysDisabled) throw new Error(`ERR KEYS command is disabled because total number of keys is too large, please use SCAN, command was: ["keys","${pattern}"]`);
    const re = globRe(pattern);
    return [...store.keys()].filter((k) => alive(k) && re.test(k));
  },
  // One pass: every match and cursor "0" (done). With __kvScanPage set it
  // pages like the real thing: that many keys looked at per call (matches
  // or not), so a caller that stops after the first page misses keys.
  async scan(cursor, opts = {}) {
    const re = globRe(opts.match ?? "*");
    const page = globalThis.__kvScanPage;
    if (!page) return ["0", [...store.keys()].filter((k) => alive(k) && re.test(k))];
    // The cursor carries the last key looked at, so deleting between pages
    // skips nothing (as real SCAN guarantees for keys present throughout).
    const after = String(cursor) === "0" || !cursor ? "" : String(cursor).slice(2);
    const rest = [...store.keys()].sort().filter((k) => k > after);
    const seen = rest.slice(0, page);
    const next = rest.length > page ? `k:${seen[seen.length - 1]}` : "0";
    return [next, seen.filter((k) => alive(k) && re.test(k))];
  },
  async type(k) {
    if (!alive(k)) return "none";
    const v = store.get(k);
    if (v instanceof Map) return "zset";
    if (v instanceof Set) return "set";
    if (Array.isArray(v)) return "list";
    if (hashes.has(k)) return "hash";
    return "string";
  },
  async dbsize() { return [...store.keys()].filter((k) => alive(k)).length; },
  // EVAL for the scripts the app sends, known by their first line (a Lua
  // comment). Each runs with no await inside, so it is atomic as on Redis.
  async eval(script, keys, args) {
    const name = String(script).split("\n")[0];
    if (name.startsWith("-- compare-and-set:")) {
      // src/lib/admin/mfa.ts: SET KEYS[1] ARGV[2] only if GET KEYS[1] == ARGV[1].
      const [k] = keys;
      if (!alive(k) || store.get(k) !== args[0]) return 0;
      store.set(k, args[1]);
      hashes.delete(k);
      expires.delete(k);
      return 1;
    }
    if (name.startsWith("-- shorten-ttl:")) {
      // src/lib/ops/retentionSweep.ts: keys with more than ARGV[1] ms left lose ARGV[2] ms, or go.
      const to = Number(args[0]);
      const delta = Number(args[1]);
      let shortened = 0;
      let removed = 0;
      for (const k of keys) {
        if (!alive(k) || !expires.has(k)) continue;
        const left = expires.get(k) - Date.now();
        if (left <= to) continue;
        if (left - delta <= 0) {
          store.delete(k);
          expires.delete(k);
          hashes.delete(k);
          removed++;
        } else {
          expires.set(k, Date.now() + left - delta);
          shortened++;
        }
      }
      return [shortened, removed];
    }
    throw new Error(`kv stub: no EVAL for ${name}`);
  },
};

// MGET, as Upstash answers it: each key's value or null, in order.
base.mget = async (...ks) => Promise.all(ks.flat().map((k) => base.get(k)));

// globalThis.__kvRoundTrips counts what would be requests to Upstash: each
// command, and each pipeline's exec() once however many commands it holds.
const roundTrip = () => (globalThis.__kvRoundTrips = (globalThis.__kvRoundTrips ?? 0) + 1);

// kv.pipeline(): commands queued and sent together, as Upstash does; exec()
// answers with each command's result in order.
function pipeline() {
  const queued = [];
  const p = new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === "exec") {
          return async () => {
            roundTrip();
            const fault = globalThis.__kvFault?.("pipeline", queued);
            if (fault === "fail") throw new Error("kv: unavailable (test)");
            if (fault === "hang") return new Promise(() => {});
            const out = [];
            for (const [cmd, args] of queued) out.push(await base[cmd](...args));
            return out;
          };
        }
        if (typeof base[prop] !== "function") return undefined;
        return (...args) => {
          queued.push([prop, args]);
          return p;
        };
      },
    },
  );
  return p;
}

// globalThis.__kvFault = (method, args) => "fail" | "hang" | undefined lets a
// test make KV refuse or never answer, to prove a caller survives it.
export const kv = new Proxy(base, {
  get(target, prop) {
    if (prop === "pipeline") return pipeline;
    const fn = target[prop];
    if (typeof fn !== "function") return fn;
    return (...args) => {
      roundTrip();
      const fault = globalThis.__kvFault?.(prop, args);
      if (fault === "fail") return Promise.reject(new Error("kv: unavailable (test)"));
      if (fault === "hang") return new Promise(() => {});
      return fn.apply(target, args);
    };
  },
});

// src/lib/kv.ts kvRaw: the same store without JSON parsing on the way out.
const raw = (v) => structuredClone(v);
export const kvRaw = {
  ...base,
  async get(k) { return alive(k) ? raw(store.get(k)) : null; },
  async hget(k, f) { const v = (store.get(k) ?? {})[f]; return v == null ? null : raw(v); },
  async hgetall(k) { const o = store.get(k); return o && Object.keys(o).length ? raw(o) : null; },
  async lrange(k, start, end) { const l = store.get(k) ?? []; return sizeLimit(raw(l.slice(start, end === -1 ? undefined : end + 1))); },
  async smembers(k) { return raw([...(store.get(k) ?? [])]); },
};
