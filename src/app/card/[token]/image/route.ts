// /card/<token>/image — the card's picture; ?download=1 saves it as a file.

import { CARD_HEADERS } from "@/lib/comms/christmas/core";
import { openCard } from "@/lib/comms/christmas/cards";
import { getObjectBytes } from "@/lib/r2";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const gone = (status: number) => new Response("This card is not available.", { status, headers: { ...CARD_HEADERS, "content-type": "text/plain; charset=utf-8" } });

export async function GET(req: Request, { params }: { params: { token: string } }) {
  const card = await openCard(params.token);
  if (!card) return gone(404);
  let bytes: Uint8Array;
  try {
    bytes = await getObjectBytes(card.obj);
  } catch {
    // Not logged with the address: the token in it opens the card.
    console.warn("[christmas] a card picture could not be read");
    return gone(503);
  }
  const save = new URL(req.url).searchParams.get("download") === "1";
  return new Response(Buffer.from(bytes), {
    headers: {
      ...CARD_HEADERS,
      "content-type": "image/jpeg",
      "content-length": String(bytes.byteLength),
      "content-disposition": `${save ? "attachment" : "inline"}; filename="christmas-card.jpg"`,
    },
  });
}
