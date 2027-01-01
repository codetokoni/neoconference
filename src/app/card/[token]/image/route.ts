// /card/<token>/image — the card's picture; ?download=1 saves it as a file.

import { CARD_HEADERS } from "@/lib/comms/christmas/core";
import { findCard } from "@/lib/comms/greetings/all";
import { getObjectBytes } from "@/lib/r2";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const gone = (status: number) => new Response("This card is not available.", { status, headers: { ...CARD_HEADERS, "content-type": "text/plain; charset=utf-8" } });

export async function GET(req: Request, { params }: { params: { token: string } }) {
  const found = await findCard(params.token);
  if (!found) return gone(404);
  let bytes: Uint8Array;
  try {
    bytes = await getObjectBytes(found.card.obj);
  } catch {
    // Not logged with the address: the token in it opens the card.
    console.warn("[comms] a card picture could not be read");
    return gone(503);
  }
  const save = new URL(req.url).searchParams.get("download") === "1";
  return new Response(Buffer.from(bytes), {
    headers: {
      ...CARD_HEADERS,
      "content-type": "image/jpeg",
      "content-length": String(bytes.byteLength),
      "content-disposition": `${save ? "attachment" : "inline"}; filename="${found.file}"`,
    },
  });
}
