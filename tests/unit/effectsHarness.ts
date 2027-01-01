import { buildSync } from "esbuild";
import { createReadStream, existsSync } from "node:fs";
import { createServer, type Server } from "node:http";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Page } from "@playwright/test";

/**
 * Video Effects in a real browser: the site's own engine, worker, models and
 * drawing code, with a drawn person instead of a camera (tests/unit/
 * drawnPerson.ts), so what is checked is the picture that would be sent.
 */

const root = path.resolve(__dirname, "../..");
const TYPES: Record<string, string> = { ".js": "text/javascript", ".wasm": "application/wasm", ".html": "text/html", ".jpg": "image/jpeg" };

export interface Bench {
  url: string;
  /** Files asked for so far (to see what is fetched, and when). */
  asked: string[];
  /** Answers these with an error from now on, by part of the address. */
  broken: string[];
  close(): Promise<void>;
}

export async function startBench(entry = "tests/unit/effectsPage.ts"): Promise<Bench> {
  const build = (file: string, format: "esm" | "iife") =>
    buildSync({ entryPoints: [path.join(root, file)], bundle: true, write: false, format, target: "chrome120", alias: { "@": path.join(root, "src") }, define: { "process.env.NODE_ENV": '"development"' }, jsx: "automatic", loader: { ".css": "empty" }, logLevel: "error" }).outputFiles[0].text;
  const made: Record<string, string> = {
    "/page.js": build(entry, "esm"),
    // new URL('./effects.worker.ts', import.meta.url), as the site's own build turns it into a file.
    "/effects.worker.ts": build("src/lib/effects/effects.worker.ts", "iife"),
  };
  const asked: string[] = [];
  const broken: string[] = [];
  const server: Server = createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url!, "http://x").pathname);
    asked.push(p);
    if (broken.some((b) => p.includes(b))) return void res.writeHead(500).end();
    if (made[p]) return void res.writeHead(200, { "content-type": "text/javascript" }).end(made[p]);
    if (p === "/") return void res.writeHead(200, { "content-type": "text/html" }).end('<!doctype html><meta charset="utf8"><body style="margin:0;background:#222"><div id="app"></div><script type="module" src="/page.js"></script>');
    const wasm = p.match(/^\/mediapipe\/[^/]+\/(.+)$/);
    const file = wasm ? path.join(path.dirname(require.resolve("@mediapipe/tasks-vision")), "wasm", wasm[1]) : path.join(root, "public", p);
    if (!existsSync(file)) return void res.writeHead(404).end();
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" });
    createReadStream(file).pipe(res);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    asked,
    broken,
    close: () => new Promise((r) => (server.closeAllConnections(), server.close(() => r()))),
  };
}

export async function openBench(page: Page, bench: Bench): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(bench.url);
  await page.waitForFunction(() => !!(window as unknown as { __fx?: unknown }).__fx);
  return errors;
}
