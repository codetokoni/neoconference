import type { Metadata } from "next";
import StudioConsole from "@/components/video/StudioConsole";
import { roomLink, SIMULCAST_MAIN } from "@/lib/simulcast";
import { BRAND } from "@/lib/brand";
import { isStudioKey } from "@/lib/studioKey";
import { isVideoRoomAdmin } from "@/lib/videoAdmin";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: `Studio — ${BRAND.name}`,
  robots: { index: false, follow: false },
};

// No account needed: the Studio URL is handed out per event to whoever
// pushes the programme feed or runs a booth, and a Clerk account was too
// much friction for guest broadcasters. The link carries the room's secret
// key (`&key=`, see studioKey.ts), copied from the admin hub; a signed-in
// video admin gets in without it. Without either, the page says so and
// shows no Go live button.
export default async function VideoStudioPage({
  searchParams,
}: {
  searchParams?: { room?: string; key?: string };
}) {
  const room = (searchParams?.room ?? SIMULCAST_MAIN).replace(/[^a-zA-Z0-9._-]/g, "");
  const allowed = isStudioKey(room, searchParams?.key) || (await isVideoRoomAdmin().catch(() => false));

  if (!allowed) {
    return (
      <main className="mx-auto flex w-full max-w-xl flex-col gap-4 px-4 py-16 sm:px-6">
        <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-white/45">
          Studio · {room}
        </span>
        <h1 className="text-2xl font-bold tracking-tight text-white">This is the broadcaster&apos;s page</h1>
        <p className="text-sm text-white/65">
          {searchParams?.key
            ? "That Studio key is not right for this event. Ask the organiser for the Studio link again."
            : "It needs the Studio link with its key, from the event organiser."}
        </p>
        <p className="text-sm text-white/65">
          Joining the event as a participant? Use{" "}
          <a className="text-emerald-300 underline" href={`/video/join${roomLink(room)}`}>
            the join page
          </a>{" "}
          and the code on your invitation. Watching? Use{" "}
          <a className="text-emerald-300 underline" href={`/video/dashboard${roomLink(room)}`}>
            the live page
          </a>
          .
        </p>
      </main>
    );
  }

  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6">
      <header className="flex flex-col gap-1">
        <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-white/45">
          Studio · {room}
        </span>
        <h1 className="text-2xl font-bold tracking-tight text-white sm:text-3xl">Push the feed</h1>
        <p className="max-w-[64ch] text-sm text-white/60">
          Publish the programme from a camera or a shared screen, or run an interpreter booth from
          this machine. Everything lands on the same track group the watch page is already playing.
        </p>
      </header>

      <StudioConsole room={room} />
    </main>
  );
}
