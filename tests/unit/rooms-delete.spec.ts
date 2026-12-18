import { test, expect, type Page } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

/**
 * The Delete button on /video/rooms, rendered with real React from the real
 * RoomsList source; the rooms API is a fixture behind page.route.
 *
 *   - every room but the default one has a Delete button named for it;
 *   - Cancel in the confirm dialog sends nothing;
 *   - OK sends DELETE /api/video/rooms?slug=… and the room leaves the list;
 *   - a refusal from the server is shown, and the room stays.
 */

const root = path.resolve(__dirname, "../..");
const umd = (pkg: string, file: string) =>
  path.join(path.dirname(require.resolve(pkg + "/package.json")), "umd", file);

function resolveLocal(from: string, spec: string): string {
  const base = spec.startsWith("@/") ? path.join(root, "src", spec.slice(2)) : path.resolve(path.dirname(from), spec);
  for (const ext of [".ts", ".tsx", "/index.ts", "/index.tsx"]) if (existsSync(base + ext)) return base + ext;
  throw new Error(`cannot resolve ${spec} from ${from}`);
}

/** RoomsList and what it imports, as scripts that register themselves. */
function bundle(entry: string): string {
  const out: string[] = [];
  const seen = new Set<string>();
  const visit = (file: string): string => {
    const id = path.relative(root, file).replace(/\\/g, "/");
    if (seen.has(id)) return id;
    seen.add(id);
    const code = ts.transpileModule(readFileSync(file, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019, jsx: ts.JsxEmit.React, esModuleInterop: true },
    }).outputText;
    const map: Record<string, string> = {};
    for (const m of code.matchAll(/require\("([^"]+)"\)/g)) {
      const spec = m[1];
      if (spec === "react") map[spec] = "react";
      else if (spec.startsWith(".") || spec.startsWith("@/")) map[spec] = visit(resolveLocal(file, spec));
      else throw new Error(`no stub for ${spec} (needed by ${id})`);
    }
    out.push(`window.__define(${JSON.stringify(id)}, ${JSON.stringify(map)}, function (module, exports, require) {\n${code}\n});`);
    return id;
  };
  visit(path.join(root, entry));
  return out.join("\n");
}

const LOADER = `
  window.process = { env: {} };
  var defs = {}, cache = {};
  window.__define = function (id, map, factory) { defs[id] = { map: map, factory: factory }; };
  function load(id) {
    if (id === "react") return window.React;
    if (cache[id]) return cache[id].exports;
    var module = { exports: {} };
    cache[id] = module;
    var d = defs[id];
    d.factory(module, module.exports, function (spec) { return load(d.map[spec]); });
    return module.exports;
  }
  window.__require = load;
`;

type Room = { slug: string; name: string; slotCount: number; createdAt: number };

type Opts = {
  refuse?: string;
  /** The list to serve (default: three rooms). */
  rooms?: Room[];
  /** The list is answered only once this resolves. */
  hold?: Promise<void>;
  /** The list request fails at the network. */
  listFails?: boolean;
};

async function open(page: Page, opts: Opts = {}) {
  const rooms: Room[] = opts.rooms ?? [
    { slug: "global-men-crusade", name: "GLOBAL MEN CRUSADE", slotCount: 50, createdAt: 1 },
    { slug: "hslhs", name: "HEALING STREAMS", slotCount: 500, createdAt: 2 },
    { slug: "neoconf", name: "neoconf", slotCount: 20, createdAt: 0 },
  ];
  const deletes: string[] = [];
  await page.route("**/api/video/rooms**", async (route) => {
    const req = route.request();
    if (req.method() === "GET") {
      if (opts.hold) await opts.hold;
      if (opts.listFails) return route.abort("failed");
    }
    if (req.method() === "DELETE") {
      const slug = new URL(req.url()).searchParams.get("slug") ?? "";
      deletes.push(slug);
      if (opts.refuse) return route.fulfill({ status: 409, json: { ok: false, error: opts.refuse } });
      rooms.splice(rooms.findIndex((r) => r.slug === slug), 1);
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ json: { ok: true, rooms } });
  });
  await page.route("http://rooms.test/video/rooms", (r) =>
    r.fulfill({ contentType: "text/html", body: '<!doctype html><html><body><div id="app"></div></body></html>' }),
  );
  await page.goto("http://rooms.test/video/rooms");
  await page.addScriptTag({ path: umd("react", "react.production.min.js") });
  await page.addScriptTag({ path: umd("react-dom", "react-dom.production.min.js") });
  await page.addScriptTag({ content: LOADER });
  await page.addScriptTag({ content: bundle("src/components/video/RoomsList.tsx") });
  await page.evaluate(() => {
    const w = window as unknown as {
      React: { createElement: (c: unknown) => unknown };
      ReactDOM: { render: (el: unknown, node: Element | null) => void };
      __require: (id: string) => { default: unknown };
    };
    const RoomsList = w.__require("src/components/video/RoomsList.tsx").default;
    w.ReactDOM.render(w.React.createElement(RoomsList), document.getElementById("app"));
  });
  if (!opts.rooms && !opts.hold && !opts.listFails) {
    await expect(page.getByRole("heading", { name: "HEALING STREAMS" })).toBeVisible();
  }
  return deletes;
}

test("while the list loads it says Loading, never No rooms yet", async ({ page }) => {
  let release = () => {};
  const hold = new Promise<void>((r) => (release = r));
  await open(page, { hold });
  await expect(page.getByRole("status")).toHaveText("Loading rooms…");
  await expect(page.getByText("No rooms yet")).toHaveCount(0);
  release();
  await expect(page.getByRole("heading", { name: "HEALING STREAMS" })).toBeVisible();
  await expect(page.getByText("Loading rooms…")).toHaveCount(0);
});

test("an empty list says No rooms yet", async ({ page }) => {
  await open(page, { rooms: [] });
  await expect(page.getByText("No rooms yet. Create one to host an event.")).toBeVisible();
  await expect(page.getByText("Loading rooms…")).toHaveCount(0);
});

test("a list that can't load says so, not No rooms yet", async ({ page }) => {
  await open(page, { listFails: true });
  await expect(page.getByText("Could not load the rooms. Refresh the page to try again.")).toBeVisible();
  await expect(page.getByText("No rooms yet")).toHaveCount(0);
  await expect(page.getByText("Loading rooms…")).toHaveCount(0);
});

test("every room but the default has a Delete button", async ({ page }) => {
  await open(page);
  await expect(page.getByRole("button", { name: "Delete GLOBAL MEN CRUSADE" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Delete HEALING STREAMS" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "neoconf" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Delete neoconf" })).toHaveCount(0);
});

test("Cancel sends nothing; OK deletes the room and it leaves the list", async ({ page }) => {
  const deletes = await open(page);
  const asked: string[] = [];
  let answer = false;
  page.on("dialog", (d) => {
    asked.push(d.message());
    void (answer ? d.accept() : d.dismiss());
  });

  await page.getByRole("button", { name: "Delete GLOBAL MEN CRUSADE" }).click();
  await expect.poll(() => asked.length).toBe(1);
  expect(asked[0]).toContain('Delete "GLOBAL MEN CRUSADE" (/global-men-crusade)?');
  expect(asked[0]).toContain("can't be undone");
  expect(deletes).toEqual([]);
  await expect(page.getByRole("heading", { name: "GLOBAL MEN CRUSADE" })).toBeVisible();

  answer = true;
  await page.getByRole("button", { name: "Delete GLOBAL MEN CRUSADE" }).click();
  await expect(page.getByRole("heading", { name: "GLOBAL MEN CRUSADE" })).toHaveCount(0);
  expect(deletes).toEqual(["global-men-crusade"]);
  await expect(page.getByRole("heading", { name: "HEALING STREAMS" })).toBeVisible();
});

test("a refusal is shown and the room stays", async ({ page }) => {
  const deletes = await open(page, { refuse: "The default room can't be deleted." });
  page.on("dialog", (d) => void d.accept());
  await page.getByRole("button", { name: "Delete HEALING STREAMS" }).click();
  await expect(page.getByText("The default room can't be deleted.")).toBeVisible();
  expect(deletes).toEqual(["hslhs"]);
  await expect(page.getByRole("heading", { name: "HEALING STREAMS" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Delete HEALING STREAMS" })).toBeEnabled();
});
