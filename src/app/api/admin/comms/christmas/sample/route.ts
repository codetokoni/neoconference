// /api/admin/comms/christmas/sample — POST { name? }: a sample card. The name
// is in the body, not the address (notifications:send). Nothing is stored.

import { requireAdmin } from "@/lib/admin/context";
import { fail, str } from "@/lib/admin/http";
import { samples } from "@/lib/comms/christmas/campaign";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const g = await requireAdmin(req, "notifications:send");
  if (!g.ok) return g.response;
  const body = (await req.json().catch(() => ({}))) as { name?: unknown };
  try {
    const { jpeg } = await samples(str(body.name, 80) || undefined);
    return new Response(new Uint8Array(jpeg), { headers: { "content-type": "image/jpeg", "cache-control": "no-store" } });
  } catch (e) {
    if (e instanceof Error && e.name === "CardRenderError") return fail("cannot_draw", "This name has characters the card cannot draw, so its card would wait for review.", 422);
    return fail("cannot_draw", "That name cannot be used on a card.", 422);
  }
}
