// /api/admin/comms/christmas — the Christmas cards (src/lib/comms/christmas).
//
// GET   everything the admin page shows; ?list=failed|unknown&channel=…
// POST  { action, … }
//   dryRun { restart }   count who would get one; repeat until finishedAt   notifications:send
//   pause | cancel                                                           notifications:send
//   work                 send the next slice while the page is open          notifications:send
//   config | test | confirm | resume | retry       the platform owner, with a fresh code
//
// Nothing is queued or sent before "confirm". Actions are audited without
// addresses, names or links.

import { NextResponse } from "next/server";
import { actorOf, requireAdmin } from "@/lib/admin/context";
import { recordAdminAction } from "@/lib/admin/audit";
import { fail, readJson } from "@/lib/admin/http";
import {
  CARD_CHANNELS, confirmCampaign, controlCampaign, dryRun, listRows, namedAccounts, overview, retryFailed, runChristmas, samples, saveConfig, sendTest,
  type CardChannel, type ConfirmError,
} from "@/lib/comms/christmas/campaign";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const NO_STORE = { headers: { "cache-control": "no-store" } };
const channel = (v: unknown): CardChannel | null => (CARD_CHANNELS.includes(v as CardChannel) ? (v as CardChannel) : null);
const OWNER_ONLY = new Set(["config", "test", "confirm", "resume", "retry"]);

const WHY: Record<ConfirmError, string> = {
  wrong_words: "Type the confirmation words exactly.",
  no_channel: "Pick email, KingsChat or both.",
  dry_run_needed: "Run the count again: a finished one from the last hour is needed.",
  totals_changed: "The totals have changed. Look at them again before confirming.",
  not_ready: "Something still has to be set up.",
  busy: "Another change is being saved. Try again in a moment.",
  too_late: "Christmas Day is over in Lagos, so nothing can be sent.",
  too_early: "Christmas Day has not started in Lagos. Schedule it instead.",
  past: "That time has passed.",
  outside_day: "Choose a time on 25 December 2026 in Lagos.",
};

export async function GET(req: Request) {
  const g = await requireAdmin(req, "notifications:send");
  if (!g.ok) return g.response;
  const sp = new URL(req.url).searchParams;
  const ch = channel(sp.get("channel"));
  const list = sp.get("list");
  if (ch && (list === "failed" || list === "unknown")) return NextResponse.json({ rows: await listRows(ch, list) }, NO_STORE);
  const o = await overview();
  const s = await samples();
  return NextResponse.json({ ...o, isOwner: g.ctx.isOwner, accounts: await namedAccounts(o.config), sample: { subject: s.subject, text: s.text, kingschat: s.kingschat } }, NO_STORE);
}

export async function POST(req: Request) {
  const first = await requireAdmin(req, "notifications:send");
  if (!first.ok) return first.response;
  const body = await readJson(req);
  const action = String(body?.action ?? "");
  if (!body) return fail("invalid_body", "Send the action as JSON.");
  let g = first;
  if (OWNER_ONLY.has(action)) {
    if (!first.ctx.isOwner) return fail("owner_only", "Only the platform owner can do this.", 403);
    const again = await requireAdmin(req, "notifications:send", { stepUp: true });
    if (!again.ok) return again.response;
    g = again;
  }
  const actor = actorOf(g.ctx);
  const audit = (what: string, after: Record<string, unknown>) =>
    recordAdminAction(actor, req, { action: `comms.christmas.${what}`, targetType: "campaign", targetId: "christmas-2026", targetLabel: "Christmas cards 2026", after });

  switch (action) {
    case "dryRun": {
      const d = await dryRun(body.restart === true);
      if (!d) return fail("busy", "The count is already running.", 409);
      if (d.finishedAt) await audit("dry_run", { accounts: d.accounts, eligible: d.eligible });
      return NextResponse.json({ dryRun: d });
    }
    case "work":
      return NextResponse.json({ work: await runChristmas(40_000) });
    case "pause":
    case "cancel":
    case "resume": {
      const c = await controlCampaign(action);
      if (!c) return fail("not_running", "There is nothing to change, or another change is being saved.", 409);
      await audit(action, { status: c.status });
      return NextResponse.json({ ok: true });
    }
    case "config": {
      const r = await saveConfig({ kcSender: body.kcSender, testers: body.testers, excluded: body.excluded });
      if ("error" in r) return fail("invalid_config", r.error);
      await audit("config", { kcSender: r.config.kcSender, testers: r.config.testers.length, excluded: r.config.excluded.length });
      return NextResponse.json({ ok: true });
    }
    case "test": {
      const ch = channel(body.channel);
      if (!ch || typeof body.uid !== "string") return fail("invalid_test", "Choose a test account and a channel.");
      const r = await sendTest(body.uid, ch);
      await audit("test", { channel: ch, account: body.uid, result: "error" in r ? r.error : r.outcome.kind });
      if ("error" in r) return fail("test_refused", `Not sent: ${r.error}.`, 409);
      return NextResponse.json(r);
    }
    case "retry": {
      const ch = channel(body.channel);
      if (!ch) return fail("invalid_channel", "Choose a channel.");
      const n = await retryFailed(ch);
      if (n === null) return fail("busy", "This channel is sending. Try again in a minute.", 409);
      await audit("retry", { channel: ch, requeued: n });
      return NextResponse.json({ requeued: n });
    }
    case "confirm": {
      const c = (body.channels ?? {}) as Record<string, unknown>;
      const t = (body.totals ?? {}) as Record<string, unknown>;
      const at = body.at === null ? null : typeof body.at === "number" ? body.at : NaN;
      const r = await confirmCampaign(
        { channels: { email: c.email === true, kingschat: c.kingschat === true }, at, words: String(body.words ?? ""), dryRunId: String(body.dryRunId ?? ""), totals: { email: Number(t.email), kingschat: Number(t.kingschat) } },
        actor.userId,
      );
      if ("error" in r) return fail(r.error, WHY[r.error] + (r.missing ? ` Missing: ${r.missing.join("; ")}.` : ""), 409, r.missing ? { missing: r.missing } : undefined);
      await audit("confirm", { channels: r.campaign.channels, startsAt: r.campaign.startsAt, totals: body.totals });
      return NextResponse.json({ ok: true, campaign: r.campaign });
    }
    default:
      return fail("unknown_action", "Unknown action.");
  }
}
