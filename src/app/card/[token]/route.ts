// /card/<token> — a person's Christmas or New Year card, by its secret link
// (src/lib/comms/greetings/cards.ts). A route handler rather than a page, so
// it carries none of the site's layout, scripts or analytics. Wrong, expired
// and withdrawn links all get the same answer. Opening it records nothing.

import { BRAND } from "@/lib/brand";
import { CARD_HEADERS, CARD_PAGE_CSP, cardPageHtml } from "@/lib/comms/christmas/core";
import { findCard } from "@/lib/comms/greetings/all";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: { token: string } }) {
  const card = await findCard(params.token);
  const html = card ? card.page(`/card/${params.token}/image`) : cardPageHtml({ app: BRAND.name, gone: true });
  return new Response(html, {
    status: card ? 200 : 404,
    headers: { ...CARD_HEADERS, "content-type": "text/html; charset=utf-8", "content-security-policy": CARD_PAGE_CSP },
  });
}
