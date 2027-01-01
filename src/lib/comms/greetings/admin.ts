// src/lib/comms/greetings/admin.ts
//
// The admin API of one greeting campaign: /api/admin/comms/christmas and
// /api/admin/comms/new-year are both this.
//
// GET   everything the admin page shows; ?list=failed|unknown&channel=…;
//       ?report=csv, the whole result by account id
// POST  { action, … }
//   dryRun { restart }   count who would get one; repeat until finishedAt   notifications:send
//   pause | cancel                                                           notifications:send
//   work                 send the next slice while the page is open          notifications:send
//   config | test | testSelf | confirm | resume | retry   the platform owner, with a fresh code
//
// Nothing is queued or sent before "confirm". Actions are audited without
// addresses, names or links.

import { NextResponse } from "next/server";
import { actorOf, requireAdmin } from "@/lib/admin/context";
import { recordAdminAction } from "@/lib/admin/audit";
import { fail, readJson, str } from "@/lib/admin/http";
import { CARD_CHANNELS, namedAccounts, type CardChannel, type ConfirmError, type GreetingEngine } from "@/lib/comms/greetings/engine";

const NO_STORE = { headers: { "cache-control": "no-store" } };
const channel = (v: unknown): CardChannel | null => (CARD_CHANNELS.includes(v as CardChannel) ? (v as CardChannel) : null);
const OWNER_ONLY = new Set(["config", "test", "testSelf", "confirm", "resume", "retry"]);

const WHY_NOT: Record<ConfirmError, string> = {
  wrong_words: "Type the confirmation words exactly.",
  no_channel: "Pick email, KingsChat or both.",
  dry_run_needed: "Run the count again: a finished one from the last hour is needed.",
  totals_changed: "The totals have changed. Look at them again before confirming.",
  not_ready: "Something still has to be set up.",
  busy: "Another change is being saved. Try again in a moment.",
  too_late: "The delivery window is over in Lagos.",
  too_early: "The day has not started in Lagos. Schedule it instead.",
  past: "That time has passed.",
  outside_day: "Choose a time inside the delivery window, in Lagos.",
  bad_end: "That last day cannot be used.",
};

export function greetingRoutes(engine: GreetingEngine, o: { audit: string; targetId: string; label: string; why?: Partial<Record<ConfirmError, string>> }) {
  const WHY = { ...WHY_NOT, ...o.why };


  async function GET(req: Request) {
    const g = await requireAdmin(req, "notifications:send");
    if (!g.ok) return g.response;
    const sp = new URL(req.url).searchParams;
    const ch = channel(sp.get("channel"));
    const list = sp.get("list");
    if (ch && (list === "failed" || list === "unknown")) return NextResponse.json({ rows: await engine.listRows(ch, list) }, NO_STORE);
    if (sp.get("report") === "csv") return report(req, g.ctx);
    const view = await engine.overview();
    const s = await engine.samples().catch(() => null); // the missing artwork is named in `missing`
    return NextResponse.json({ ...view, isOwner: g.ctx.isOwner, accounts: await namedAccounts(view.config), sample: s && { subject: s.subject, text: s.text, html: s.html, contentId: s.contentId, kingschat: s.kingschat } }, NO_STORE);
  }

  async function POST(req: Request) {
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
      recordAdminAction(actor, req, { action: `comms.${o.audit}.${what}`, targetType: "campaign", targetId: o.targetId, targetLabel: o.label, after });

    switch (action) {
      case "dryRun": {
        const d = await engine.dryRun(body.restart === true);
        if (!d) return fail("busy", "The count is already running.", 409);
        if (d.finishedAt) await audit("dry_run", { accounts: d.accounts, eligible: d.eligible });
        return NextResponse.json({ dryRun: d });
      }
      case "work":
        return NextResponse.json({ work: await engine.run(40_000) });
      case "pause":
      case "cancel":
      case "resume": {
        const c = await engine.controlCampaign(action);
        if (!c) return fail("not_running", "There is nothing to change, or another change is being saved.", 409);
        await audit(action, { status: c.status });
        return NextResponse.json({ ok: true });
      }
      case "config": {
        const r = await engine.saveConfig({ kcSender: body.kcSender, testers: body.testers, excluded: body.excluded });
        if ("error" in r) return fail("invalid_config", r.error);
        await audit("config", { kcSender: r.config.kcSender, testers: r.config.testers.length, excluded: r.config.excluded.length });
        return NextResponse.json({ ok: true });
      }
      case "test": {
        const ch = channel(body.channel);
        if (!ch || typeof body.uid !== "string") return fail("invalid_test", "Choose a test account and a channel.");
        const r = await engine.sendTest(body.uid, ch);
        await audit("test", { channel: ch, account: body.uid, result: "error" in r ? r.error : r.outcome.kind });
        if ("error" in r) return fail("test_refused", `Not sent: ${r.error}.`, 409);
        return NextResponse.json(r);
      }
      case "testSelf": {
        // The owner's own account and nobody else's, whatever the body says.
        const wanted = body.channel === "both" ? [...CARD_CHANNELS] : [channel(body.channel)];
        const results: Record<string, string> = {};
        for (const ch of wanted) {
          if (!ch) return fail("invalid_test", "Choose email, KingsChat or both.");
          const r = await engine.sendTest(actor.userId, ch, { self: true });
          results[ch] = "error" in r ? r.error : r.outcome.kind + ("reason" in r.outcome ? ` (${r.outcome.reason})` : "");
          await audit("test", { channel: ch, account: actor.userId, result: "error" in r ? r.error : r.outcome.kind });
        }
        return NextResponse.json({ results });
      }
      case "retry": {
        const ch = channel(body.channel);
        if (!ch) return fail("invalid_channel", "Choose a channel.");
        const n = await engine.retryFailed(ch);
        if (n === null) return fail("busy", "This channel is sending. Try again in a minute.", 409);
        await audit("retry", { channel: ch, requeued: n });
        return NextResponse.json({ requeued: n });
      }
      case "confirm": {
        const c = (body.channels ?? {}) as Record<string, unknown>;
        const t = (body.totals ?? {}) as Record<string, unknown>;
        const at = body.at === null ? null : typeof body.at === "number" ? body.at : NaN;
        const r = await engine.confirmCampaign(
          { channels: { email: c.email === true, kingschat: c.kingschat === true }, at, endsAt: body.endsAt == null ? null : Number(body.endsAt), words: String(body.words ?? ""), dryRunId: String(body.dryRunId ?? ""), totals: { email: Number(t.email), kingschat: Number(t.kingschat) } },
          actor.userId,
        );
        if ("error" in r) return fail(r.error, WHY[r.error] + (r.missing ? ` Missing: ${r.missing.join("; ")}.` : ""), 409, r.missing ? { missing: r.missing } : undefined);
        await audit("confirm", { channels: r.campaign.channels, startsAt: r.campaign.startsAt, endsAt: r.campaign.endsAt ?? null, totals: body.totals });
        return NextResponse.json({ ok: true, campaign: r.campaign });
      }
      default:
        return fail("unknown_action", "Unknown action.");
    }
  }

  /** Results by account id, with the totals first. No names, addresses or links. */
  async function report(req: Request, ctx: Parameters<typeof actorOf>[0]) {
    const [view, rows] = await Promise.all([engine.overview(), engine.report()]);
    const cell = (v: unknown) => {
      const s = String(v ?? "");
      return `"${(/^[=+@-]/.test(s) ? "'" + s : s).replace(/"/g, '""')}"`;
    };
    const time = (ts: number | null | undefined) => (ts ? new Date(ts).toISOString() : "");
    const total = CARD_CHANNELS.flatMap((ch) => {
      const { skipped, ...n } = view.counts[ch];
      return [...Object.entries(n), ...Object.entries(skipped).map(([why, x]) => [`skipped: ${why}`, x] as const)].map(([what, x]) => ["total", ch, what, x]);
    });
    const lines = [
      ["campaign", o.targetId], ["status", view.phase], ["confirmed", time(view.campaign?.confirmedAt)], ["starts", time(view.campaign?.startsAt)], ["ends", time(view.endsAt)],
      ["accounts counted", view.dryRun?.accounts ?? ""], ["delivered (email)", view.reports.delivered], ["bounced (email)", view.reports.bounced], ["complained (email)", view.reports.complained],
      ...total, [], ["account", "channel", "status", "reason", "delivery report", "tries", "last change"],
      ...rows.map((r) => [r.uid, r.channel, r.status, r.reason, r.delivery, r.tries, time(r.at)]),
    ];
    await recordAdminAction(actorOf(ctx), req, { action: `comms.${o.audit}.report`, targetType: "campaign", targetId: o.targetId, targetLabel: o.label, after: { rows: rows.length } });
    return new Response("\ufeff" + lines.map((l) => l.map(cell).join(",")).join("\r\n"), {
      headers: { "content-type": "text/csv; charset=utf-8", "cache-control": "no-store", "content-disposition": `attachment; filename="${o.targetId}-report.csv"` },
    });
  }

  /** POST { name? }: a sample card. The name is in the body, not the address. Nothing is stored. */
  async function sample(req: Request) {
    const g = await requireAdmin(req, "notifications:send");
    if (!g.ok) return g.response;
    const body = (await req.json().catch(() => ({}))) as { name?: unknown };
    try {
      const { jpeg } = await engine.samples(str(body.name, 80) || undefined);
      return new Response(new Uint8Array(jpeg), { headers: { "content-type": "image/jpeg", "cache-control": "no-store" } });
    } catch (e) {
      if (e instanceof Error && e.name === "CardRenderError") return fail("cannot_draw", "This name has characters the card cannot draw, so its card would wait for review.", 422);
      return fail("cannot_draw", "That name cannot be used on a card.", 422);
    }
  }

  return { GET, POST, sample };
}
