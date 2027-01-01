import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { createReadStream, existsSync, mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { AccessToken, RoomServiceClient, TrackSource } from "livekit-server-sdk";

/**
 * The site's real room page (src/app/room/[name]/page.tsx) in a browser,
 * joined to a LiveKit server on this computer. Only signing in and the
 * site's own API are stood in for. Start the server first:
 *
 *   docker run -d --rm --name lkbench -p 7880:7880 -p 7881:7881 \
 *     -p 7882:7882/udp livekit/livekit-server:v1.9 \
 *     --dev --bind 0.0.0.0 --node-ip 127.0.0.1
 *
 * then LIVEKIT_BENCH=1 npx playwright test tests/unit/room-bench.spec.ts
 */
const root = path.resolve(__dirname, "../..");
const LIVEKIT = "ws://127.0.0.1:7880";
const TYPES: Record<string, string> = { ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".jpg": "image/jpeg", ".png": "image/png", ".svg": "image/svg+xml", ".woff2": "font/woff2" };

export interface Person {
  name: string;
  role?: string;
  screen?: boolean;
}

export async function startRoomBench(o: { port?: number } = {}) {
  const out = mkdtempSync(path.join(tmpdir(), "room-bench-"));
  const stubs: Record<string, string> = {
    "@clerk/nextjs": "tests/unit/roomBenchClerk.tsx",
    "next/navigation": "tests/unit/roomBenchNavigation.ts",
  };
  const plugin = {
    name: "stubs",
    setup(b: { onResolve: (f: { filter: RegExp }, r: (a: { path: string }) => { path: string } | undefined) => void }) {
      b.onResolve({ filter: /^(@clerk\/nextjs|next\/navigation)$/ }, (a) => ({ path: path.join(root, stubs[a.path]) }));
    },
  };
  const common = { bundle: true, target: "chrome120", alias: { "@": path.join(root, "src") }, define: { "process.env.NODE_ENV": '"development"', "process.env": "{}", global: "window" }, jsx: "automatic" as const, logLevel: "error" as const };
  const css = path.join(out, "tw.css");
  await Promise.all([
    build({ ...common, entryPoints: { page: path.join(root, "tests/unit/roomBenchPage.tsx") }, outdir: out, format: "esm", plugins: [plugin as never], loader: { ".woff2": "dataurl" } }),
    build({ ...common, entryPoints: { "effects.worker": path.join(root, "src/lib/effects/effects.worker.ts") }, outdir: out, format: "iife" }),
  ]);
  const tw = spawnSync(process.execPath, [require.resolve("tailwindcss/lib/cli.js"), "-i", "src/app/globals.css", "-o", css], { cwd: root, encoding: "utf8" });
  if (tw.status !== 0) throw new Error(tw.stderr);

  const people = new Map<string, Person>();
  const broken: string[] = [];
  const token = async (id: string, room: string) => {
    const p = people.get(id)!;
    const t = new AccessToken("devkey", "secret", { identity: id, name: p.name, metadata: JSON.stringify({ role: p.role ?? "participant" }) });
    t.addGrant({ room, roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: true });
    return t.toJwt();
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://x");
    const p = decodeURIComponent(url.pathname);
    const json = (v: unknown, status = 200) => void res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(v));
    // The page that asks says who; the cookie is shared by every tab.
    const id = /[?&]who=([^&]+)/.exec(req.headers.referer ?? "")?.[1] ?? /(?:^|; )who=([^;]+)/.exec(req.headers.cookie ?? "")?.[1] ?? "";
    if (broken.some((b) => p.includes(b))) return void res.writeHead(500).end();
    if (p === "/api/livekit/token") return json({ token: await token(id, url.searchParams.get("room")!), wsUrl: LIVEKIT, receive: "all" });
    if (p === "/api/events/role") return json({ role: people.get(id)?.role ?? "participant" });
    if (p === "/api/me/full-name") return json({ fullName: people.get(id)?.name ?? "" });
    if (p.startsWith("/api/")) return json({}, req.method === "GET" ? 404 : 200);
    if (p.startsWith("/room/"))
      return void res.writeHead(200, { "content-type": "text/html" }).end('<!doctype html><html class="dark"><meta charset="utf8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/tw.css"><link rel="stylesheet" href="/page.css"><body><div id="app"></div><script type="module" src="/page.js"></script>');
    const wasm = p.match(/^\/mediapipe\/[^/]+\/(.+)$/);
    const file = p === "/effects.worker.ts" ? path.join(out, "effects.worker.js") : wasm ? path.join(path.dirname(require.resolve("@mediapipe/tasks-vision")), "wasm", wasm[1]) : [path.join(out, p), path.join(root, "public", p)].find((f) => existsSync(f));
    if (!file || !existsSync(file)) return void res.writeHead(404).end();
    res.writeHead(200, { "content-type": p.endsWith(".ts") ? "text/javascript" : (TYPES[path.extname(file)] ?? "application/octet-stream") });
    createReadStream(file).pipe(res);
  });
  await new Promise<void>((r) => server.listen(o.port ?? 0, "127.0.0.1", r));
  const service = new RoomServiceClient("http://127.0.0.1:7880", "devkey", "secret");
  /** What a host's lock does (src/app/api/livekit/moderate): the server takes the sources away. */
  const allow = (room: string, id: string, sources: ("camera" | "microphone" | "screen")[]) => {
    const of = { camera: [TrackSource.CAMERA], microphone: [TrackSource.MICROPHONE], screen: [TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO] };
    return service.updateParticipant(room, id, { permission: { canPublish: true, canSubscribe: true, canPublishData: true, canPublishSources: sources.flatMap((s) => of[s]) } });
  };
  return {
    allow,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    people,
    broken,
    pageSize: () => readFileSync(path.join(out, "page.js")).length,
    close: () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))),
  };
}
export type RoomBench = Awaited<ReturnType<typeof startRoomBench>>;
