import { startRoomBench } from "./roomBench";

/**
 * Not a check: the site's own meeting room on this computer, with your own
 * camera and screen, on the LiveKit server roomBench.ts says how to start.
 * No account, and nothing of the live site is reached. Stop it with Ctrl+C.
 *   npx tsx tests/unit/room-try.manual.ts [port, 4300]
 */
(async () => {
  const bench = await startRoomBench({ port: Number(process.argv[2] ?? 4300) });
  const people = { presenter: "Paul Presenter", viewer: "Vera Viewer" };
  for (const [id, name] of Object.entries(people)) {
    bench.people.set(id, { name, role: id === "presenter" ? "host" : "participant" });
    console.log(`${id}: ${bench.url}/room/try-it?who=${id}&name=${encodeURIComponent(name)}&real=1`);
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
