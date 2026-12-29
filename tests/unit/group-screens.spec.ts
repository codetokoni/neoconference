import { test, expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import ts from "typescript";

/**
 * The Groups screens at phone, tablet and desktop widths.
 *
 * Renders the real components — the group page and its tabs, the schedule
 * dialog, the incoming-call overlay, the notification bell, a meeting
 * report and My meeting reports — with real React, the site's own compiled
 * Tailwind CSS and fixture data, then checks what a person would hit:
 *
 *   - no sideways scrolling of the page at 360, 768 or 1280 px;
 *   - every button says what it does (text or aria-label);
 *   - dialogs keep keyboard focus inside, close on Escape and hand focus
 *     back; the ring overlay is announced and Escape declines it.
 *
 * Next, Clerk and the icon set are stood in for by small stubs; everything
 * of ours is the real source, transpiled by TypeScript.
 */

const root = path.resolve(__dirname, "../..");

function umd(pkg: string, file: string): string {
  return path.join(path.dirname(require.resolve(pkg + "/package.json")), "umd", file);
}

/* -------------------------------------------------------------------------- */
/*  A tiny CommonJS loader for our own source                                  */
/* -------------------------------------------------------------------------- */

const STUBS: Record<string, string> = {
  react: "module.exports = window.React;",
  "react-dom": "module.exports = window.ReactDOM;",
  "next/link": `
    var R = window.React;
    module.exports = { __esModule: true, default: function Link(p) {
      var rest = Object.assign({}, p); delete rest.prefetch;
      return R.createElement("a", rest, p.children);
    } };`,
  "next/navigation": `
    module.exports = {
      useRouter: function () { return { push: function (u) { window.__nav.push(u); }, replace: function () {}, refresh: function () {} }; },
      usePathname: function () { return window.__pathname || "/dashboard"; },
      useParams: function () { return window.__params || {}; },
      useSearchParams: function () { return new URLSearchParams(); },
    };`,
  "@clerk/nextjs": `
    module.exports = {
      useAuth: function () { return { isLoaded: true, isSignedIn: true, userId: "user_me" }; },
      useUser: function () { return { isLoaded: true, isSignedIn: true, user: { id: "user_me" } }; },
      // The sign-in form's Clerk: window.__signIn is the resource, calls recorded in window.__clerkCalls.
      useSignIn: function () { return { isLoaded: true, signIn: window.__signIn, setActive: function (a) { window.__clerkCalls.push(["setActive", a]); return Promise.resolve(); } }; },
      useSignUp: function () { return { isLoaded: true, signUp: window.__signUp, setActive: function (a) { window.__clerkCalls.push(["setActive", a]); return Promise.resolve(); } }; },
    };`,
  // A LiveKit room for the meeting's People panel: who is in it
  // (window.__lkPeople), you (window.__lkMe), and the room's events.
  "@livekit/components-react": `
    module.exports = {
      useParticipants: function () { return window.__lkPeople || []; },
      useLocalParticipant: function () { return { localParticipant: window.__lkMe || { identity: "user_me#1" } }; },
      useRoomContext: function () {
        return window.__lkRoom || (window.__lkRoom = { name: "weekly-room", on: function () { return this; }, off: function () { return this; } });
      },
    };`,
  "livekit-client": `
    module.exports = {
      RoomEvent: { DataReceived: "dataReceived", Reconnected: "reconnected", Connected: "connected", ParticipantPermissionsChanged: "participantPermissionsChanged" },
      Track: { Source: { Camera: "camera", Microphone: "microphone", ScreenShare: "screen_share" } },
    };`,
  "lucide-react": `
    var R = window.React;
    module.exports = new Proxy({ __esModule: true }, { get: function (t, name) {
      if (name === "__esModule") return true;
      return function Icon(p) { return R.createElement("svg", { width: 16, height: 16, className: p.className, "aria-hidden": p["aria-hidden"] }); };
    } });`,
  // The camera's effects have a worker and models of their own; the real
  // button and panel are checked on the join screen in effects-panel.spec.ts.
  "@/components/effects/JoinEffects": `module.exports = { __esModule: true, default: function () { return null; } };`,
  // Animations: the plain element, without its motion props.
  "framer-motion": `
    var R = window.React;
    var MOTION = ["initial", "animate", "exit", "transition", "variants", "whileHover", "whileTap", "whileFocus", "whileInView", "layout", "layoutId", "drag"];
    var cache = {};
    function el(tag) {
      if (!cache[tag]) cache[tag] = R.forwardRef(function (p, ref) {
        var q = {};
        for (var k in p) if (MOTION.indexOf(k) < 0) q[k] = p[k];
        q.ref = ref;
        return R.createElement(tag, q);
      });
      return cache[tag];
    }
    module.exports = {
      __esModule: true,
      AnimatePresence: function (p) { return R.createElement(R.Fragment, null, p.children); },
      motion: new Proxy({}, { get: function (t, tag) { return el(String(tag)); } }),
      useReducedMotion: function () { return true; },
    };`,
};

function resolveLocal(from: string, spec: string): string {
  const base = spec.startsWith("@/") ? path.join(root, "src", spec.slice(2)) : path.resolve(path.dirname(from), spec);
  for (const ext of ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]) {
    if (existsSync(base + ext) && !base.endsWith(path.sep)) {
      try {
        readFileSync(base + ext);
        return base + ext;
      } catch {
        /* a directory */
      }
    }
  }
  throw new Error(`cannot resolve ${spec} from ${from}`);
}

/** Every module an entry needs, as browser scripts that register themselves. */
function bundle(entries: string[]): string {
  const out: string[] = [];
  const seen = new Set<string>();
  const ids = new Map<string, string>();
  const visit = (file: string): string => {
    const id = path.relative(root, file).replace(/\\/g, "/");
    if (seen.has(id)) return id;
    seen.add(id);
    const source = readFileSync(file, "utf8");
    const code = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019, jsx: ts.JsxEmit.React, esModuleInterop: true },
    }).outputText;
    const map: Record<string, string> = {};
    for (const m of code.matchAll(/require\("([^"]+)"\)/g)) {
      const spec = m[1];
      if (STUBS[spec]) map[spec] = "stub:" + spec;
      else if (spec.startsWith(".") || spec.startsWith("@/")) map[spec] = visit(resolveLocal(file, spec));
      else throw new Error(`no stub for ${spec} (needed by ${id})`);
    }
    ids.set(id, id);
    out.push(`window.__define(${JSON.stringify(id)}, ${JSON.stringify(map)}, function (module, exports, require) {\n${code}\n});`);
    return id;
  };
  for (const e of entries) visit(path.join(root, e));
  return out.join("\n");
}

const LOADER = `
  window.process = { env: { NEXT_PUBLIC_VAPID_PUBLIC_KEY: "" } };
  window.__nav = [];
  var defs = {}, cache = {};
  var stubs = ${JSON.stringify(STUBS)};
  window.__define = function (id, map, factory) { defs[id] = { map: map, factory: factory }; };
  function load(id) {
    if (cache[id]) return cache[id].exports;
    var module = { exports: {} };
    cache[id] = module;
    if (id.indexOf("stub:") === 0) { new Function("module", "exports", stubs[id.slice(5)])(module, module.exports); return module.exports; }
    var d = defs[id];
    d.factory(module, module.exports, function (spec) { return load(d.map[spec]); });
    return module.exports;
  }
  window.__require = load;
`;

/* -------------------------------------------------------------------------- */
/*  Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

const NOW = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
const longName = "Oluwaseun Adebayo-Williamson the Third";

const members = [
  { userId: "user_me", role: "owner", name: "Ada Okafor", email: "ada@example.com", joinedAt: 1, addedBy: "user_me" },
  { userId: "user_h", role: "host", name: longName, email: "oluwaseun.adebayo-williamson.the.third@averyveryverylongdomainname.example.com", joinedAt: 2, addedBy: "user_me" },
  { userId: "user_m", role: "moderator", name: "Musa", email: "musa@example.com", joinedAt: 3, addedBy: "user_me" },
  ...Array.from({ length: 12 }, (_, i) => ({ userId: `user_p${i}`, role: "participant", name: `Member number ${i + 1}`, email: `member${i + 1}@example.com`, joinedAt: 10 + i, addedBy: "user_me" })),
];

const group = {
  id: "g1",
  name: "The Lagos Central Choir and Ushering Department",
  description: "Rehearsals every Tuesday. Bring your folders.",
  iconUrl: "",
  creatorId: "user_me",
  createdAt: iso(NOW),
  updatedAt: iso(NOW),
  settings: { retryIntervalMin: 3, maxAttempts: 5 },
};

const capabilities = {
  role: "owner",
  manageMembers: true,
  assignableRoles: ["host", "moderator", "participant"],
  removableRoles: ["host", "moderator", "participant"],
  editSettings: true,
  deleteGroup: true,
  transferOwnership: true,
  leave: false,
  schedule: true,
  start: true,
  call: true,
  addParticipants: true,
  viewReports: true,
  exportReports: true,
};

const meetingItem = (i: number, state: string, startMs: number) => ({
  id: `e${i}`,
  slug: `meeting-${i}`,
  title: i === 0 ? "A very long meeting title that keeps going for a while to test wrapping" : `Rehearsal ${i}`,
  description: "",
  state,
  kind: "scheduled",
  start: iso(startMs),
  durationMin: 90,
  timezone: "Africa/Lagos",
  invitedCount: 15,
  attendedCount: 11,
  hasPassword: false,
  waitingRoom: true,
  createdBy: "user_me",
});

const participants = members.map((m, i) => ({
  key: m.userId,
  userId: m.userId,
  name: m.name,
  email: m.email,
  invited: true,
  status: i % 4 === 3 ? "absent" : "present",
  declined: i === 7,
  joinedAt: i % 4 === 3 ? null : NOW - 3_600_000 + i * 60_000,
  leftAt: i % 4 === 3 ? null : NOW - 600_000,
  attendedMs: i % 4 === 3 ? 0 : 2_500_000,
  entries: i === 2 ? 3 : 1,
  callAttempts: i % 3,
  missedCalls: i % 2,
}));

const report = {
  eventId: "e9",
  slug: "meeting-9",
  title: "Sunday service planning",
  group: { id: "g1", name: group.name },
  kind: "scheduled",
  state: "ended",
  hosts: ["Ada Okafor", longName],
  scheduledStart: iso(NOW - 3_700_000),
  actualStart: iso(NOW - 3_600_000),
  actualEnd: iso(NOW - 600_000),
  durationMin: 50,
  participants,
  summary: {
    invited: 15, attended: 11, absent: 4, firstToJoin: "Ada Okafor", lastToLeave: longName,
    totalCallAttempts: 15, totalMissedCalls: 7, chatMessages: 42, recordingUrl: "/replay/meeting-9", recorded: true,
    aiSummary: "We agreed the order of service and who reads.",
  },
  builtAt: NOW,
};

const chat = {
  ver: 7,
  hasOlder: true,
  live: [{ slug: "meeting-live", title: "Rehearsal happening right now" }],
  messages: [
    { id: "m1", userId: null, name: "NeoConference", text: "Ada Okafor scheduled “Rehearsal” · Tue 14 Oct 2026, 10:00 (Africa/Lagos)", ts: iso(NOW - 86_400_000), system: true, link: { href: "/meeting-1", label: "Open meeting" } },
    { id: "m2", userId: "user_h", name: longName, text: "A".repeat(120), ts: iso(NOW - 3_000_000) },
    { id: "m3", userId: "user_me", name: "Ada Okafor", text: "Thanks @Musa — see https://example.com/a/very/long/link/that/should/wrap/somewhere/in/the/bubble", ts: iso(NOW - 2_000_000), mentions: ["user_m"], replyToId: "m2", replyTo: { id: "m2", name: longName, snippet: "A".repeat(140) } },
    { id: "m4", userId: "user_m", name: "Musa", text: "", ts: iso(NOW - 1_000_000), attachments: [{ url: null, name: "programme-sheet-for-sunday-final-final-v3.pdf", size: 240_000, mime: "application/pdf", kind: "file" }] },
    { id: "m5", userId: "user_p1", name: "Member number 2", text: "Message removed", ts: iso(NOW - 500_000), deleted: true },
  ],
};

const notifications = {
  unread: 3,
  nextCursor: null,
  items: [
    { id: "n1", ts: NOW - 30_000, type: "ring", title: `${group.name}: Rehearsal`, body: "Ada Okafor is calling", url: "/room/meeting-1?event=meeting-1&join=1", read: false, eventSlug: "meeting-1", ringId: "r1", expiresAt: "__SOON__", caller: "Ada Okafor", groupName: group.name, meetingTitle: "Rehearsal with a long name for the overlay" },
    { id: "n2", ts: NOW - 60_000, type: "invite", title: "Rehearsal", body: `Ada Okafor invited you · Tue 14 Oct 2026, 10:00 (Africa/Lagos)`, url: "/meeting-1", read: false },
    { id: "n3", ts: NOW - 120_000, type: "mention", title: `Musa mentioned you in ${group.name}`, body: "A".repeat(140), url: "/dashboard/groups/g1?tab=chat", read: true },
  ],
};

const myReports = {
  nextCursor: null,
  items: [
    { eventId: "e9", title: "Sunday service planning", groupName: group.name, date: iso(NOW - 86_400_000), durationMin: 50, attendedMs: 2_500_000, status: "present", declined: false },
    { eventId: "e8", title: "Missed one", groupName: "Ushers", date: iso(NOW - 2 * 86_400_000), durationMin: 30, attendedMs: 0, status: "absent", declined: true },
  ],
};

const feedbackKinds = [
  { key: "sound", label: "Sound" },
  { key: "video", label: "Video" },
  { key: "joining", label: "Getting in" },
  { key: "dropping", label: "Keeps dropping out" },
  { key: "other", label: "Something else" },
];

const API = {
  "/api/groups/g1/meetings?scope=upcoming": { items: [meetingItem(1, "live", NOW - 600_000), meetingItem(0, "scheduled", NOW + 600_000), meetingItem(2, "scheduled", NOW + 86_400_000)], nextCursor: null },
  "/api/groups/g1/meetings?scope=past": { items: [meetingItem(3, "ended", NOW - 86_400_000), meetingItem(4, "ended", NOW - 2 * 86_400_000)], nextCursor: 5 },
  "/api/groups/g1/reports?": { items: Array.from({ length: 6 }, (_, i) => ({ eventId: `e${i}`, title: i === 0 ? "A very long meeting title that keeps going for a while" : `Rehearsal ${i}`, kind: "scheduled", date: iso(NOW - i * 86_400_000), durationMin: 75, invited: 15, attended: 12, absent: 3 })), nextCursor: null },
  "/api/groups/g1/messages": chat,
  "/api/me/notifications": notifications,
  "/api/me/meetings": myReports,
  "/api/groups/g1/meetings": { slug: "neo-group-meeting" },
  // GET and POST share the stub: the room asks what it may do, then rings.
  "/api/events/neomeeting/ring-in": {
    open: true,
    groups: [
      { id: "g1", name: "neomeeting", members: [{ userId: "user_a", name: "Ada" }, { userId: "user_b", name: longName }] },
      { id: "g2", name: "hsmanagers", members: Array.from({ length: 30 }, (_, i) => ({ userId: `user_h${i}`, name: `Manager ${i + 1}` })) },
    ],
    rung: ["user_h0", "user_h1"],
    busy: ["user_h2"],
  },
  "/api/events/ended-room/ring-in": { open: false, groups: [] },
  // Meeting feedback (src/lib/meetingFeedback.ts). The panel's GET first:
  // "/api/events/ev_fb" would also match it by prefix.
  "/api/events/sa/feedback": { meeting: { name: "SA Regional Meeting", slug: "sa" }, kinds: feedbackKinds, token: "1700000000000.sig", signedIn: false, ok: true, ticket: 1042 },
  "/api/events/ev_fb/feedback": {
    meeting: { name: "SA Regional Meeting", slug: "sa" },
    kinds: feedbackKinds,
    token: null,
    signedIn: true,
    manage: {
      feedback: [
        { id: "f1", ts: NOW - 60_000, where: "room", kind: "sound", message: "The sound keeps cutting out " + "and coming back ".repeat(12), name: longName, email: "oluwaseun.adebayo-williamson.the.third@averyveryverylongdomainname.example.com", device: "Chrome on Android" },
        { id: "f2", ts: NOW - 120_000, where: "after", rating: 2, message: "", name: "Ada", device: "Safari on iPhone" },
        { id: "f3", ts: NOW - 180_000, where: "link", kind: "joining", message: "The link would not open", name: "", device: "unknown device" },
      ],
      tally: { stars: [0, 1, 0, 0, 0], rated: 1, average: 2, kinds: { sound: 1, joining: 1 }, written: 2 },
      contact: null,
      contactAllowed: true,
      reach: { kcHandleKnown: null, ownerKcLinked: null },
    },
  },
  "/api/events/ev_free/feedback": {
    meeting: { name: "Free meeting", slug: "free" },
    kinds: feedbackKinds,
    token: null,
    signedIn: true,
    manage: { feedback: [], tally: { stars: [0, 0, 0, 0, 0], rated: 0, average: null, kinds: {}, written: 0 }, contact: null, contactAllowed: false, reach: { kcHandleKnown: null, ownerKcLinked: null } },
  },
  // A meeting's report with full names (src/lib/attendeeName.ts): a
  // KingsChat attendee with a name, one with none, and an email account.
  "/api/events/ev_names/report": {
    report: {
      eventId: "ev_names", title: "Names meeting", slug: "names", hosts: ["Olu Owner"],
      actualStart: iso(NOW - 3_600_000), actualEnd: iso(NOW - 600_000), durationMin: 50,
      participants: [
        { key: "user_g", userId: "user_g", name: "gracey", fullName: "Grace Adebayo Okon", username: "gracey", email: "kc-501@kc.neoconference.app", invited: false, status: "present", declined: false, joinedAt: NOW - 3_600_000, leftAt: NOW - 700_000, attendedMs: 2_900_000, entries: 2 },
        { key: "user_q", userId: "user_q", name: "quiet_kc", fullName: "", username: "quiet_kc", email: "kc-505@kc.neoconference.app", invited: false, status: "present", declined: false, joinedAt: NOW - 3_500_000, leftAt: NOW - 1_900_000, attendedMs: 1_600_000, entries: 1 },
        { key: "user_a", userId: "user_a", name: "Ada Lovelace", fullName: "Ada Lovelace", username: "adal", email: "ada@example.com", invited: false, status: "present", declined: false, joinedAt: NOW - 3_400_000, leftAt: NOW - 800_000, attendedMs: 2_600_000, entries: 1 },
        { key: "kc:pastorma", name: "@pastorma", fullName: "", email: "", invited: true, status: "absent", declined: false, joinedAt: null, leftAt: null, attendedMs: 0, entries: 0 },
      ],
      summary: { invited: 1, attended: 3, absent: 1, chatMessages: 0, recordingUrl: null, recorded: false },
    },
  },
  "/api/me/full-name": { ok: true, fullName: "Samuel Eto", saved: true },
  "/api/events/ev_fb": {
    ok: true,
    event: { id: "ev_fb", feedbackContact: { kcHandle: "pastormatt", email: "help@church.org" } },
    feedbackReach: { kcHandleKnown: false, ownerKcLinked: true },
  },
};

/* -------------------------------------------------------------------------- */
/*  Page setup                                                                 */
/* -------------------------------------------------------------------------- */

let css = "";
test.beforeAll(() => {
  const out = path.join(mkdtempSync(path.join(tmpdir(), "neo-css-")), "site.css");
  const cli = require.resolve("tailwindcss/lib/cli.js");
  execFileSync(process.execPath, [cli, "-c", path.join(root, "tailwind.config.ts"), "-i", path.join(root, "src/app/globals.css"), "-o", out], { cwd: root, stdio: "pipe" });
  css = readFileSync(out, "utf8");
});

const ENTRIES = [
  "src/app/dashboard/groups/[id]/GroupView.tsx",
  "src/components/notifications/IncomingCall.tsx",
  "src/components/notifications/NotificationBell.tsx",
  "src/components/HeaderNav.tsx",
  "src/app/dashboard/groups/[id]/reports/[eid]/MeetingReportView.tsx",
  "src/app/dashboard/reports/page.tsx",
  "src/app/dashboard/DashboardGroups.tsx",
  "src/components/EnterMeetingButton.tsx",
  "src/components/groups/RingIntoMeeting.tsx",
  "src/app/sign-in/[[...sign-in]]/EmailPasswordSignIn.tsx",
  "src/app/sign-up/[[...sign-up]]/EmailPasswordSignUp.tsx",
  "src/components/feedback/FeedbackForm.tsx",
  "src/components/feedback/FeedbackButton.tsx",
  "src/app/dashboard/e/[slug]/FeedbackPanel.tsx",
  "src/components/ParticipantsPanel.tsx",
  "src/app/dashboard/e/[slug]/MeetingReportPanel.tsx",
  "src/components/FullNamePrompt.tsx",
  "src/components/RoomNameEntry.tsx",
  "src/components/conference/ChangeNameButton.tsx",
  "src/app/dashboard/e/[slug]/AttendanceGroupsPanel.tsx",
];
let modules = "";

async function setup(page: Page, width: number): Promise<{ errors: string[]; calls: Array<{ url: string; method: string; body: string }> }> {
  if (!modules) modules = bundle(ENTRIES);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.setViewportSize({ width, height: 800 });
  await page.setContent(`<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body style="margin:0;background:#05070d"><div id="app"></div></body></html>`);
  await page.addScriptTag({ path: umd("react", "react.production.min.js") });
  await page.addScriptTag({ path: umd("react-dom", "react-dom.production.min.js") });
  await page.addScriptTag({ content: LOADER });
  await page.addScriptTag({ content: modules });
  await page.evaluate((api) => {
    const w = window as unknown as { __calls: Array<{ url: string; method: string; body: string }> };
    w.__calls = [];
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      w.__calls.push({ url, method: init?.method || "GET", body: typeof init?.body === "string" ? init.body : "" });
      const key = Object.keys(api).find((k) => url === k || url.startsWith(k));
      const body = key ? (api as Record<string, unknown>)[key] : { ok: true };
      // A ring lasts 45 s from when it is read, however long the run takes.
      const text = JSON.stringify(body).replace(/"__SOON__"/g, String(Date.now() + 40_000));
      return new Response(text, { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
  }, API);
  return {
    errors,
    get calls() {
      return [];
    },
  } as never;
}

async function render(page: Page, entry: string, props: Record<string, unknown>) {
  await page.evaluate(
    ({ entry, props }) => {
      const w = window as unknown as { __require: (id: string) => { default: unknown }; React: typeof import("react"); ReactDOM: { createRoot: (el: Element) => { render: (n: unknown) => void } } };
      const C = w.__require(entry).default as Parameters<typeof w.React.createElement>[0];
      w.ReactDOM.createRoot(document.getElementById("app")!).render(w.React.createElement(C, props));
    },
    { entry, props }
  );
  await page.evaluate(() => new Promise((r) => setTimeout(r, 120)));
}

/** Nothing on the page makes it scroll sideways. */
async function expectNoSideScroll(page: Page, where: string) {
  const { scroll, inner, culprit } = await page.evaluate(() => {
    const inner = window.innerWidth;
    let culprit = "";
    for (const el of Array.from(document.querySelectorAll<HTMLElement>("#app *"))) {
      const r = el.getBoundingClientRect();
      if (r.right > inner + 1 && getComputedStyle(el).position !== "fixed") {
        // Inside something that scrolls on its own is fine (wide tables).
        let p = el.parentElement;
        let contained = false;
        while (p) {
          const o = getComputedStyle(p).overflowX;
          if (o === "auto" || o === "scroll" || o === "hidden") { contained = true; break; }
          p = p.parentElement;
        }
        if (!contained) { culprit = `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 80)} → ${Math.round(r.right)}px`; break; }
      }
    }
    return { scroll: document.documentElement.scrollWidth, inner, culprit };
  });
  expect(culprit, `${where}: element sticking out`).toBe("");
  expect(scroll, `${where}: page scrolls sideways`).toBeLessThanOrEqual(inner);
}

/** Every button names what it does. */
async function expectLabelledButtons(page: Page, where: string) {
  const bare = await page.evaluate(() =>
    Array.from(document.querySelectorAll("button"))
      .filter((b) => !(b.textContent || "").trim() && !b.getAttribute("aria-label") && !b.getAttribute("aria-labelledby"))
      .map((b) => b.outerHTML.slice(0, 120))
  );
  expect(bare, `${where}: buttons with no name`).toEqual([]);
}

const WIDTHS = [360, 768, 1280];
const groupProps = {
  group,
  members,
  activity: Array.from({ length: 8 }, (_, i) => ({ ts: NOW - i * 3_600_000, actorId: "user_me", type: "meeting_scheduled", detail: i === 0 ? `Ada Okafor scheduled “${"A very long meeting name ".repeat(4)}” (12 meetings)` : `Something happened ${i}` })),
  me: { userId: "user_me", role: "owner" },
  capabilities,
  chatUnread: 4,
  nextMeeting: { slug: "meeting-0", title: "A very long meeting title that keeps going for a while", start: iso(NOW + 600_000), state: "scheduled" },
};

/* -------------------------------------------------------------------------- */
/*  Tests                                                                      */
/* -------------------------------------------------------------------------- */

for (const width of WIDTHS) {
  test(`group page, every tab, at ${width}px`, async ({ page }) => {
    const { errors } = await setup(page, width);
    await render(page, "src/app/dashboard/groups/[id]/GroupView.tsx", groupProps);
    for (const tab of ["Members", "Chat", "Meetings", "Reports", "Settings"]) {
      await page.getByRole("tab", { name: new RegExp(`^${tab}`) }).click();
      await page.evaluate(() => new Promise((r) => setTimeout(r, 150)));
      await expectNoSideScroll(page, `${tab} @${width}`);
      await expectLabelledButtons(page, `${tab} @${width}`);
      await page.screenshot({ path: `test-results/group-screens/group-${tab.toLowerCase()}-${width}.png`, fullPage: true });
    }
    expect(errors).toEqual([]);
  });

  test(`schedule dialog and call picker at ${width}px`, async ({ page }) => {
    const { errors } = await setup(page, width);
    await render(page, "src/app/dashboard/groups/[id]/GroupView.tsx", groupProps);
    await page.getByRole("button", { name: "Schedule" }).click();
    await page.getByRole("button", { name: "Weekly" }).click();
    await expectNoSideScroll(page, `schedule @${width}`);
    await expectLabelledButtons(page, `schedule @${width}`);
    await page.screenshot({ path: `test-results/group-screens/schedule-${width}.png` });
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Call", exact: true }).click();
    await expectNoSideScroll(page, `call picker @${width}`);
    await page.screenshot({ path: `test-results/group-screens/call-${width}.png` });
    expect(errors).toEqual([]);
  });

  test(`ring overlay and notification bell at ${width}px`, async ({ page }) => {
    const { errors } = await setup(page, width);
    await page.evaluate(() => {
      const w = window as unknown as { __require: (id: string) => { default: unknown }; React: typeof import("react"); ReactDOM: { createRoot: (el: Element) => { render: (n: unknown) => void } } };
      const h = w.React.createElement;
      const Bell = w.__require("src/components/notifications/NotificationBell.tsx").default as Parameters<typeof h>[0];
      const Ring = w.__require("src/components/notifications/IncomingCall.tsx").default as Parameters<typeof h>[0];
      w.ReactDOM.createRoot(document.getElementById("app")!).render(
        h("div", null, h("header", { style: { display: "flex", justifyContent: "flex-end", padding: "12px 16px" } }, h(Bell)), h(Ring))
      );
    });
    await expect(page.getByRole("alertdialog")).toBeVisible();
    await expectNoSideScroll(page, `ring @${width}`);
    await page.screenshot({ path: `test-results/group-screens/ring-${width}.png` });
    await page.getByRole("button", { name: /Notifications/ }).click();
    await expectNoSideScroll(page, `bell @${width}`);
    await expectLabelledButtons(page, `bell @${width}`);
    await page.screenshot({ path: `test-results/group-screens/bell-${width}.png` });
    expect(errors).toEqual([]);
  });

  // Seen on a phone (2026-10-26): in the site's header the avatar menu sits
  // right of the bell, so a panel lined up with the bell's right edge started
  // off the left of the screen ("otifications"). The page did not scroll
  // sideways, so expectNoSideScroll never saw it. Rendered here in the
  // layout's own header, with the real HeaderNav.
  test(`the notification panel stays on screen in the site header at ${width}px`, async ({ page }) => {
    const { errors } = await setup(page, width);
    await page.evaluate(() => {
      const w = window as unknown as { __require: (id: string) => { default: unknown }; React: typeof import("react"); ReactDOM: { createRoot: (el: Element) => { render: (n: unknown) => void } } };
      const h = w.React.createElement;
      const Nav = w.__require("src/components/HeaderNav.tsx").default as import("react").FC<{ role?: string | null }>;
      // src/app/layout.tsx's header, with the logo and name.
      w.ReactDOM.createRoot(document.getElementById("app")!).render(
        h("header", { className: "sticky top-0 z-40 backdrop-blur-xl bg-[rgba(4,8,16,0.55)] border-b border-white/5" },
          h("div", { className: "mx-auto max-w-7xl px-4 sm:px-6 py-3 flex items-center justify-between" },
            h("a", { href: "/", className: "group inline-flex items-center gap-2.5" },
              h("span", { className: "h-8 w-8 rounded-xl" }),
              h("span", { className: "font-semibold tracking-tight text-cyan-100 text-[17px]" }, "NeoLinguaMeet")),
            h(Nav, { role: null })))
      );
    });
    await page.getByRole("button", { name: /Notifications/ }).click();
    const panel = page.getByRole("menu");
    await expect(panel).toBeVisible();
    const box = (await panel.boundingBox())!;
    expect(box.x, `panel's left edge @${width}`).toBeGreaterThanOrEqual(8);
    expect(box.x + box.width, `panel's right edge @${width}`).toBeLessThanOrEqual(width - 8);
    const heading = (await panel.getByText("Notifications", { exact: true }).boundingBox())!;
    expect(heading.x, `heading @${width}`).toBeGreaterThanOrEqual(box.x);
    await page.screenshot({ path: `test-results/group-screens/header-bell-${width}.png` });

    // Each one can be cleared, by a button inside the panel that does not
    // sit over its text; then all of them at once.
    const sent = () =>
      page.evaluate(() =>
        (window as unknown as { __calls: Array<{ url: string; method: string; body: string }> }).__calls
          .filter((c) => c.method === "DELETE")
          .map((c) => c.body)
      );
    const clearOne = panel.getByRole("menuitem", { name: "Clear “Rehearsal”" });
    const x = (await clearOne.boundingBox())!;
    expect(x.x + x.width, `× inside the panel @${width}`).toBeLessThanOrEqual(box.x + box.width);
    const title = (await panel.getByText("Rehearsal", { exact: true }).boundingBox())!;
    expect(title.x + title.width, `× clear of the title @${width}`).toBeLessThanOrEqual(x.x);
    await clearOne.click();
    await expect.poll(sent).toEqual([JSON.stringify({ ids: ["n2"] })]);
    await panel.getByRole("button", { name: "Clear all" }).click();
    await expect.poll(sent).toEqual([JSON.stringify({ ids: ["n2"] }), JSON.stringify({ all: true })]);
    await expect(panel.getByText("Nothing yet.")).toBeVisible();
    await expectLabelledButtons(page, `header bell @${width}`);
    expect(errors).toEqual([]);
  });

  test(`meeting report and My meeting reports at ${width}px`, async ({ page }) => {
    const { errors } = await setup(page, width);
    await render(page, "src/app/dashboard/groups/[id]/reports/[eid]/MeetingReportView.tsx", { report, groupId: "g1", canExport: true });
    await expectNoSideScroll(page, `report @${width}`);
    await expectLabelledButtons(page, `report @${width}`);
    await page.screenshot({ path: `test-results/group-screens/report-${width}.png`, fullPage: true });
    await render(page, "src/app/dashboard/reports/page.tsx", {});
    await expectNoSideScroll(page, `my reports @${width}`);
    await page.screenshot({ path: `test-results/group-screens/my-reports-${width}.png`, fullPage: true });
    expect(errors).toEqual([]);
  });
}

test("dialogs keep focus inside, close on Escape and give focus back", async ({ page }) => {
  await setup(page, 768);
  await render(page, "src/app/dashboard/groups/[id]/GroupView.tsx", groupProps);
  const opener = page.getByRole("button", { name: "Schedule" });
  await opener.focus();
  await opener.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press(i % 7 === 6 ? "Shift+Tab" : "Tab");
    const inside = await page.evaluate(() => Boolean(document.activeElement?.closest("[role=dialog]")));
    expect(inside, `focus left the dialog after ${i + 1} tabs`).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
});

test("the ring overlay is announced, Answer has focus, and Escape declines", async ({ page }) => {
  await setup(page, 360);
  await render(page, "src/components/notifications/IncomingCall.tsx", {});
  await expect(page.locator("[aria-live=assertive]")).toContainText("Ada Okafor is calling you into");
  await expect(page.getByRole("button", { name: "Answer" })).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  expect(await page.evaluate(() => Boolean(document.activeElement?.closest("[role=alertdialog]")))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  const calls = await page.evaluate(() => (window as unknown as { __calls: Array<{ url: string; body: string }> }).__calls);
  const decline = calls.find((c) => c.url === "/api/events/meeting-1/call-response");
  expect(decline && JSON.parse(decline.body)).toEqual({ action: "decline", ringId: "r1" });
});

const callsOf = (page: Page) =>
  page.evaluate(() => (window as unknown as { __calls: Array<{ url: string; method: string; body: string }> }).__calls);

test("the dashboard's Call opens a group with its call picker already showing", async ({ page }) => {
  const { errors } = await setup(page, 1280);
  await render(page, "src/app/dashboard/groups/[id]/GroupView.tsx", { ...groupProps, openCall: true });
  await expect(page.getByRole("dialog", { name: "Private call" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("without it the group page opens as before, picker closed", async ({ page }) => {
  await setup(page, 1280);
  await render(page, "src/app/dashboard/groups/[id]/GroupView.tsx", groupProps);
  await expect(page.getByRole("dialog", { name: "Private call" })).toHaveCount(0);
});

const dashGroups = [
  { id: "g1", name: "neomeeting", memberCount: 12, canStart: true, canCall: true },
  { id: "g2", name: "A group whose name goes on for rather a long time indeed", memberCount: 111, canStart: true, canCall: true },
  { id: "g3", name: "Connect", memberCount: 3, canStart: false, canCall: false },
];

for (const width of WIDTHS) {
  test(`"Your groups" on the dashboard at ${width}px: every group, its buttons, nothing off the side`, async ({ page }) => {
    const { errors } = await setup(page, width);
    await render(page, "src/app/dashboard/DashboardGroups.tsx", { groups: dashGroups });
    await expect(page.getByRole("heading", { name: "Your groups" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Start a meeting for neomeeting" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Call people in neomeeting" })).toHaveAttribute("href", "/dashboard/groups/g1?call=1");
    // A member who may not start or call sees the group, not the buttons.
    await expect(page.getByRole("link", { name: /^Connect/ })).toBeVisible();
    await expect(page.getByRole("button", { name: "Start a meeting for Connect" })).toHaveCount(0);
    await expectNoSideScroll(page, `your groups @${width}`);
    await expectLabelledButtons(page, `your groups @${width}`);
    await page.screenshot({ path: `test-results/group-screens/dashboard-groups-${width}.png` });
    expect(errors).toEqual([]);
  });
}

test("Start meeting on the dashboard starts the group's meeting now, as the group page's button does", async ({ page }) => {
  await setup(page, 1280);
  await render(page, "src/app/dashboard/DashboardGroups.tsx", { groups: dashGroups });
  await page.getByRole("button", { name: "Start a meeting for neomeeting" }).click();
  await expect.poll(async () => (await callsOf(page)).filter((c) => c.url === "/api/groups/g1/meetings").length).toBe(1);
  const call = (await callsOf(page)).find((c) => c.url === "/api/groups/g1/meetings")!;
  expect(call.method).toBe("POST");
  expect(JSON.parse(call.body)).toMatchObject({ mode: "now", title: "neomeeting meeting" });
});

test("Enter meeting: a meeting that is on is a link into its room", async ({ page }) => {
  await setup(page, 1280);
  await render(page, "src/components/EnterMeetingButton.tsx", { eventId: "e1", slug: "neomeeting", livekitRoom: "neomeeting", state: "live", className: "x" });
  await expect(page.getByRole("link", { name: "Enter meeting →" })).toHaveAttribute("href", "/room/neomeeting?event=neomeeting");
  expect(await callsOf(page)).toEqual([]);
});

test("Enter meeting: an ended meeting is reopened and entered in one click", async ({ page }) => {
  await setup(page, 1280);
  await render(page, "src/components/EnterMeetingButton.tsx", { eventId: "e1", slug: "neomeeting", livekitRoom: "neomeeting", state: "ended", className: "x" });
  await expect(page.getByRole("link")).toHaveCount(0);
  await page.getByRole("button", { name: "Enter meeting →" }).click();
  await expect.poll(async () => (await callsOf(page)).map((c) => `${c.method} ${c.url}`)).toEqual(["POST /api/events/e1/start"]);
});

for (const width of [360, 1280]) {
  test(`in the room, Call people in rings members of a chosen group into this meeting, at ${width}px`, async ({ page }) => {
    const { errors } = await setup(page, width);
    await render(page, "src/components/groups/RingIntoMeeting.tsx", { slug: "neomeeting" });
    await page.getByRole("button", { name: "Call people in" }).click();
    await page.getByLabel("From group").selectOption("g2");
    await page.getByRole("button", { name: "Everyone in hsmanagers" }).click();
    await expect(page.getByRole("button", { name: "Call 30 people" })).toBeVisible();
    await expectNoSideScroll(page, `call people in @${width}`);
    await expectLabelledButtons(page, `call people in @${width}`);
    await page.screenshot({ path: `test-results/group-screens/ring-into-${width}.png`, fullPage: true });
    await page.getByRole("button", { name: "Call 30 people" }).click();
    await expect(page.getByRole("status")).toHaveText("Ringing 2 people. 1 is in another meeting and got a message instead.");
    const post = (await callsOf(page)).find((c) => c.url === "/api/events/neomeeting/ring-in" && c.method === "POST")!;
    expect(JSON.parse(post.body)).toEqual({ groupId: "g2", userIds: Array.from({ length: 30 }, (_, i) => `user_h${i}`) });
    expect(errors).toEqual([]);
  });
}

test("Call people in is not shown once the meeting is over", async ({ page }) => {
  await setup(page, 1280);
  await render(page, "src/components/groups/RingIntoMeeting.tsx", { slug: "ended-room" });
  await expect(page.getByRole("button", { name: "Call people in" })).toHaveCount(0);
});

/**
 * The email-and-password sign-in against a stand-in for Clerk's sign-in:
 * `create` answers as `outcome` says. Calls land in window.__clerkCalls.
 */
async function signInWith(page: Page, outcome: "wrong_password" | "no_password" | "needs_code" | "complete") {
  await page.evaluate((outcome) => {
    const w = window as unknown as { __clerkCalls: unknown[][]; __signIn: unknown };
    w.__clerkCalls = [];
    const clerkError = (code: string, message: string) => Object.assign(new Error(message), { errors: [{ code, message, longMessage: message }] });
    const rec = (name: string, a?: unknown) => w.__clerkCalls.push([name, a]);
    w.__signIn = {
      create: async (a: unknown) => {
        rec("create", a);
        if (outcome === "wrong_password") throw clerkError("form_password_incorrect", "Password is incorrect. Try again, or use another method.");
        if (outcome === "no_password") throw clerkError("strategy_for_user_invalid", "Verification strategy is not valid for this account.");
        if (outcome === "needs_code")
          return { status: "needs_second_factor", supportedSecondFactors: [{ strategy: "email_code", emailAddressId: "idn_1", safeIdentifier: "ada@example.com" }] };
        return { status: "complete", createdSessionId: "sess_1" };
      },
      prepareSecondFactor: async (a: unknown) => rec("prepareSecondFactor", a),
      attemptSecondFactor: async (a: { code: string }) => {
        rec("attemptSecondFactor", a);
        if (a.code !== "123456") throw clerkError("form_code_incorrect", "Incorrect code");
        return { status: "complete", createdSessionId: "sess_2" };
      },
    };
  }, outcome);
  await render(page, "src/app/sign-in/[[...sign-in]]/EmailPasswordSignIn.tsx", {});
  await page.getByLabel("Email address").fill("ada@example.com");
  await page.getByLabel("Password", { exact: true }).fill("secret-1");
  await page.getByRole("button", { name: "Sign in" }).click();
}
const clerkCalls = (page: Page) => page.evaluate(() => (window as unknown as { __clerkCalls: unknown[][] }).__clerkCalls);
const navs = (page: Page) => page.evaluate(() => (window as unknown as { __nav: string[] }).__nav);

test("sign-in: a wrong password says what to do, KingsChat included, not Clerk's words", async ({ page }) => {
  await setup(page, 360);
  await signInWith(page, "wrong_password");
  await expect(page.getByRole("alert")).toContainText("That password isn’t right");
  await expect(page.getByRole("alert")).toContainText("Forgot password?");
  await expect(page.getByRole("alert")).toContainText("Continue with KingsChat");
});

test("sign-in: an account with no password (made with KingsChat) is told to use KingsChat", async ({ page }) => {
  await setup(page, 360);
  await signInWith(page, "no_password");
  await expect(page.getByRole("alert")).toHaveText("This account doesn’t use a password: sign in with “Continue with KingsChat” above (or Neoemail).");
});

test("sign-in: when Clerk asks for a code, it is sent, typed in and the person is signed in", async ({ page }) => {
  const { errors } = await setup(page, 360);
  await signInWith(page, "needs_code");
  await expect(page.getByRole("heading", { name: "Enter your sign-in code" })).toBeVisible();
  await expect(page.getByText("We sent a code to a••@example.com.")).toBeVisible();
  expect(await clerkCalls(page)).toContainEqual(["prepareSecondFactor", { strategy: "email_code", emailAddressId: "idn_1" }]);
  await expectNoSideScroll(page, "sign-in code @360");

  // A wrong code says so; a new code can be asked for.
  await page.getByLabel("Code").fill("000000");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("alert")).toContainText("That code isn’t right");
  await page.getByRole("button", { name: "Send a new code" }).click();
  await expect(page.getByRole("status")).toHaveText("A new code is on its way.");

  await page.getByLabel("Code").fill("123456");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect.poll(() => navs(page)).toEqual(["/"]);
  const calls = await clerkCalls(page);
  expect(calls).toContainEqual(["attemptSecondFactor", { strategy: "email_code", code: "123456" }]);
  expect(calls).toContainEqual(["setActive", { session: "sess_2" }]);
  expect(calls.filter((c) => c[0] === "prepareSecondFactor").length).toBe(2);
  expect(errors).toEqual([]);
});

test("sign-in: a plain sign-in goes straight in", async ({ page }) => {
  await setup(page, 1280);
  await signInWith(page, "complete");
  await expect.poll(() => navs(page)).toEqual(["/"]);
  expect(await clerkCalls(page)).toContainEqual(["setActive", { session: "sess_1" }]);
});

/** The sign-up form against a stand-in for Clerk's sign-up, answering as `outcome` says. */
async function signUpWith(page: Page, outcome: "email_taken" | "code" | "missing") {
  await page.evaluate((outcome) => {
    const w = window as unknown as { __clerkCalls: unknown[][]; __signUp: unknown };
    w.__clerkCalls = [];
    const clerkError = (code: string, message: string) => Object.assign(new Error(message), { errors: [{ code, message, longMessage: message }] });
    const rec = (name: string, a?: unknown) => w.__clerkCalls.push([name, a]);
    w.__signUp = {
      create: async (a: unknown) => {
        rec("create", a);
        if (outcome === "email_taken") throw clerkError("form_identifier_exists", "That email address is taken. Please try another.");
        return {};
      },
      prepareEmailAddressVerification: async (a: unknown) => rec("prepare", a),
      attemptEmailAddressVerification: async (a: { code: string }) => {
        rec("attempt", a);
        if (a.code !== "654321") throw clerkError("form_code_incorrect", "Incorrect code");
        if (outcome === "missing") return { status: "missing_requirements", missingFields: ["username"] };
        return { status: "complete", createdSessionId: "sess_new" };
      },
    };
  }, outcome);
  await render(page, "src/app/sign-up/[[...sign-up]]/EmailPasswordSignUp.tsx", {});
  await page.getByLabel("Email address").fill("ada@example.com");
  await page.getByLabel("Password", { exact: true }).fill("secret-123");
  await page.getByLabel("Confirm password", { exact: true }).fill("secret-123");
  await page.getByRole("button", { name: "Create account" }).click();
}

test("sign-up: an email that already has an account is told to sign in instead, KingsChat included", async ({ page }) => {
  await setup(page, 360);
  await signUpWith(page, "email_taken");
  await expect(page.getByRole("alert")).toContainText("This email already has an account. Sign in instead");
  await expect(page.getByRole("alert")).toContainText("Continue with KingsChat");
});

test("sign-up: the email code can be sent again; a wrong one is refused; the right one signs you in", async ({ page }) => {
  const { errors } = await setup(page, 360);
  await signUpWith(page, "code");
  await expect(page.getByRole("heading", { name: "Verify your email" })).toBeVisible();
  await page.getByLabel("Verification code").fill("111111");
  await page.getByRole("button", { name: "Verify and continue" }).click();
  await expect(page.getByRole("alert")).toContainText("That code isn’t right");
  await page.getByRole("button", { name: "Send a new code" }).click();
  await expect(page.getByRole("status")).toContainText("A new code is on its way");
  await expectNoSideScroll(page, "sign-up code @360");
  await page.getByLabel("Verification code").fill("654321");
  await page.getByRole("button", { name: "Verify and continue" }).click();
  await expect.poll(() => navs(page)).toEqual(["/"]);
  const calls = await clerkCalls(page);
  expect(calls.filter((c) => c[0] === "prepare").length).toBe(2);
  expect(calls).toContainEqual(["setActive", { session: "sess_new" }]);
  expect(errors).toEqual([]);
});

test("sign-up: if the account still needs something after the code, it says what, not just 'incomplete'", async ({ page }) => {
  await setup(page, 360);
  await signUpWith(page, "missing");
  await page.getByLabel("Verification code").fill("654321");
  await page.getByRole("button", { name: "Verify and continue" }).click();
  await expect(page.getByRole("alert")).toContainText("the account also needs a username");
});

test("password boxes are named for what they are, and Show says what it shows and whether it is on", async ({ page }) => {
  await setup(page, 360);
  await page.evaluate(() => {
    (window as unknown as { __signUp: unknown; __clerkCalls: unknown[] }).__signUp = {};
    (window as unknown as { __clerkCalls: unknown[] }).__clerkCalls = [];
  });
  await render(page, "src/app/sign-up/[[...sign-up]]/EmailPasswordSignUp.tsx", {});
  // Not "Password Show", as it was when the Show button sat inside the label.
  const pw = page.getByRole("textbox", { name: "Password", exact: true });
  await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute("type", "password");
  const show = page.getByRole("button", { name: "Show password" });
  await expect(show).toHaveAttribute("aria-pressed", "false");
  await show.click();
  await expect(page.getByRole("button", { name: "Hide password" })).toHaveAttribute("aria-pressed", "true");
  await expect(pw).toHaveAttribute("type", "text");
  await expect(page.getByRole("button", { name: "Show confirm password" })).toBeVisible();

  // A mismatch is announced on the box itself.
  await page.getByLabel("Password", { exact: true }).fill("secret-123");
  await page.getByLabel("Confirm password", { exact: true }).fill("secret-12");
  const confirm = page.getByLabel("Confirm password", { exact: true });
  await expect(confirm).toHaveAttribute("aria-invalid", "true");
  await expect(confirm).toHaveAccessibleDescription("Passwords do not match.");
});

/* -------------------------------------------------------------------------- */
/*  Meeting feedback                                                           */
/* -------------------------------------------------------------------------- */

const feedbackPosts = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { __calls: Array<{ url: string; method: string; body: string }> }).__calls
      .filter((c) => c.method === "POST" && c.url.includes("/feedback"))
      .map((c) => JSON.parse(c.body)),
  );

for (const width of WIDTHS) {
  test(`feedback link: a guest says what went wrong, with a name and email for a reply, at ${width}px`, async ({ page }) => {
    const { errors } = await setup(page, width);
    await render(page, "src/components/feedback/FeedbackForm.tsx", { slug: "sa", where: "link" });
    await expectNoSideScroll(page, `feedback form @${width}`);
    await expectLabelledButtons(page, `feedback form @${width}`);
    // Nothing is sent without words.
    await page.getByRole("button", { name: "Send feedback" }).click();
    await expect(page.getByRole("alert")).toHaveText("Write what happened first.");
    expect(await feedbackPosts(page)).toEqual([]);

    // The chip is the label; its radio is for screen readers and keys.
    await page.getByText("Sound", { exact: true }).click();
    await expect(page.getByRole("radio", { name: "Sound" })).toBeChecked();
    await page.getByLabel("What happened?").fill("No sound after I signed in again");
    await page.getByLabel("Your name (optional)").fill("Pastor Matthew");
    await page.getByLabel("Email (optional, for a reply)").fill("pm@example.com");
    await page.screenshot({ path: `test-results/group-screens/feedback-link-${width}.png`, fullPage: true });
    await page.getByRole("button", { name: "Send feedback" }).click();
    await expect(page.getByRole("status")).toContainText("Your feedback was sent");
    await expect(page.getByRole("status")).toContainText("They can reply to the email you gave.");
    expect(await feedbackPosts(page)).toEqual([
      { message: "No sound after I signed in again", kind: "sound", where: "link", token: "1700000000000.sig", website: "", name: "Pastor Matthew", email: "pm@example.com" },
    ]);
    expect(errors).toEqual([]);
  });
}

test("after leaving: one tap of the stars sends the rating; words can follow, without counting it again", async ({ page }) => {
  await setup(page, 360);
  await render(page, "src/components/feedback/FeedbackForm.tsx", { slug: "sa", where: "after" });
  await expect(page.getByText("How was SA Regional Meeting?")).toBeVisible();
  await page.getByRole("radio", { name: "4 stars" }).click();
  await expect(page.getByRole("status")).toContainText("Thanks, 4 stars sent.");
  await expect(page.getByRole("radio", { name: "4 stars" })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("radio", { name: "5 stars" })).toBeDisabled();
  await page.getByLabel("Tell the organiser more").fill("Video froze twice");
  await page.getByRole("button", { name: "Send feedback" }).click();
  await expect(page.getByText("Your feedback was sent")).toBeVisible();
  const posts = await feedbackPosts(page);
  expect(posts.map((p) => [p.rating, p.message, p.where])).toEqual([
    [4, undefined, "after"],
    [undefined, "Video froze twice", "after"],
  ]);
});

test("in the meeting: Send feedback opens a dialog over everything, focus inside, and Escape closes it", async ({ page }) => {
  await setup(page, 360);
  await page.evaluate(() => {
    // The toolbar is transformed: a fixed dialog inside it would be trapped.
    document.getElementById("app")!.style.transform = "translateZ(0)";
  });
  await render(page, "src/components/feedback/FeedbackButton.tsx", { eventSlug: "sa", className: "px-2" });
  const open = page.getByRole("button", { name: "Send feedback" });
  await expect(open).toHaveAttribute("data-in-more", "true");
  await open.click();
  const dialog = page.getByRole("dialog", { name: "Send feedback" });
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate((d) => d.parentElement === document.body), "portalled to <body>").toBe(true);
  await expect(page.getByLabel("What happened?")).toBeFocused();
  await expectLabelledButtons(page, "feedback dialog");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

for (const width of WIDTHS) {
  test(`the owner's feedback panel: the link, where it goes, ratings and messages, at ${width}px`, async ({ page }) => {
    const { errors } = await setup(page, width);
    await render(page, "src/app/dashboard/e/[slug]/FeedbackPanel.tsx", { eventId: "ev_fb", slug: "sa" });
    await expect(page.getByText(/\/feedback\/sa$/)).toBeVisible();
    await expect(page.getByText("2.0 from 1 rating")).toBeVisible();
    await expect(page.getByText("2 written messages")).toBeVisible();
    await expect(page.getByText("Getting in: 1")).toBeVisible();
    await expect(page.getByText("The link would not open")).toBeVisible();
    await expect(page.getByLabel("2 of 5 stars")).toBeVisible();
    await expectNoSideScroll(page, `feedback panel @${width}`);
    await expectLabelledButtons(page, `feedback panel @${width}`);

    await page.getByLabel("KingsChat handle").fill("@PastorMatt");
    await page.getByLabel("Email").fill("Help@Church.org");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("status")).toHaveText("Saved. New feedback will be sent there too.");
    // What the server kept, and why KingsChat cannot reach it yet.
    await expect(page.getByLabel("KingsChat handle")).toHaveValue("@pastormatt");
    await expect(page.getByText("Nobody has signed in here with @pastormatt yet", { exact: false })).toBeVisible();
    await expect(page.getByRole("button", { name: "Remove" })).toBeVisible();
    const patch = await page.evaluate(() =>
      (window as unknown as { __calls: Array<{ url: string; method: string; body: string }> }).__calls.filter((c) => c.method === "PATCH"),
    );
    expect(patch.map((c) => [c.url, JSON.parse(c.body)])).toEqual([["/api/events/ev_fb", { feedbackContact: { kcHandle: "@PastorMatt", email: "Help@Church.org" } }]]);
    await page.screenshot({ path: `test-results/group-screens/feedback-panel-${width}.png`, fullPage: true });
    expect(errors).toEqual([]);
  });
}

test("the owner's feedback panel on the free plan: no contact boxes, a word about plans", async ({ page }) => {
  await setup(page, 360);
  await render(page, "src/app/dashboard/e/[slug]/FeedbackPanel.tsx", { eventId: "ev_free", slug: "free" });
  await expect(page.getByText("On a paid plan, feedback can also go straight to a KingsChat handle or an email.")).toBeVisible();
  await expect(page.getByRole("link", { name: "See plans" })).toHaveAttribute("href", "/pricing");
  await expect(page.getByLabel("KingsChat handle")).toHaveCount(0);
  await expect(page.getByText("No ratings yet")).toBeVisible();
  await expect(page.getByText("No feedback yet.")).toBeVisible();
});

/* -------------------------------------------------------------------------- */
/*  Full names in the attendance report, and the one-time name prompt          */
/* -------------------------------------------------------------------------- */

const identityCells = (page: Page) =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll("tbody tr")).map((tr) =>
      Array.from(tr.querySelectorAll("td")).slice(0, 3).map((td) => (td.textContent || "").trim()),
    ),
  );

for (const width of [360, 1280]) {
  test(`attendance report: Full Name before Username and Email, and a search across them, at ${width}px`, async ({ page }) => {
    const { errors } = await setup(page, width);
    await render(page, "src/app/dashboard/e/[slug]/MeetingReportPanel.tsx", { eventId: "ev_names", currentUserId: "user_me" });
    await expect(page.getByRole("table")).toBeVisible();
    const head = await page.evaluate(() => Array.from(document.querySelectorAll("thead th")).slice(0, 3).map((th) => (th.textContent || "").trim()));
    expect(head).toEqual(["Full Name", "Username", "Email"]);
    // Someone who came before names were captured says so; someone invited
    // who never came has no attendance to name.
    expect(await identityCells(page)).toEqual([
      ["Grace Adebayo Okon", "gracey", "kc-501@kc.neoconference.app"],
      ["Name not captured", "quiet_kc", "kc-505@kc.neoconference.app"],
      ["Ada Lovelace", "adal", "ada@example.com"],
      ["—", "pastorma", "—"],
    ]);
    const search = page.getByLabel("Search attendees");
    await search.fill("ADEBAYO okon");
    expect(await identityCells(page)).toEqual([["Grace Adebayo Okon", "gracey", "kc-501@kc.neoconference.app"]]);
    await expect(page.getByRole("status").filter({ hasText: "1 of 4" })).toBeVisible();
    await search.fill("quiet_kc");
    expect((await identityCells(page)).map((r) => r[1])).toEqual(["quiet_kc"]);
    await search.fill("ada@example");
    expect((await identityCells(page)).map((r) => r[0])).toEqual(["Ada Lovelace"]);
    await search.fill("no such person");
    await expect(page.getByText("No one in this meeting matches that.")).toBeVisible();
    await search.fill("");
    expect((await identityCells(page)).length).toBe(4);
    await expectNoSideScroll(page, `attendance report @${width}`);
    await page.screenshot({ path: `test-results/group-screens/attendance-names-${width}.png`, fullPage: true });
    expect(errors).toEqual([]);
  });
}

test("the group meeting report shows and searches full names too", async ({ page }) => {
  const { errors } = await setup(page, 1280);
  const named = {
    ...report,
    participants: [
      { ...report.participants[0], key: "user_g", userId: "user_g", name: "gracey", fullName: "Grace Adebayo Okon", username: "gracey", email: "kc-501@kc.neoconference.app" },
      { ...report.participants[1], key: "user_q", userId: "user_q", name: "quiet_kc", fullName: "", username: "quiet_kc", email: "kc-505@kc.neoconference.app" },
    ],
  };
  await render(page, "src/app/dashboard/groups/[id]/reports/[eid]/MeetingReportView.tsx", { report: named, groupId: "g1", canExport: true });
  const head = await page.evaluate(() => Array.from(document.querySelectorAll("thead th")).slice(0, 3).map((th) => (th.textContent || "").replace(/[↕↑↓]/g, "").trim()));
  expect(head).toEqual(["Full Name", "Username", "Email"]);
  expect((await identityCells(page)).map((r) => r[0]).sort()).toEqual(["Grace Adebayo Okon", "Name not captured"]);
  await page.getByLabel("Search attendees").fill("gracey");
  expect(await identityCells(page)).toEqual([["Grace Adebayo Okon", "gracey", "kc-501@kc.neoconference.app"]]);
  expect(errors).toEqual([]);
});

for (const width of [360, 1280]) {
  test(`a join link's name step: starts with the saved name, refuses a blank one, then confirms and joins, at ${width}px`, async ({ page }) => {
    const { errors } = await setup(page, width);
    await page.evaluate(() => {
      const w = window as unknown as {
        __require: (id: string) => { default: unknown };
        React: typeof import("react");
        ReactDOM: { createRoot: (el: Element) => { render: (n: unknown) => void } };
        __confirmed: string[];
      };
      w.__confirmed = [];
      const C = w.__require("src/components/FullNamePrompt.tsx").default as Parameters<typeof w.React.createElement>[0];
      w.ReactDOM.createRoot(document.getElementById("app")!).render(
        w.React.createElement(C, {
          roomName: "saregionalmeeting",
          initial: "Samuel Eto",
          loaded: true,
          onConfirm: async (n: string) => {
            w.__confirmed.push(n);
            return null;
          },
        } as never),
      );
    });
    const confirmed = () => page.evaluate(() => (window as unknown as { __confirmed: string[] }).__confirmed);
    await expect(page.getByRole("heading", { name: "Confirm your name" })).toBeVisible();
    const field = page.getByLabel(/Full name for attendance/);
    await expect(field).toHaveValue("Samuel Eto");
    await field.fill("    ");
    await page.getByRole("button", { name: "Join" }).click();
    await expect(page.getByRole("alert")).toHaveText("Enter your full name for attendance");
    await expect(field).toHaveAttribute("aria-invalid", "true");
    await expect(field).toBeFocused();
    expect(await confirmed()).toEqual([]);
    await field.fill("  Samuel   Eto-Okafor ");
    await expect(page.getByRole("alert")).toHaveCount(0);
    await page.getByRole("button", { name: "Join" }).click();
    await expect.poll(confirmed).toEqual(["Samuel Eto-Okafor"]);
    await expectNoSideScroll(page, `name step @${width}`);
    await page.screenshot({ path: `test-results/group-screens/name-step-${width}.png`, fullPage: true });
    expect(errors).toEqual([]);
  });
}

for (const width of [360, 768, 1280]) {
  test(`the join card asks for the full name for attendance below the display name, at ${width}px`, async ({ page }) => {
    const { errors } = await setup(page, width);
    await page.evaluate(() => {
      const w = window as unknown as {
        __require: (id: string) => Record<string, unknown>;
        React: typeof import("react");
        ReactDOM: { createRoot: (el: Element) => { render: (n: unknown) => void } };
        __confirmed: string[];
        __joined: Array<Record<string, unknown>>;
        __answer: string | null;
      };
      w.__confirmed = [];
      w.__joined = [];
      w.__answer = null;
      const C = w.__require("src/components/RoomNameEntry.tsx").RoomNameEntry as Parameters<typeof w.React.createElement>[0];
      w.ReactDOM.createRoot(document.getElementById("app")!).render(
        w.React.createElement(C, {
          roomName: "sunday-service",
          defaultName: "grace_kc",
          attendanceName: "",
          attendanceLoaded: true,
          copied: false,
          onCopyLink: () => {},
          onConfirmAttendance: async (n: string) => {
            w.__confirmed.push(n);
            return w.__answer;
          },
          onSubmit: (v: Record<string, unknown>) => {
            w.__joined.push(v);
          },
        } as never),
      );
    });
    const state = () =>
      page.evaluate(() => {
        const w = window as unknown as { __confirmed: string[]; __joined: Array<Record<string, unknown>> };
        return { confirmed: w.__confirmed, joined: w.__joined.map((v) => [v.username, v.attendanceName]) };
      });
    const field = page.getByLabel(/Full name for attendance/);
    await expect(field).toBeVisible();
    await expect(page.getByPlaceholder("Enter your name")).toHaveValue("grace_kc");
    // In order: Display name, then the attendance name, then the microphone.
    const order = await page.evaluate(() => {
      const byText = (text: string) => Array.from(document.querySelectorAll("label, span")).find((e) => (e.textContent || "").trim() === text);
      const top = (e: Element | null | undefined) => (e ? e.getBoundingClientRect().top : -1);
      return [top(byText("Display name")), top(document.getElementById("attendance-name")), top(byText("Mic input"))];
    });
    expect(order[0]).toBeGreaterThan(-1);
    expect(order[0]).toBeLessThan(order[1]);
    expect(order[1]).toBeLessThan(order[2]);
    await field.scrollIntoViewIfNeeded();
    await expect(field).toBeInViewport();
    // Blank: the message under it, the focus on it, nothing saved or joined.
    await page.getByRole("button", { name: /Join Room/ }).click();
    await expect(page.locator("#attendance-name-problem")).toHaveText("Enter your full name for attendance");
    await expect(field).toBeFocused();
    expect((await state()).confirmed).toEqual([]);
    // A refusal from the server shows the same way and does not join.
    await page.evaluate(() => {
      (window as unknown as { __answer: string | null }).__answer = "Enter your name, not an email address.";
    });
    await field.fill("Grace Adebayo");
    await page.getByRole("button", { name: /Join Room/ }).click();
    await expect(page.locator("#attendance-name-problem")).toHaveText("Enter your name, not an email address.");
    expect((await state()).joined).toEqual([]);
    // Accepted: joins with the display name unchanged and the tidied attendance name.
    await page.evaluate(() => {
      (window as unknown as { __answer: string | null }).__answer = null;
    });
    await field.fill("  Grace   Adebayo  ");
    await page.getByRole("button", { name: /Join Room/ }).click();
    await expect.poll(async () => (await state()).joined).toEqual([["grace_kc", "Grace Adebayo"]]);
    await expectNoSideScroll(page, `join card @${width}`);
    await page.screenshot({ path: `test-results/group-screens/join-card-${width}.png`, fullPage: true });
    expect(errors).toEqual([]);
  });
}

/* -------------------------------------------------------------------------- */
/*  Locked participant microphones in the People panel (src/lib/micLock.ts)    */
/* -------------------------------------------------------------------------- */

test("the People panel: Lock microphones and cameras, Allow to unmute one person, Unlock; a refusal says who may", async ({ page }) => {
  const { errors } = await setup(page, 1280);
  await page.evaluate(() => {
    const w = window as unknown as {
      __lkPeople: unknown[];
      __mic: { locked: boolean; allowed: string[]; refuse: boolean; posts: string[] };
    };
    const md = (role: string) => JSON.stringify({ role });
    w.__lkPeople = [
      { identity: "user_me#1", name: "Musa", metadata: md("cohost") },
      { identity: "user_g#1", name: "Grace", metadata: md("attendee") },
      { identity: "user_h#1", name: "Hana", metadata: md("host") },
    ];
    w.__mic = { locked: false, allowed: [], refuse: false, posts: [] };
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      // Not a group meeting: the calling and group pieces find nothing here.
      if (!url.startsWith("/api/livekit/mic-lock")) return new Response("{}", { status: 404 });
      if (init?.method !== "POST") return new Response(JSON.stringify({ locked: w.__mic.locked, allowed: w.__mic.allowed }), { status: 200 });
      w.__mic.posts.push(String(init.body));
      if (w.__mic.refuse) return new Response(JSON.stringify({ error: "forbidden" }), { status: 403 });
      const b = JSON.parse(String(init.body)) as { action: string; participantIdentity?: string };
      const who = (b.participantIdentity || "").split("#")[0];
      if (b.action === "lock") w.__mic = { ...w.__mic, locked: true, allowed: [] };
      if (b.action === "unlock") w.__mic = { ...w.__mic, locked: false, allowed: [] };
      if (b.action === "allow") w.__mic = { ...w.__mic, allowed: [...w.__mic.allowed, who] };
      if (b.action === "relock") w.__mic = { ...w.__mic, allowed: w.__mic.allowed.filter((x) => x !== who) };
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;
  });
  await render(page, "src/components/ParticipantsPanel.tsx", { open: true, onClose: null, isHost: true, roomRole: "cohost", slug: "weekly", ownerUserId: "user_owner" });
  const panel = page.getByRole("dialog", { name: "Participants" });
  const posts = () => page.evaluate(() => (window as unknown as { __mic: { posts: string[] } }).__mic.posts.map((s) => JSON.parse(s)));

  await panel.getByRole("button", { name: "Lock microphones and cameras" }).click();
  await expect(panel.getByRole("button", { name: /Unlock microphones and cameras/ })).toBeVisible();
  expect(await posts()).toEqual([{ slug: "weekly", room: "weekly-room", action: "lock" }]);
  // Grace (a participant) can be allowed; Hana (a host) is never locked.
  await expect(panel.getByRole("button", { name: "Allow to unmute" })).toHaveCount(1);

  await panel.getByRole("button", { name: "Allow to unmute" }).click();
  await expect(panel.getByRole("button", { name: "Lock microphone again" })).toBeVisible();
  expect((await posts()).at(-1)).toEqual({ slug: "weekly", room: "weekly-room", action: "allow", participantIdentity: "user_g#1" });

  await panel.getByRole("button", { name: "Lock microphone again" }).click();
  await expect(panel.getByRole("button", { name: "Allow to unmute" })).toBeVisible();
  expect((await posts()).at(-1)).toEqual({ slug: "weekly", room: "weekly-room", action: "relock", participantIdentity: "user_g#1" });

  await panel.getByRole("button", { name: /Unlock microphones and cameras/ }).click();
  await expect(panel.getByRole("button", { name: "Lock microphones and cameras" })).toBeVisible();
  await expect(panel.getByRole("button", { name: /Allow to unmute|Lock microphone again/ })).toHaveCount(0);

  // The server refuses someone who is no longer a moderator: the panel says so.
  await page.evaluate(() => { (window as unknown as { __mic: { refuse: boolean } }).__mic.refuse = true; });
  await panel.getByRole("button", { name: "Lock microphones and cameras" }).click();
  await expect(panel.getByText("Only an Owner, Host or Moderator can do that.")).toBeVisible();
  await expect(panel.getByRole("button", { name: "Lock microphones and cameras" })).toBeVisible();
  await page.screenshot({ path: "test-results/group-screens/mic-lock-panel.png" });
  expect(errors).toEqual([]);
});

test("the People panel lists the Owner, Hosts and Moderators first, then everyone else as they came", async ({ page }) => {
  const { errors } = await setup(page, 1280);
  await page.evaluate(() => {
    const w = window as unknown as { __lkPeople: unknown[] };
    const md = (role: string, owner = false) => JSON.stringify(owner ? { role, owner } : { role });
    // In the order they joined: the owner and a moderator came in late.
    w.__lkPeople = [
      { identity: "user_me#1", name: "Musa", metadata: md("attendee") },
      { identity: "user_g#1", name: "Grace", metadata: md("attendee") },
      { identity: "user_m#1", name: "Mo", metadata: md("cohost") },
      { identity: "user_z#1", name: "Zola", metadata: md("attendee") },
      { identity: "user_h#1", name: "Hana", metadata: md("host") },
      { identity: "user_owner#1", name: "Olu", metadata: md("host") },
    ];
    window.fetch = (async () => new Response("{}", { status: 404 })) as typeof fetch;
  });
  await render(page, "src/components/ParticipantsPanel.tsx", { open: true, onClose: null, isHost: false, roomRole: "attendee", slug: "weekly", ownerUserId: "user_owner" });
  const panel = page.getByRole("dialog", { name: "Participants" });
  await expect(panel.locator("[data-place]")).toHaveCount(5);
  expect(await panel.locator("[data-place]").evaluateAll((rows) => rows.map((r) => r.getAttribute("data-place")))).toEqual([
    "user_owner#1",
    "user_h#1",
    "user_m#1",
    "user_g#1",
    "user_z#1",
  ]);
  expect(errors).toEqual([]);
});

/* -------------------------------------------------------------------------- */
/*  The name others see in meetings (src/lib/attendeeName.ts chosenMeetingName) */
/* -------------------------------------------------------------------------- */

async function mountJoinCard(page: Page, refuse: string | null) {
  await page.evaluate((refuse) => {
    const w = window as unknown as {
      __require: (id: string) => Record<string, unknown>;
      React: typeof import("react");
      ReactDOM: { createRoot: (el: Element) => { render: (n: unknown) => void } };
      __named: string[];
      __joined: string[];
      __refuse: string | null;
    };
    w.__named = [];
    w.__joined = [];
    w.__refuse = refuse;
    const C = w.__require("src/components/RoomNameEntry.tsx").RoomNameEntry as Parameters<typeof w.React.createElement>[0];
    w.ReactDOM.createRoot(document.getElementById("app")!).render(
      w.React.createElement(C, {
        roomName: "saregionalmeeting",
        defaultName: "rainy",
        attendanceName: "Nomvula Dube",
        attendanceLoaded: true,
        copied: false,
        onCopyLink: () => {},
        onConfirmAttendance: async () => null,
        onChangeDisplayName: async (n: string) => {
          w.__named.push(n);
          return w.__refuse;
        },
        onSubmit: (v: { username: string }) => {
          w.__joined.push(v.username);
        },
      } as never),
    );
  }, refuse);
}

const joinCardState = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { __named: string[]; __joined: string[] };
    return { named: w.__named, joined: w.__joined };
  });

test("the join card's Display name is saved when changed: checked first, refused with the reason", async ({ page }) => {
  const { errors } = await setup(page, 390);
  await mountJoinCard(page, null);
  const name = page.getByLabel("Display name");
  await expect(name).toHaveValue("rainy");
  await expect(page.getByText("What everyone in the meeting sees. Saved for your next meetings.")).toBeVisible();
  // An email: said under the field, nothing saved or joined.
  await name.fill("rainy@example.com");
  await page.getByRole("button", { name: /Join Room/ }).click();
  await expect(page.locator("#display-name-help")).toHaveText("Enter a name, not an email address.");
  await expect(name).toBeFocused();
  expect(await joinCardState(page)).toEqual({ named: [], joined: [] });
  // Refused by the server: its reason, not joined.
  await page.evaluate(() => {
    (window as unknown as { __refuse: string | null }).__refuse = "Your name could not be saved. Try again.";
  });
  await name.fill("  Pst   Nomvula ");
  await page.getByRole("button", { name: /Join Room/ }).click();
  await expect(page.locator("#display-name-help")).toHaveText("Your name could not be saved. Try again.");
  expect((await joinCardState(page)).joined).toEqual([]);
  // Saved: joins with it.
  await page.evaluate(() => {
    (window as unknown as { __refuse: string | null }).__refuse = null;
  });
  await page.getByRole("button", { name: /Join Room/ }).click();
  await expect.poll(async () => (await joinCardState(page)).joined).toEqual(["Pst Nomvula"]);
  expect((await joinCardState(page)).named).toEqual(["Pst Nomvula", "Pst Nomvula"]);
  expect(errors).toEqual([]);
});

test("the join card does not save a name that was not changed", async ({ page }) => {
  const { errors } = await setup(page, 390);
  await mountJoinCard(page, null);
  await page.getByRole("button", { name: /Join Room/ }).click();
  await expect.poll(async () => (await joinCardState(page)).joined).toEqual(["rainy"]);
  expect((await joinCardState(page)).named).toEqual([]);
  expect(errors).toEqual([]);
});

test("Change my name in the meeting: starts with the current name, sends it with the room, closes when saved, shows a refusal", async ({ page }) => {
  const { errors } = await setup(page, 390);
  await page.evaluate(() => {
    const w = window as unknown as { __lkMe: unknown; __posts: string[]; __status: number };
    w.__lkMe = { identity: "user_rainy#1", name: "rainy" };
    w.__posts = [];
    w.__status = 200;
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) !== "/api/me/display-name" || init?.method !== "POST") return new Response("{}", { status: 404 });
      w.__posts.push(String(init.body));
      return w.__status === 200
        ? new Response(JSON.stringify({ ok: true, name: "Pst Nomvula" }), { status: 200 })
        : new Response(JSON.stringify({ error: "invalid_name", message: "Enter a name, not an email address." }), { status: 400 });
    }) as typeof fetch;
  });
  await render(page, "src/components/conference/ChangeNameButton.tsx", { className: "tb" });
  const posts = () => page.evaluate(() => (window as unknown as { __posts: string[] }).__posts.map((s) => JSON.parse(s)));
  await page.getByRole("button", { name: "Change my name" }).click();
  const dialog = page.getByRole("dialog", { name: "Change my name" });
  const field = dialog.getByLabel("Name");
  await expect(field).toHaveValue("rainy");
  await field.fill("A");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Enter at least two letters.");
  expect(await posts()).toEqual([]);
  await page.evaluate(() => {
    (window as unknown as { __status: number }).__status = 400;
  });
  await field.fill("Pst Nomvula");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Enter a name, not an email address.");
  await page.evaluate(() => {
    (window as unknown as { __status: number }).__status = 200;
  });
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toHaveCount(0);
  expect(await posts()).toEqual([
    { name: "Pst Nomvula", room: "weekly-room" },
    { name: "Pst Nomvula", room: "weekly-room" },
  ]);
  expect(errors).toEqual([]);
});

/* -------------------------------------------------------------------------- */
/*  Attendance by church or group (src/lib/attendanceGroups.ts)                */
/* -------------------------------------------------------------------------- */

for (const width of [360, 1280]) {
  test(`the join card asks for the church or group when the meeting lists them, and sends it with the name, at ${width}px`, async ({ page }) => {
    const { errors } = await setup(page, width);
    await page.evaluate(() => {
      const w = window as unknown as {
        __require: (id: string) => Record<string, unknown>;
        React: typeof import("react");
        ReactDOM: { createRoot: (el: Element) => { render: (n: unknown) => void } };
        __confirmed: Array<[string, string | undefined]>;
        __joined: number;
      };
      w.__confirmed = [];
      w.__joined = 0;
      const C = w.__require("src/components/RoomNameEntry.tsx").RoomNameEntry as Parameters<typeof w.React.createElement>[0];
      w.ReactDOM.createRoot(document.getElementById("app")!).render(
        w.React.createElement(C, {
          roomName: "sa",
          defaultName: "ann_kc",
          attendanceName: "Ann Mokoena",
          attendanceLoaded: true,
          copied: false,
          onCopyLink: () => {},
          groups: ["Soweto", "Pretoria", "Durban"],
          onConfirmAttendance: async (n: string, g?: string) => {
            w.__confirmed.push([n, g]);
            return null;
          },
          onSubmit: () => {
            w.__joined++;
          },
        } as never),
      );
    });
    const state = () =>
      page.evaluate(() => {
        const w = window as unknown as { __confirmed: Array<[string, string | undefined]>; __joined: number };
        return { __confirmed: w.__confirmed, __joined: w.__joined };
      });
    const pick = page.getByLabel("Your church or group");
    await expect(pick).toBeVisible();
    await expect(page.getByText("Your group's leader gets the attendance of their people after the meeting.")).toBeVisible();
    await page.getByRole("button", { name: /Join Room/ }).click();
    await expect(page.locator("#attendance-group-help")).toHaveText("Choose your church or group.");
    await expect(pick).toBeFocused();
    expect((await state()).__confirmed).toEqual([]);
    await pick.selectOption("Pretoria");
    await expect(page.locator("#attendance-group-help")).not.toHaveText("Choose your church or group.");
    await page.getByRole("button", { name: /Join Room/ }).click();
    await expect.poll(async () => (await state()).__joined).toBe(1);
    expect((await state()).__confirmed).toEqual([["Ann Mokoena", "Pretoria"]]);
    await expectNoSideScroll(page, `join card with groups @${width}`);
    expect(errors).toEqual([]);
  });
}

test("the join card does not ask when the meeting lists none, and starts with their last pick when it does", async ({ page }) => {
  const { errors } = await setup(page, 390);
  const mount = (groups: string[], group: string) =>
    page.evaluate(
      ({ groups, group }) => {
        const w = window as unknown as {
          __require: (id: string) => Record<string, unknown>;
          React: typeof import("react");
          ReactDOM: { createRoot: (el: Element) => { render: (n: unknown) => void } };
          __confirmed: Array<[string, string | undefined]>;
          __root?: { render: (n: unknown) => void };
        };
        w.__confirmed = [];
        const C = w.__require("src/components/RoomNameEntry.tsx").RoomNameEntry as Parameters<typeof w.React.createElement>[0];
        w.__root ??= w.ReactDOM.createRoot(document.getElementById("app")!);
        w.__root.render(
          w.React.createElement(C, {
            key: groups.join("|") || "none",
            roomName: "sa",
            defaultName: "ann_kc",
            attendanceName: "Ann Mokoena",
            attendanceLoaded: true,
            copied: false,
            onCopyLink: () => {},
            groups,
            group,
            onConfirmAttendance: async (n: string, g?: string) => {
              w.__confirmed.push([n, g]);
              return null;
            },
            onSubmit: () => {},
          } as never),
        );
      },
      { groups, group },
    );
  await mount([], "");
  await expect(page.getByLabel("Your church or group")).toHaveCount(0);
  await page.getByRole("button", { name: /Join Room/ }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __confirmed: unknown[] }).__confirmed)).toEqual([["Ann Mokoena", undefined]]);
  await mount(["Soweto", "Pretoria"], "Soweto");
  await expect(page.getByLabel("Your church or group")).toHaveValue("Soweto");
  expect(errors).toEqual([]);
});

test("the full-name step for a link that joins straight in asks for the church or group too", async ({ page }) => {
  const { errors } = await setup(page, 390);
  await page.evaluate(() => {
    const w = window as unknown as {
      __require: (id: string) => { default: unknown };
      React: typeof import("react");
      ReactDOM: { createRoot: (el: Element) => { render: (n: unknown) => void } };
      __confirmed: Array<[string, string | undefined]>;
    };
    w.__confirmed = [];
    const C = w.__require("src/components/FullNamePrompt.tsx").default as Parameters<typeof w.React.createElement>[0];
    w.ReactDOM.createRoot(document.getElementById("app")!).render(
      w.React.createElement(C, {
        roomName: "sa",
        initial: "Ann Mokoena",
        loaded: true,
        groups: ["Soweto", "Pretoria"],
        onConfirm: async (n: string, g?: string) => {
          w.__confirmed.push([n, g]);
          return null;
        },
      } as never),
    );
  });
  const confirmed = () => page.evaluate(() => (window as unknown as { __confirmed: unknown[] }).__confirmed);
  await page.getByRole("button", { name: "Join" }).click();
  await expect(page.locator("#attendance-group-help")).toHaveText("Choose your church or group.");
  expect(await confirmed()).toEqual([]);
  await page.getByLabel("Your church or group").selectOption("Soweto");
  await page.getByRole("button", { name: "Join" }).click();
  await expect.poll(confirmed).toEqual([["Ann Mokoena", "Soweto"]]);
  expect(errors).toEqual([]);
});

test("the owner's panel: the list with leaders, paste many, save, and the sessions sent with their downloads", async ({ page }) => {
  const { errors } = await setup(page, 1280);
  await page.evaluate(() => {
    const w = window as unknown as { __patches: unknown[]; __data: Record<string, unknown> };
    w.__patches = [];
    w.__data = {
      groups: [{ name: "Soweto", leader: { email: "soweto@example.com" } }, { name: "Pretoria", leader: { kcHandle: "pta_lead" } }],
      allowed: true,
      reach: [
        { group: "Soweto", kcHandleKnown: null, ownerKcLinked: null },
        { group: "Pretoria", kcHandleKnown: false, ownerKcLinked: true },
      ],
      sends: [{ start: Date.UTC(2026, 10, 23, 2, 30), end: Date.UTC(2026, 10, 23, 4, 4), attended: 865, sentAt: Date.UTC(2026, 10, 23, 4, 10), download: "https://neolinguameet.com/api/attendance-groups/tok", leaders: [
            { group: "Soweto", kc: false, email: true, why: "Nobody has signed in here with @soweto_lead yet, so KingsChat cannot find them" },
            { group: "Pretoria", kc: false, email: false, why: "KingsChat refused the message (400, no reason given)" },
            // A send from before the reason was kept.
            { group: "Durban", kc: false, email: false },
          ] }],
    };
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/events/ev_sa/attendance-groups") return new Response(JSON.stringify(w.__data), { status: 200 });
      if (url === "/api/events/ev_sa" && init?.method === "PATCH") {
        w.__patches.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    }) as typeof fetch;
  });
  await render(page, "src/app/dashboard/e/[slug]/AttendanceGroupsPanel.tsx", { eventId: "ev_sa" });
  await expect(page.getByLabel("Church or group 1")).toHaveValue("Soweto");
  await expect(page.getByLabel("Leader's KingsChat for Pretoria")).toHaveValue("@pta_lead");
  await expect(page.getByText("Nobody has signed in here with @pta_lead yet")).toBeVisible();
  await expect(page.getByText("865 attended")).toBeVisible();
  await expect(page.getByRole("link", { name: "Download spreadsheet" })).toHaveAttribute("href", "https://neolinguameet.com/api/attendance-groups/tok");
  await expect(page.getByText("Sent to 1 of 3 leaders.")).toBeVisible();
  // Why each leader was missed: reached another way, not reached, and a send from before reasons were kept.
  await expect(page.getByText("Soweto: Nobody has signed in here with @soweto_lead yet, so KingsChat cannot find them.")).toBeVisible();
  await expect(page.getByText("Pretoria, not reached: KingsChat refused the message (400, no reason given).")).toBeVisible();
  await expect(page.getByText("Durban, not reached: no reason was recorded.")).toBeVisible();
  await page.getByLabel("Or paste many names, one per line").fill("Durban\nSoweto\n  Cape Town  ");
  await page.getByRole("button", { name: "Add these" }).click();
  await expect(page.getByLabel("Church or group 4")).toHaveValue("Cape Town");
  await expect(page.getByLabel("Church or group 5")).toHaveCount(0);
  await page.getByRole("button", { name: "Remove Pretoria" }).click();
  await page.getByLabel("Leader's email for Durban").fill("dbn@example.com");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status")).toHaveText("Saved: 3 churches or groups. People pick theirs when they next join.");
  expect(await page.evaluate(() => (window as unknown as { __patches: unknown[] }).__patches)).toEqual([
    {
      attendanceGroups: {
        groups: [
          { name: "Soweto", leader: { kcHandle: "", email: "soweto@example.com" } },
          { name: "Durban", leader: { kcHandle: "", email: "dbn@example.com" } },
          { name: "Cape Town" },
        ],
      },
    },
  ]);
  expect(errors).toEqual([]);
});
