// /card/<token> — a person's Christmas card, by its secret link
// (src/lib/comms/christmas/cards.ts). A route handler rather than a page, so
// it carries none of the site's layout, scripts or analytics. Wrong, expired
// and withdrawn links all get the same answer. Opening it records nothing.

import { BRAND } from "@/lib/brand";
import { CARD_HEADERS, CARD_PAGE_CSP, cardPageHtml } from "@/lib/comms/christmas/core";
import { openCard } from "@/lib/comms/christmas/cards";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: { token: string } }) {
  const card = await openCard(params.token);
  const html = cardPageHtml(card ? { app: BRAND.name, alt: card.alt, imagePath: `/card/${params.token}/image` } : { app: BRAND.name, gone: true });
  return new Response(html, {
    status: card ? 200 : 404,
    headers: { ...CARD_HEADERS, "content-type": "text/html; charset=utf-8", "content-security-policy": CARD_PAGE_CSP },
  });
}
