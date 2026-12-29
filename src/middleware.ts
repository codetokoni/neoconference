import { clerkClient, clerkMiddleware, createRouteMatcher } from '@clerk/nextjs/server';
import { NextResponse, type NextFetchEvent, type NextRequest } from 'next/server';
import { kv } from '@/lib/kv';
import { markActive } from '@/lib/activity';
import { RESERVED_SHORT_URL_SLUGS } from '@/lib/reservedSlugs';
import { linkOpensRoom } from '@/lib/meetingLifecycle';
import { BRAND, LEGACY_HOSTS, isOwnHost, legacyRedirect } from '@/lib/brand';
import { platformGate } from '@/lib/platform/gate';
import { redirectsToApp } from '@/lib/appGate';
import { SIGNED_OUT_MESSAGE, checkDevice } from '@/lib/deviceSessions';
import {
  SESSION_COOKIE,
  generateDeviceFingerprint,
  getClientIp,
  validateSession,
} from '@/lib/sessionStore';

const isPublicRoute = createRouteMatcher([
  '/',
  // Android fetches /.well-known/assetlinks.json anonymously to verify that
  // this domain vouches for the app. The matcher below does not exclude
  // .json, so without this the verifier is auth-protected, gets a 404, and
  // App Links silently fall back to opening in a browser — with no error
  // anywhere to explain why.
  '/.well-known/(.*)',
  // Where a sign-in started in the app comes back to. Reached before the
  // person has a web session, by definition.
  '/app/auth',
  // Says which commit is serving. A deploy check that needs credentials is
  // a check nobody runs, and protecting this would make a stale alias look
  // like an auth failure instead of what it is.
  '/api/version',
  '/api/app/latest',
  '/api/app/gate',
  // Asked by a device after it was signed out, so by definition signed out.
  '/api/auth/signed-out-reason',
  // Called by middleware itself after a sign-in signs devices out; acts
  // only on sessions already signed out (src/lib/deviceMeetings.ts).
  '/api/auth/device-meetings',
  '/download',
  // For search engines (src/app/robots.ts, sitemap.ts).
  '/robots.txt',
  '/sitemap.xml',
  // The public developer API and its reference. /api/v1 checks its own
  // nc_live_ keys (requireApiKey); a key is not a website session, so
  // behind auth.protect() every call — and the reference itself — got
  // Clerk's 404 from the day the API was added (19 Jul to 8 Oct 2026).
  // Making keys (/dashboard/developers, /api/developers/keys) still needs
  // sign-in.
  '/api/v1/(.*)',
  // Partner zone widgets (src/lib/partners): the partner backend's key,
  // or the one-time code / signed session, is checked by each route.
  '/api/partner/(.*)',
  '/docs',
  '/openapi.json',
  '/sign-in(.*)',
  '/sign-up(.*)',
  '/room/(.*)',
  '/explore',
  '/pricing',
  // Help & support: the app's sign-in screen opens it for people who
  // cannot sign in, so it must not ask them to sign in first.
  '/support',
  // Where a new account the registration rules refuse is told why.
  '/access-blocked',
  // The platform logo (admin settings), shown in the header to everyone.
  '/api/platform/logo',
  // The contact form works signed out (bot check and rate limits in the
  // routes); GET of the ticket list checks sign-in itself. A ticket's page
  // and API (/support/tickets/..., /api/support/tickets/<id>) stay behind
  // sign-in. The help centre is public and meant to be indexed.
  '/api/support/session',
  '/api/support/tickets',
  '/help',
  '/help/(.*)',
  '/api/help/suggest',
  '/e/(.*)',
  '/embed/(.*)',
  '/share/(.*)',
  // Report a replay or shared recording, signed in or not. The route
  // rate limits per address and account (src/lib/content/reports.ts).
  '/api/content/reports',
  // Feedback on a meeting (src/lib/meetingFeedback.ts), signed in or not:
  // most people at a big meeting join as guests, and "I could not get in"
  // comes from someone who never did. Bot check and rate limits in the route.
  '/feedback/(.*)',
  '/api/events/(.*)/feedback',
  // A session's attendance by church or group: the link sent to a leader,
  // who may have no account here (src/lib/attendanceGroups.ts). The token
  // in the path is the key.
  '/api/attendance-groups/(.*)',
  '/replay/(.*)',
  '/api/qr/(.*)',
  '/api/livekit/token(.*)',
  '/api/livekit/webhook(.*)',
  // Deepgram posts finished transcripts here; the signed job id in the
  // URL is the credential (src/lib/deepgramResult.ts).
  '/api/transcribe/deepgram',
  '/api/auth/kingschat/(.*)',
  '/api/auth/neoemail/(.*)',
  '/api/events/by-domain',
  '/api/stripe/webhook',
  // Where eSPees sends the buyer after a payment, or a cancelled one. A
  // purchase started in the mobile app opens the checkout in the phone's
  // browser, which has no web session, so behind auth.protect() both
  // landed on /sign-in: the plan was never granted and the app never heard
  // back. Each is keyed by the nonce minted at checkout; neither reads the
  // session.
  '/api/billing/espees/return',
  '/api/billing/espees/fail',
  // The plan catalog /pricing reads (src/lib/billing): /pricing is public.
  '/api/billing/plans',
  '/api/events/(.*)/checkout',
  '/api/invites/(.*)',
  // A group invite link opened before signing in: the landing page and its
  // preview. Joining (POST) checks auth() in the route itself.
  '/groups/join/(.*)',
  '/api/groups/invite/(.*)',
  '/api/cron/(.*)',
  // The scheduler's tick. No session: the bearer secret checked in the route
  // (DISPATCH_SECRET / CRON_SECRET) is the credential.
  '/api/internal/dispatch',
  // Unsubscribe links in announcement emails work signed out: the signed
  // token in ?t= is the credential (src/lib/comms/prefs.ts). Resend's
  // delivery reports carry a Svix signature checked in the route.
  '/unsubscribe',
  // A person's Christmas card. The unguessable token in the path is the key
  // (src/lib/comms/christmas/cards.ts).
  '/card/(.*)',
  '/api/comms/unsubscribe',
  '/api/comms/resend-webhook',
  '/i/(.*)',
  '/video/dashboard',
  // Listed individually on purpose: a wildcard here would silently expose
  // every future /api/video route, including the staff-only ones.
  '/api/video/status',
  '/api/video/chat',
  // Programme timer: GET is what audience-facing viewers hit to
  // render the overlay; POST/PATCH/DELETE guard themselves via
  // auth() in the route so they're fine to expose here too.
  '/api/video/room/timer',
  // The featured person's roster photo in the player's lower third. The
  // route serves any other slot's photo only to a signed-in account.
  '/api/video/room/photo',
  // "What did I miss?" on the player, which the streaming link shows to
  // viewers without an account. Cost-bounded in src/lib/catchUp.ts.
  '/api/video/catchup',
  // Live captions read aloud in a natural voice, for falf.tv's viewers, who
  // have no account here. Cost-bounded in src/lib/videoVoice.ts.
  '/api/video/speak',
  // Participants have no account; the personal code is the credential and
  // the route rate limits hard. /api/video/codes and /feature stay staff-only.
  '/video/join',
  '/api/video/join',
  // Studio (feed pusher) stays deliberately unauthenticated: the room
  // slug in the URL is the shared secret. Guest broadcasters shouldn't
  // need to sign up just to push a feed.
  //
  // The moderator hub (/video/room/moderate) and every board it links
  // to now require a Clerk sign-in — any account works, no role gate,
  // but every moderator action lands with a name attached. This is
  // stricter than earlier revisions of this file: opening the boards
  // to fully-anonymous traffic let anyone who knew a room slug feature
  // participants on air, hide tiles, and stop broadcasts. Any account
  // is still low enough friction that volunteer moderators can sign up
  // in 30s. The admin surface at /video/room (bare) and roster
  // upload/download remain gated to the admin email list
  // (videoAdmin.ts) on top of the sign-in wall.
  '/video/studio',
]);

// Hosts that ARE the canonical app (skip custom-domain rewrite for these).
const CANONICAL_HOST_RE = /^(localhost(:\d+)?|.*\.vercel\.app|neoconference\.vercel\.app)$/i;

// Edge-safe lookup: ask /api/events/by-domain?host=<host>. Cached in process
// memory for 60s to avoid hammering KV on every request.
type CacheEntry = { slug: string | null; expiresAt: number };
const domainCache = new Map<string, CacheEntry>();
const TTL_MS = 60_000;

async function resolveDomain(host: string, origin: string): Promise<string | null> {
  const cached = domainCache.get(host);
  const now = Date.now();
  if (cached && cached.expiresAt > now) return cached.slug;
  try {
    const res = await fetch(origin + '/api/events/by-domain?host=' + encodeURIComponent(host), {
      headers: { 'x-internal': 'middleware' },
      next: { revalidate: 60 },
    } as RequestInit);
    if (!res.ok) {
      domainCache.set(host, { slug: null, expiresAt: now + TTL_MS });
      return null;
    }
    const data = (await res.json()) as { slug?: string };
    const slug = data?.slug || null;
    domainCache.set(host, { slug, expiresAt: now + TTL_MS });
    return slug;
  } catch {
    domainCache.set(host, { slug: null, expiresAt: now + TTL_MS });
    return null;
  }
}

/* -----------------------------------------------------------------------
   Short-meeting-URL rewrite

   Turns `neoconference.app/<slug>` into a server-side rewrite that hides
   the underlying `/e/<slug>` (landing card) or `/room/<slug>?event=<slug>`
   (in-room UI) target. Which one it picks depends on the event's current
   state — scheduled events show the landing card so hosts and guests
   see the countdown + "Start now" CTA; live/waiting events go straight
   into the room. Either way the browser's address bar keeps the short
   URL, which is the whole point.

   Two KV round-trips per request (`neo:slug:<slug>` -> id, then
   `neo:event:<id>` -> state). Cached in-memory with a 2 s TTL keyed by
   slug — fresh enough that a host tapping Start now sees the room on
   their next navigation, small enough to absorb bursty RSC prefetches
   without repeatedly hitting Upstash. Cache misses on state-changing
   endpoints (start / end / etc.) resolve within the same window.

   Skip conditions:
     - path has more than one segment (e.g. /dashboard/billing)
     - path segment is a reserved top-level route name
     - path is exactly '/' (root landing page)

   Orphan slugs (no event exists yet) route to /room so the room page's
   adoptOrphanRoom path can create the event with the first authenticated
   caller as owner. This matches how the rewrite worked before this
   state-aware split.

   RESERVED_SHORT_URL_SLUGS covers every top-level route that exists
   today. If a new one is added, extend this set — otherwise the new
   route will be shadowed by this rewrite.
   ----------------------------------------------------------------------- */

// The set lives in lib/reservedSlugs.ts, shared with the Android app gate.

const SHORT_URL_SLUG_RE = /^\/([a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)\/?$/;

// Tiny in-process cache so RSC prefetches on the same navigation reuse
// one KV lookup. Kept deliberately short (200 ms) so state changes
// (Start now, End meeting) surface on the very next click without
// stranding the operator on the old landing/room for a couple of
// seconds. The cache is only there to absorb the multiple middleware
// hits Next.js makes for a single navigation (prefetch + fetch + RSC
// subroute prefetches), which fire tens of ms apart.
/** Where a short link goes; `browser`: its owner keeps phones in the browser (browserOnPhones). */
type ShortTarget = { target: string; browser: boolean };
type ShortTargetCacheEntry = ShortTarget & { expiresAt: number };
const shortTargetCache = new Map<string, ShortTargetCacheEntry>();
const SHORT_TARGET_TTL_MS = 200;

async function resolveShortTarget(slug: string): Promise<ShortTarget> {
  const roomTarget = '/room/' + slug + '?event=' + slug;
  const now = Date.now();
  const hit = shortTargetCache.get(slug);
  if (hit && hit.expiresAt > now) return hit;
  let target = roomTarget;
  let browser = false;
  try {
    const id = await kv.get<string>('neo:slug:' + slug);
    if (id) {
      const ev = await kv.get<{
        state?: string;
        slug?: string;
        livekitRoom?: string;
        isPermanent?: boolean;
        endedBy?: string;
        endedAt?: string;
        tickets?: Array<{ active?: boolean }>;
        browserOnPhones?: boolean;
      }>('neo:event:' + id);
      if (ev) {
        browser = ev.browserOnPhones === true;
        const canonicalSlug = ev.slug || slug;
        const room = ev.livekitRoom || canonicalSlug;
        // Into the room when it can be joined: always for a permanent
        // (personal) room, and for a meeting in progress or scheduled —
        // the room holds people until the host arrives. The page /e/ is
        // left for one that is over, or paid and not live yet
        // (linkOpensRoom in lib/meetingLifecycle).
        if (linkOpensRoom(ev)) {
          target = '/room/' + room + '?event=' + canonicalSlug;
        } else {
          target = '/e/' + canonicalSlug;
        }
      }
    }
  } catch {
    // KV outage — leave target on the /room fallback so the room page's
    // own orphan-adoption / 404 handling takes over instead of surfacing
    // a raw infra error to the browser.
  }
  const entry = { target, browser, expiresAt: now + SHORT_TARGET_TTL_MS };
  shortTargetCache.set(slug, entry);
  return entry;
}

/** The meeting a short link names, or null for any other page. */
function shortSlug(req: NextRequest): string | null {
  const slug = req.nextUrl.pathname.match(SHORT_URL_SLUG_RE)?.[1];
  return slug && !RESERVED_SHORT_URL_SLUGS.has(slug) ? slug : null;
}

/** The incoming address moved to `target`, keeping its query. */
function shortTargetUrl(req: NextRequest, target: string): URL {
  const [targetPath, targetQuery] = target.split('?');
  const url = req.nextUrl.clone();
  url.pathname = targetPath;
  if (targetQuery) {
    for (const [k, v] of new URLSearchParams(targetQuery)) {
      // Existing query params on the incoming request win — a caller
      // that explicitly set ?event= or a UTM tag shouldn't be clobbered.
      if (!url.searchParams.has(k)) url.searchParams.set(k, v);
    }
  }
  return url;
}

async function maybeRewriteShortMeetingUrl(req: NextRequest): Promise<NextResponse | null> {
  const slug = shortSlug(req);
  if (!slug) return null;
  const { target } = await resolveShortTarget(slug);
  return NextResponse.rewrite(shortTargetUrl(req, target));
}

/**
 * A short link opened on an Android phone: a redirect to the meeting's own
 * address, which Android hands to the app (redirectsToApp says when, and
 * why). Ahead of Clerk and the one-device check: a browser signed out by
 * the app went to /sign-in instead of the app it was signed out for.
 * Without the app the phone's browser simply opens that address. To the
 * resolved address, never /e/<slug> for an open room: that page sends
 * people back to the short link.
 */
async function maybeOpenShortLinkInApp(req: NextRequest): Promise<NextResponse | null> {
  if (req.method !== 'GET' || !isOwnHost(requestHost(req))) return null;
  const slug = shortSlug(req);
  if (!slug || !redirectsToApp(req.nextUrl.pathname, req.nextUrl.search, req.headers)) return null;
  const { target, browser } = await resolveShortTarget(slug);
  if (browser) return null;
  return NextResponse.redirect(shortTargetUrl(req, target), { status: 302, headers: { 'Cache-Control': 'no-store' } });
}

async function maybeRewriteCustomDomain(req: NextRequest): Promise<NextResponse | null> {
  const host = (req.headers.get('host') || '').toLowerCase();
  if (!host || CANONICAL_HOST_RE.test(host) || isOwnHost(host)) return null;
  const p = req.nextUrl.pathname;
  if (p.startsWith('/_next') || p.startsWith('/api') || p.startsWith('/sign-in') || p.startsWith('/sign-up') || p.startsWith('/dashboard') || p.startsWith('/pricing')) {
    return null;
  }
  const slug = await resolveDomain(host, req.nextUrl.origin);
  if (!slug) return null;
  let target = '/e/' + slug;
  if (p === '/replay' || p.startsWith('/replay/')) target = '/e/' + slug + '/replay';
  else if (p === '/embed' || p.startsWith('/embed/')) target = '/embed/' + slug;
  else if (p && p !== '/') target = '/e/' + slug + p;
  const url = req.nextUrl.clone();
  url.pathname = target;
  return NextResponse.rewrite(url);
}

// The meeting calls a partner widget's visitor makes without an account
// (live translation, the speaker's voice, the meeting's chat). Let through only with the embed
// session header; each route verifies it and limits it to that meeting
// (src/lib/partners/embedCaller.ts). Without the header they stay signed-in only.
const isEmbedSessionRoute = createRouteMatcher(['/api/translate', '/api/voice/speak', '/api/events/(.*)/chat']);
const carriesEmbedSession = (req: NextRequest) =>
  isEmbedSessionRoute(req) && req.headers.has('x-neo-embed-session');

// Routes that must never be bounced by the persistent-session check:
// create-session mints the cookie, logout clears it, and /sign-out needs to
// run its cleanup even when the session has already been revoked elsewhere.
const isSessionExemptRoute = createRouteMatcher([
  '/api/auth/create-session',
  '/api/auth/logout',
  '/api/auth/sessions',
  '/sign-out',
]);

/**
 * Validates the persistent device session cookie.
 *
 * Returns a response only when the session is definitively bad (revoked from
 * another device, expired, or presented from a different device) — in that case
 * the user is signed out. A KV outage returns 'error' and we deliberately fall
 * through: Clerk has already authenticated the request, and an infrastructure
 * blip must not sign the whole app out.
 */
async function enforcePersistentSession(req: NextRequest): Promise<NextResponse | null> {
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  // No cookie yet — <SessionBootstrap /> will mint one on the next paint.
  if (!token) return null;

  const userAgent = req.headers.get('user-agent') || '';
  const fingerprint = await generateDeviceFingerprint(userAgent);

  const result = await validateSession(token, getClientIp(req.headers), fingerprint, userAgent);
  if (result.status !== 'invalid') return null;

  if (req.nextUrl.pathname.startsWith('/api/')) {
    const res = NextResponse.json({ error: 'Session revoked' }, { status: 401 });
    res.cookies.delete(SESSION_COOKIE);
    return res;
  }

  const signIn = new URL('/sign-in', req.url);
  signIn.searchParams.set('session_ended', '1');
  const res = NextResponse.redirect(signIn);
  res.cookies.delete(SESSION_COOKIE);
  return res;
}

// Where a device signed out elsewhere must still get to: the sign-in pages
// it is sent to, its own sign-out, and the question of why it was signed out.
const isOneDeviceExemptRoute = createRouteMatcher([
  '/sign-in(.*)',
  '/sign-up(.*)',
  '/sign-out',
  '/api/auth/logout',
  '/api/auth/signed-out-reason',
]);

/**
 * One device at a time (src/lib/deviceSessions.ts). The first request of a
 * new Clerk session signs out the account's older ones; a session signed out
 * that way is refused here at once, though its token would pass Clerk for up
 * to another minute. Public routes too: some act for whoever is signed in.
 */
async function enforceOneDevice(
  auth: () => Promise<{ userId: string | null; sessionId?: string | null }>,
  req: NextRequest,
  event: NextFetchEvent,
): Promise<NextResponse | null> {
  if (isOneDeviceExemptRoute(req)) return null;
  const { userId, sessionId } = await auth();
  if (!userId || !sessionId) return null;
  const check = await checkDevice(userId, sessionId, {
    userAgent: req.headers.get('user-agent'),
    ip: getClientIp(req.headers),
  });
  if (check.status === 'ok') {
    // A sign-in that signed other devices out: take them out of their
    // meetings too. LiveKit is out of reach from here, so a Node route does it.
    if (check.signedOut?.length) {
      event.waitUntil(
        fetch(new URL('/api/auth/device-meetings', req.url), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessions: check.signedOut }),
        }).then(
          () => undefined,
          (error) => console.error('[middleware] could not take signed-out devices out of meetings', error),
        ),
      );
    }
    return null;
  }
  if (req.nextUrl.pathname.startsWith('/api/') || req.nextUrl.pathname.startsWith('/trpc/')) {
    return NextResponse.json(
      { error: 'signed_out', reason: check.reason, message: SIGNED_OUT_MESSAGE[check.reason] },
      { status: 401 },
    );
  }
  const signIn = new URL('/sign-in', req.url);
  signIn.searchParams.set('signed_out', check.reason);
  const res = NextResponse.redirect(signIn);
  res.cookies.delete(SESSION_COOKIE);
  return res;
}

/**
 * Daily-active mark for the admin analytics (src/lib/activity.ts). Runs after
 * the response via waitUntil, so it adds no latency; markActive is memoised
 * per instance (one KV round trip per person per day) and never throws.
 */
async function noteActive(auth: () => Promise<{ userId: string | null }>, event: NextFetchEvent): Promise<void> {
  try {
    const { userId } = await auth();
    if (!userId) return;
    event.waitUntil(markActive(userId, async () => (await (await clerkClient()).users.getUser(userId)).createdAt));
  } catch {
    // Analytics never stands in the way of a request.
  }
}

const clerkHandler = clerkMiddleware(
  async (auth, req, event) => {
    const nextReq = req as unknown as NextRequest;
    // The brand switch (old domain -> neolinguameet.com) runs in middleware()
    // below, before Clerk sees the request.
    // Maintenance mode and the registration rules (admin settings) come
    // before everything else. Who is asking is looked up only when one of
    // them is on (src/lib/platform/gate.ts); the owner, administrators and
    // /admin always get through.
    const gated = await platformGate(nextReq, async () => (await auth()).userId ?? null);
    if (gated) return gated;
    await noteActive(auth, event);
    const signedOutHere = await enforceOneDevice(auth, nextReq, event);
    if (signedOutHere) return signedOutHere;
    // Custom-domain rewrite runs first because it's tenant-scoped and
    // consumes the whole path. Short-meeting-URL rewrite runs second so
    // it only sees canonical-domain requests.
    const domainRewrite = await maybeRewriteCustomDomain(nextReq);
    if (domainRewrite) return domainRewrite;
    const shortRewrite = await maybeRewriteShortMeetingUrl(nextReq);
    if (shortRewrite) return shortRewrite;
    if (!isPublicRoute(req) && !carriesEmbedSession(nextReq)) {
      await auth.protect();
      if (!isSessionExemptRoute(req)) {
        const revoked = await enforcePersistentSession(req as unknown as NextRequest);
        if (revoked) return revoked;
      }
    }
  },
  {
    authorizedParties: [
      'https://neoconference.vercel.app',
      'https://www.neoconference.app',
      'https://neoconference.app',
      'https://neolinguameet.com',
      'https://www.neolinguameet.com',
      'https://special-space-potato-5v6vj4v99r4h474p-3000.app.github.dev',
      'http://localhost:3000',
    ],
  }
);

/** Clerk's own cookies. After the switch Clerk serves only neolinguameet.com, so on the old domain they can only fail. */
const CLERK_COOKIE = /^(__client_uat|__session|__refresh|__clerk_db_jwt)(_|$)/;

function requestHost(req: NextRequest): string {
  return (req.headers.get('host') || req.nextUrl.host).toLowerCase().replace(/:\d+$/, '');
}

/** The old domain's Clerk cookies on this request once the brand has moved; otherwise none. */
function staleClerkCookies(req: NextRequest): string[] {
  if (!BRAND.moved || !(LEGACY_HOSTS as readonly string[]).includes(requestHost(req))) return [];
  return req.cookies.getAll().map((c) => c.name).filter((name) => CLERK_COOKIE.test(name));
}

/** Tells the browser to drop those cookies, both host-only and on the apex domain. */
function forgetCookies<T extends Response>(res: T, names: string[], req: NextRequest): T {
  const apex = requestHost(req).replace(/^www\./, '');
  try {
    for (const name of names) {
      res.headers.append('Set-Cookie', `${name}=; Path=/; Max-Age=0; Secure; SameSite=Lax`);
      res.headers.append('Set-Cookie', `${name}=; Path=/; Domain=${apex}; Max-Age=0; Secure; SameSite=Lax`);
    }
  } catch {
    // Immutable headers: the cookies were already dropped from the request.
  }
  return res;
}

/**
 * NeoLinguaMeet (src/lib/brand.ts): the old domain's pages, and
 * www.neolinguameet.com, go to https://neolinguameet.com in one 308 hop with
 * path and query, ahead of Clerk. Inside clerkMiddleware the redirect came
 * too late: a browser still holding the old domain's Clerk cookies (a
 * __client_uat but no session) was first sent to Clerk's handshake, which
 * accepts only a redirect_url on neolinguameet.com, and stopped on its
 * "does not match one of the allowed values for parameter redirect_url"
 * error instead of reaching the new domain. The paths the old domain keeps
 * serving (/api, /.well-known, /app) reach Clerk with those dead cookies
 * dropped, so they count as signed out instead of triggering the handshake.
 * Either way the browser is told to forget them. Before the switch this is
 * exactly clerkHandler.
 */
/**
 * The partner zone embed (/embed/zone, src/lib/partners) may be framed only
 * by this site and the approved origins of active integrations
 * (neo:partner:origins). Read here, not through src/lib/partners: this runs
 * at the edge. Cached a minute per instance. Other pages are unaffected.
 */
let zoneEmbedOrigins: { at: number; value: string } | null = null;
const ORIGIN_RE = /^https:\/\/[a-z0-9.-]+(:\d+)?$|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i;

async function zoneEmbedFrameAncestors(): Promise<string> {
  const now = Date.now();
  if (zoneEmbedOrigins && now - zoneEmbedOrigins.at < 60_000) return zoneEmbedOrigins.value;
  let origins: string[] = [];
  try {
    origins = (((await kv.smembers('neo:partner:origins')) as string[]) || []).filter((o) => ORIGIN_RE.test(o));
  } catch (e) {
    console.warn('[middleware] partner origins unavailable', e);
  }
  const value = ["'self'", ...origins].join(' ');
  zoneEmbedOrigins = { at: now, value };
  return value;
}

function isZoneEmbed(req: NextRequest): boolean {
  const p = req.nextUrl.pathname;
  return p === '/embed/zone' || p.startsWith('/embed/zone/');
}

export default async function middleware(req: NextRequest, event: NextFetchEvent) {
  const stale = staleClerkCookies(req);
  const moved = legacyRedirect(req.nextUrl, req.headers.get('host'));
  if (moved) return forgetCookies(NextResponse.redirect(moved, 308), stale, req);
  const toApp = await maybeOpenShortLinkInApp(req);
  if (toApp) return toApp;
  for (const name of stale) req.cookies.delete(name);
  let res = await clerkHandler(req, event);
  if (isZoneEmbed(req)) {
    if (!(res instanceof Response)) res = NextResponse.next();
    res.headers.set('Content-Security-Policy', `frame-ancestors ${await zoneEmbedFrameAncestors()}`);
  }
  if (stale.length === 0) return res;
  return res instanceof Response ? forgetCookies(res, stale, req) : res;
}

export const config = {
  matcher: [
    '/((?!_next|api/auth/kingschat|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest|wasm|tflite|task)).*)',
    '/(api(?!/auth/kingschat)|trpc)(.*)',
  ],
};
