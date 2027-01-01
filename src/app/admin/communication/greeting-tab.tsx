"use client";

// Communication → Christmas cards and New Year 2027: what will be sent and to
// how many, what is still missing, tests, and the owner's confirmation. While
// cards are going out this page also sends them (with the scheduler), so
// leaving it open is faster. See src/lib/comms/greetings/engine.ts.

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { errorText, fmtNumber, fmtTime, useAdmin } from "../AdminApi";
import { Badge, Confirm, EmptyLine, Labeled, LoadState, Notice, Panel, StatTile, TableWrap, btn, field } from "../ui";

type Ch = "email" | "kingschat";
type Tally = Record<string, number>;
type Counts = { queued: number; sending: number; accepted: number; failed: number; unknown: number; cancelled: number; expired: number; skipped: Tally };
type DryRun = {
  id: string;
  finishedAt: number | null;
  accounts: number;
  people: number;
  unreachable?: number;
  eligible: Record<Ch, number>;
  skipped: Record<Ch, Tally>;
  fallbackNames: number;
  namesNeedingReview: number;
};
type View = {
  phase: "draft" | "scheduled" | "sending" | "paused" | "cancelled" | "done" | "expired";
  campaign: { channels: Record<Ch, boolean>; startsAt: number; confirmedAt: number } | null;
  config: { kcSender: string | null; kcTestedAt: number | null; testers: string[]; excluded: string[] };
  accounts: Record<string, string>;
  dryRun: DryRun | null;
  dryRunValid: boolean;
  plan: { done: boolean; read: number };
  counts: Record<Ch, Counts>;
  reports: { delivered: number; bounced: number; complained: number };
  blocked: Record<Ch, string | null>;
  missing: Record<Ch, string[]>;
  warnings: string[];
  environment: string;
  window: { start: number; end: number };
  endsAt: number;
  latestEnd: number;
  artwork: { revision: string; approved: boolean } | null;
  now: number;
  perHour: Record<Ch, number>;
  from: string | null;
  isOwner: boolean;
  sample: { subject: string; text: string; html: string; contentId: string; kingschat: string } | null;
};
type Msg = { kind: "ok" | "err"; text: string };

type Ui = {
  api: string;
  title: string;
  /** What the owner types, given how many messages that is. */
  words: (messages: number) => string;
  intro: string;
  /** The day, as the schedule form names it. */
  day: string;
  over: string;
  /** Days the owner may keep sending, as [end in ms, label]. One: only the day itself. */
  lastDays: Array<{ end: number; label: string }>;
  width: number;
  height: number;
  file: string;
  approvedArtwork?: string;
};
const LAGOS = 60 * 60_000;

const CHRISTMAS: Ui = {
  api: "/api/admin/comms/christmas",
  title: "Christmas cards 2026",
  words: () => "SEND CHRISTMAS CARDS",
  intro: "Everyone with an account gets one card with their name on it, by email and by KingsChat. Cards only go out on 25 December, Lagos time; anything not sent by midnight there is dropped.",
  day: "25 December",
  over: "Christmas Day is over in Lagos.",
  lastDays: [],
  width: 1200,
  height: 1350,
  file: "Christmas_2026_sample.jpg",
};
const NEW_YEAR: Ui = {
  api: "/api/admin/comms/new-year",
  title: "New Year 2027 cards",
  words: (n) => `SEND ${n}`,
  intro: "Everyone with an account gets one card with their name on it, by email and by KingsChat. Sending starts on 1 January, Lagos time. Anything not sent by the last day you choose is dropped.",
  day: "1 January",
  over: "1 January is over in Lagos. To send now, choose a later last day.",
  lastDays: Array.from({ length: 14 }, (_, i) => ({ end: Date.UTC(2027, 0, 1 + i, 23), label: `${1 + i} January 2027` })),
  width: 1122,
  height: 1550,
  file: "NeoLinguaMeet_New_Year_2027_sample.jpg",
  approvedArtwork: "personalized-v3",
};
const UiCtx = createContext<Ui>(CHRISTMAS);
const useUi = () => useContext(UiCtx);
export const ChristmasTab = () => <UiCtx.Provider value={CHRISTMAS}><GreetingTab /></UiCtx.Provider>;
export const NewYearTab = () => <UiCtx.Provider value={NEW_YEAR}><GreetingTab /></UiCtx.Provider>;
const CHANNELS: Ch[] = ["email", "kingschat"];
const LABEL: Record<Ch, string> = { email: "Email", kingschat: "KingsChat" };
const PHASE = { draft: "Draft", scheduled: "Scheduled", sending: "Sending", paused: "Paused", cancelled: "Cancelled", done: "Finished", expired: "Day over" };
const TONE = { draft: "zinc", scheduled: "cyan", sending: "cyan", paused: "amber", cancelled: "red", done: "green", expired: "amber" } as const;
const REASON: Record<string, string> = {
  suspended: "Suspended account",
  deleted: "Deleted account",
  test_account: "Test account",
  excluded: "On your exclusion list",
  opted_out: "Turned greetings off",
  suppressed: "Address bounced before",
  no_email: "No email address",
  email_not_verified: "Email not verified",
  placeholder_email: "No real address (KingsChat sign-up)",
  kc_not_linked: "KingsChat not linked",
  is_sender: "The sending account itself",
  duplicate_contact: "Same contact as another account",
  name_needs_review: "Name the card cannot draw",
};
const NEED: Record<string, string> = {
  artwork_not_approved: "Install the approved personalized-v3 artwork. Until then only previews and tests work",
  artwork_unreadable: "The card artwork is missing or damaged on the server",
  not_production: "This is not the live site, so only tests can be sent here",
  kc_sender_not_chosen: "Choose the KingsChat account that sends the cards",
  kc_sender_not_connected: "The sending account must sign in with KingsChat again",
  kc_sender_not_tested: "Send one KingsChat test that KingsChat accepts",
};
const STOPPED: Record<string, string> = {
  sender_not_linked: "the sending account is no longer connected to KingsChat",
  refresh_failed: "KingsChat did not renew the sending account's sign-in",
  http_401: "the provider refused the sign-in",
  http_403: "the provider refused permission",
};
const say = (map: Record<string, string>, key: string) => map[key] ?? key.replace(/_/g, " ");
const total = (t: Tally) => Object.values(t).reduce((a, b) => a + b, 0);

/** "2027-01-01T15:30" typed as Lagos time (UTC+1). */
const lagosTime = (v: string) => {
  const at = Date.parse(`${v}:00+01:00`);
  return Number.isFinite(at) ? at : null;
};
/** A time as the schedule field takes it, in Lagos. */
const lagosField = (ts: number) => new Date(ts + LAGOS).toISOString().slice(0, 16);
const howLong = (messages: number, perHour: number) => {
  const m = Math.ceil((messages / perHour) * 60);
  return m < 90 ? `about ${m} min` : m < 48 * 60 ? `about ${(m / 60).toFixed(1)} hours` : `about ${(m / 1440).toFixed(1)} days`;
};
const inLagos = (ts: number) => new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", dateStyle: "medium", timeStyle: "short" }).format(ts);

function GreetingTab() {
  const ui = useUi();
  const API = ui.api;
  const { adminFetch, adminDownload } = useAdmin();
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<Msg | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await adminFetch<View>(API);
    if (!r.ok) return setError(errorText(r));
    setError(null);
    setView(r.data);
  }, [adminFetch, API]);
  useEffect(() => {
    load();
  }, [load]);

  /** One action, its message, and the page as it is afterwards. */
  const act = useCallback(
    async (name: string, body: Record<string, unknown>, ok: string | ((d: Record<string, unknown>) => Msg)) => {
      setBusy(name);
      setMsg(null);
      const r = await adminFetch(API, { method: "POST", json: body });
      setMsg(r.ok ? (typeof ok === "string" ? { kind: "ok", text: ok } : ok(r.data)) : { kind: "err", text: errorText(r) });
      await load();
      setBusy(null);
      return r.ok;
    },
    [adminFetch, load, API],
  );

  // While cards are due, keep sending from here, one slice after another.
  const phase = view?.phase;
  useEffect(() => {
    if (phase !== "sending" && phase !== "scheduled" && phase !== "cancelled") return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const loop = async () => {
      await adminFetch(API, { method: "POST", json: { action: "work" } });
      if (stop) return;
      await load();
      if (!stop) timer = setTimeout(loop, phase === "sending" ? 1_000 : 15_000);
    };
    timer = setTimeout(loop, 500);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [phase, adminFetch, load, API]);

  const count = async () => {
    setBusy("dryRun");
    setMsg(null);
    for (let restart = true; ; restart = false) {
      const r = await adminFetch<{ dryRun: DryRun }>(API, { method: "POST", json: { action: "dryRun", restart } });
      if (!r.ok) {
        setMsg({ kind: "err", text: errorText(r) });
        break;
      }
      setView((v) => (v ? { ...v, dryRun: r.data.dryRun } : v));
      if (r.data.dryRun.finishedAt) break;
    }
    await load();
    setBusy(null);
  };

  return (
    <LoadState data={view} error={error} onRetry={load}>
      {(v) => (
        <div className="space-y-4">
          {msg && (
            <Notice kind={msg.kind} onClose={() => setMsg(null)}>
              {msg.text}
            </Notice>
          )}
          <Panel>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-white">{ui.title}</h2>
              <Badge tone={TONE[v.phase]}>{PHASE[v.phase]}</Badge>
              {v.environment !== "production" && <Badge tone="amber">{v.environment}</Badge>}
            </div>
            <p className="mt-1 text-sm text-zinc-400">
              {ui.intro}
              {v.campaign && v.phase === "scheduled" && ` Starts ${inLagos(v.campaign.startsAt)} in Lagos.`}
              {v.campaign && ui.lastDays.length > 0 && ` Sends until ${inLagos(v.endsAt - 60_000)} in Lagos, with or without this page open.`}
              {v.phase === "draft" && " Nothing is sent until you confirm below."}
            </p>
            {CHANNELS.map((ch) => {
              const why = v.blocked[ch];
              return why ? (
                <p key={ch} role="alert" className="mt-2 text-sm text-amber-300">
                  {LABEL[ch]} has stopped: {say(STOPPED, why)}. Fix it, then resume. Nobody was skipped.
                </p>
              ) : null;
            })}
            {v.campaign && <Controls v={v} busy={busy} act={act} />}
            <button
              type="button"
              disabled={!!busy}
              className={`${btn.ghost} mt-3`}
              onClick={async () => {
                const r = await adminDownload(`${API}?report=csv`);
                if (!r.ok) setMsg({ kind: "err", text: errorText(r) });
              }}
            >
              Download report (CSV)
            </button>
          </Panel>
          {ui.approvedArtwork && !v.artwork?.approved && (
            <Notice kind="err">
              Sending to everyone is off. {v.artwork ? <>The artwork on the server is “{v.artwork.revision}”, not the approved edition.</> : "The artwork could not be read."} Install “{ui.approvedArtwork}” to send. Previews and tests to yourself work now.
            </Notice>
          )}

          {v.campaign && <Progress v={v} busy={busy} act={act} />}
          <Preview v={v} />
          <Count v={v} busy={busy} onRun={count} />
          <Setup v={v} busy={busy} act={act} />
          {v.isOwner ? <Send v={v} busy={busy} act={act} /> : <Notice kind="info">Only the platform owner can send tests and confirm the cards.</Notice>}
        </div>
      )}
    </LoadState>
  );
}

type Act = (name: string, body: Record<string, unknown>, ok: string | ((d: Record<string, unknown>) => Msg)) => Promise<boolean>;
type Part = { v: View; busy: string | null; act: Act };

function Controls({ v, busy, act }: Part) {
  const [ask, setAsk] = useState(false);
  const running = v.phase === "sending" || v.phase === "scheduled";
  const blocked = CHANNELS.some((ch) => v.blocked[ch]);
  if (!running && v.phase !== "paused") return null;
  return (
    <div className="mt-3 flex flex-wrap gap-2">
      {running && (
        <button type="button" disabled={!!busy} className={btn.warn} onClick={() => act("pause", { action: "pause" }, "Paused. Messages already on their way will finish.")}>
          Pause
        </button>
      )}
      {(v.phase === "paused" || blocked) && v.isOwner && (
        <button type="button" disabled={!!busy} className={btn.primary} onClick={() => act("resume", { action: "resume" }, "Resumed.")}>
          Resume
        </button>
      )}
      <button type="button" disabled={!!busy} className={btn.danger} onClick={() => setAsk(true)}>
        Cancel the rest
      </button>
      {ask && (
        <Confirm
          title="Cancel the cards that are left?"
          body="Cards already sent cannot be taken back. Everyone still waiting will not get one."
          confirmLabel="Cancel the rest"
          danger
          onCancel={() => setAsk(false)}
          onConfirm={async () => {
            await act("cancel", { action: "cancel" }, "Cancelled. Nothing more will be sent.");
            setAsk(false);
          }}
        />
      )}
    </div>
  );
}

function Progress({ v, busy, act }: Part) {
  const API = useUi().api;
  const { adminFetch } = useAdmin();
  const [list, setList] = useState<{ ch: Ch; state: "failed" | "unknown"; rows: Array<{ uid: string; reason: string; at: number }> } | null>(null);
  const open = async (ch: Ch, state: "failed" | "unknown") => {
    const r = await adminFetch<{ rows: Array<{ uid: string; reason: string; at: number }> }>(`${API}?list=${state}&channel=${ch}`);
    setList({ ch, state, rows: r.ok ? r.data.rows : [] });
  };
  return (
    <Panel>
      <h3 className="text-sm font-semibold text-white">Progress</h3>
      {!v.plan.done && v.phase !== "cancelled" && v.phase !== "expired" && <p className="mt-1 text-sm text-zinc-400">Still reading accounts: {fmtNumber(v.plan.read)} so far.</p>}
      {CHANNELS.filter((ch) => v.campaign!.channels[ch]).map((ch) => {
        const c = v.counts[ch];
        return (
          <div key={ch} className="mt-3">
            <h4 className="mb-2 text-xs font-medium text-zinc-400">{LABEL[ch]}</h4>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
              <StatTile label="Waiting" value={fmtNumber(c.queued + c.sending)} />
              <StatTile label="Accepted" value={fmtNumber(c.accepted)} hint="taken by the provider" tone="green" />
              <StatTile label="Delivered" value={ch === "email" ? fmtNumber(v.reports.delivered) : "–"} hint={ch === "email" ? `${v.reports.bounced} bounced` : "KingsChat does not say"} />
              <StatTile label="Failed" value={fmtNumber(c.failed)} tone={c.failed ? "red" : undefined} onClick={c.failed ? () => open(ch, "failed") : undefined} />
              <StatTile label="Unknown" value={fmtNumber(c.unknown)} hint="never resent" tone={c.unknown ? "amber" : undefined} onClick={c.unknown ? () => open(ch, "unknown") : undefined} />
              <StatTile label="Not sent to" value={fmtNumber(total(c.skipped))} />
              <StatTile label="Cancelled or expired" value={fmtNumber(c.cancelled + c.expired)} />
            </div>
            {c.failed > 0 && v.isOwner && v.now < v.endsAt && v.phase !== "cancelled" && (
              <button
                type="button"
                disabled={!!busy}
                className={`${btn.ghost} mt-2`}
                onClick={() => act("retry", { action: "retry", channel: ch }, (d) => ({ kind: "ok", text: `${d.requeued} back in the queue. Unknown ones are not included, because they may have arrived.` }))}
              >
                Retry the {c.failed} that failed
              </button>
            )}
          </div>
        );
      })}
      {list && (
        <div className="mt-4">
          <h4 className="mb-2 text-xs font-medium text-zinc-400">
            {LABEL[list.ch]}, {list.state}
          </h4>
          {list.rows.length ? (
            <TableWrap minWidth={420}>
              <thead className="text-left text-xs text-zinc-400">
                <tr>
                  <th className="px-3 py-1.5 font-normal">Account</th>
                  <th className="px-3 py-1.5 font-normal">Reason</th>
                  <th className="px-3 py-1.5 font-normal">When</th>
                </tr>
              </thead>
              <tbody>
                {list.rows.map((r) => (
                  <tr key={r.uid} className="border-t border-white/5">
                    <td className="px-3 py-1.5 font-mono text-xs">{r.uid}</td>
                    <td className="px-3 py-1.5">{r.reason.replace(/_/g, " ")}</td>
                    <td className="px-3 py-1.5">{fmtTime(r.at)}</td>
                  </tr>
                ))}
              </tbody>
            </TableWrap>
          ) : (
            <EmptyLine>Nobody.</EmptyLine>
          )}
        </div>
      )}
    </Panel>
  );
}

/** The sample email exactly as sent, with the picture drawn above standing in for the attached one. */
function emailHtml(v: View, src: string | null, name: string): string {
  if (!v.sample) return "";
  const safe = name.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  return v.sample.html.split(`cid:${v.sample.contentId}`).join(src ?? "").split("Amara").join(safe);
}

function Preview({ v }: { v: View }) {
  const ui = useUi();
  const API = ui.api;
  const [shown, setShown] = useState("Amara");
  const [name, setName] = useState("Amara");
  const [src, setSrc] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const turn = useRef(0);
  const draw = useCallback(async (who: string) => {
    const ask = ++turn.current;
    const res = await fetch(`${API}/sample`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: who }) }).catch(() => null);
    if (ask !== turn.current) return;
    setError(null);
    if (!res?.ok) return setError((await res?.json().catch(() => null))?.message ?? "The card could not be drawn.");
    // A data: address, because the email preview's sandbox cannot open a blob.
    const blob = await res.blob();
    const next = await new Promise<string>((done) => {
      const r = new FileReader();
      r.onload = () => done(String(r.result));
      r.readAsDataURL(blob);
    });
    if (ask !== turn.current) return; // a newer name is being drawn
    setSrc(next);
    setShown(who || "Amara");
  }, [API]);
  // Redrawn a moment after typing stops.
  useEffect(() => {
    const t = setTimeout(() => draw(name.trim()), 350);
    return () => clearTimeout(t);
  }, [name, draw]);
  const put = (s: string) => s.split("Amara").join(shown);
  return (
    <Panel>
      <h3 className="text-sm font-semibold text-white">What people get</h3>
      <div className="mt-3 grid gap-4 md:grid-cols-[minmax(0,280px)_1fr]">
        <div>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {src ? <img src={src} width={ui.width} height={ui.height} alt={`Sample card for ${shown}`} className="h-auto w-full rounded-lg" /> : <p className="text-sm text-zinc-400">Drawing a sample…</p>}
          <Labeled label="Sample name" className="mt-2">
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} className={field} />
          </Labeled>
          {src && (
            <a href={src} download={ui.file} className={`${btn.ghost} mt-2 inline-block`}>
              Download sample card
            </a>
          )}
          {error && (
            <p role="alert" className="mt-2 text-sm text-red-300">
              {error}
            </p>
          )}
        </div>
        <div className="min-w-0 space-y-4 text-sm">
          <div>
            <h4 className="text-xs font-medium text-zinc-400">Email, with the card in the message</h4>
            <p className="mt-1 text-zinc-300">From: {v.from ?? "not set up"}</p>
            {v.sample && (
              <>
                <p className="text-white">{put(v.sample.subject)}</p>
                <iframe title="Email preview" sandbox="" srcDoc={emailHtml(v, src, shown)} className="mt-2 h-[560px] w-full rounded-lg bg-white" />
                <details className="mt-2">
                  <summary className="cursor-pointer text-xs text-zinc-400">Plain-text version</summary>
                  <pre className="mt-1 whitespace-pre-wrap break-words font-sans text-zinc-300">{put(v.sample.text)}</pre>
                </details>
              </>
            )}
          </div>
          <div>
            <h4 className="text-xs font-medium text-zinc-400">KingsChat, with a private link to the card</h4>
            <pre className="mt-1 whitespace-pre-wrap break-words font-sans text-zinc-300">{v.sample ? put(v.sample.kingschat) : ""}</pre>
          </div>
        </div>
      </div>
    </Panel>
  );
}

function Count({ v, busy, onRun }: { v: View; busy: string | null; onRun: () => void }) {
  const d = v.dryRun;
  const reasons = d ? [...new Set([...Object.keys(d.skipped.email), ...Object.keys(d.skipped.kingschat)])] : [];
  return (
    <Panel>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-white">Who will get one</h3>
        <button type="button" disabled={!!busy} onClick={onRun} className={btn.primary}>
          {busy === "dryRun" ? "Counting…" : d ? "Count again" : "Count recipients"}
        </button>
      </div>
      <p className="mt-1 text-sm text-zinc-400">Counting sends nothing. A count is good for one hour.</p>
      {d && (
        <>
          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
            <StatTile label="Registered accounts" value={fmtNumber(d.accounts)} hint={d.finishedAt ? `counted ${fmtTime(d.finishedAt)}` : "not finished"} />
            <StatTile label="People who get a card" value={fmtNumber(d.people)} tone="green" />
            <StatTile label="No usable name" value={fmtNumber(d.fallbackNames)} hint="reads “Dear Friend,”" />
            <StatTile label="Names to review" value={fmtNumber(d.namesNeedingReview)} tone={d.namesNeedingReview ? "amber" : undefined} hint="left out until changed" />
            {d.unreachable !== undefined && <StatTile label="No email or KingsChat" value={fmtNumber(d.unreachable)} hint="cannot be reached" />}
            {CHANNELS.map((ch) => (
              <StatTile key={ch} label={LABEL[ch]} value={fmtNumber(d.eligible[ch])} hint={howLong(d.eligible[ch], v.perHour[ch])} />
            ))}
          </div>
          <p className="mt-3 text-sm text-zinc-300">
            {fmtNumber(d.fallbackNames)} with no usable name will read “Dear Friend”. {fmtNumber(d.namesNeedingReview)} have a name the card cannot draw and are left out until it is changed.
          </p>
          {reasons.length > 0 && (
            <TableWrap minWidth={360} className="mt-3">
              <thead className="text-left text-xs text-zinc-400">
                <tr>
                  <th className="px-3 py-1.5 font-normal">Not sent because</th>
                  <th className="px-3 py-1.5 font-normal">Email</th>
                  <th className="px-3 py-1.5 font-normal">KingsChat</th>
                </tr>
              </thead>
              <tbody>
                {reasons.map((r) => (
                  <tr key={r} className="border-t border-white/5">
                    <td className="px-3 py-1.5">{say(REASON, r)}</td>
                    <td className="px-3 py-1.5 tabular-nums">{fmtNumber(d.skipped.email[r] ?? 0)}</td>
                    <td className="px-3 py-1.5 tabular-nums">{fmtNumber(d.skipped.kingschat[r] ?? 0)}</td>
                  </tr>
                ))}
              </tbody>
            </TableWrap>
          )}
        </>
      )}
    </Panel>
  );
}

function Setup({ v, busy, act }: Part) {
  const name = (id: string) => v.accounts[id] ?? id;
  const [sender, setSender] = useState(v.config.kcSender ? name(v.config.kcSender) : "");
  const [testers, setTesters] = useState(v.config.testers.map(name).join("\n"));
  const [excluded, setExcluded] = useState(v.config.excluded.map(name).join("\n"));
  const lines = (s: string) => s.split(/[\n,]/).map((x) => x.trim()).filter(Boolean);
  return (
    <Panel>
      <h3 className="text-sm font-semibold text-white">Setup</h3>
      <div className="mt-2 grid gap-3 sm:grid-cols-2">
        {CHANNELS.map((ch) => (
          <div key={ch}>
            <p className="text-sm text-zinc-300">
              {LABEL[ch]} <Badge tone={v.missing[ch].length ? "amber" : "green"}>{v.missing[ch].length ? "not ready" : "ready"}</Badge>
            </p>
            <ul className="mt-1 list-disc pl-5 text-sm text-zinc-400">
              {v.missing[ch].map((m) => (
                <li key={m}>{NEED[m] ?? `Set ${m} on the server`}</li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      {v.warnings.length > 0 && <p className="mt-2 text-sm text-amber-300">Without {v.warnings.join(", ")} the page cannot show delivered or bounced emails.</p>}
      {v.isOwner && (
        <form
          className="mt-4 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            act("config", { action: "config", kcSender: sender.trim() || null, testers: lines(testers), excluded: lines(excluded) }, "Saved.");
          }}
        >
          <Labeled label="KingsChat sender: the account whose own KingsChat sends the cards. Ask its owner first; everyone will see it as the sender.">
            <input value={sender} onChange={(e) => setSender(e.target.value)} placeholder="Account email or id" className={field} />
          </Labeled>
          <div className="grid gap-3 sm:grid-cols-2">
            <Labeled label="Test accounts, one per line">
              <textarea rows={3} value={testers} onChange={(e) => setTesters(e.target.value)} className={field} />
            </Labeled>
            <Labeled label="Never send to, one per line">
              <textarea rows={3} value={excluded} onChange={(e) => setExcluded(e.target.value)} className={field} />
            </Labeled>
          </div>
          <button type="submit" disabled={!!busy} className={btn.primary}>
            Save setup
          </button>
        </form>
      )}
      {v.isOwner && (
        <div className="mt-4">
          <h4 className="text-xs font-medium text-zinc-400">Send a real message marked [Test] to your own account only</h4>
          <div className="mt-2 flex flex-wrap gap-2">
            {(["email", "kingschat", "both"] as const).map((ch) => (
              <button
                key={ch}
                type="button"
                disabled={!!busy}
                className={btn.ghost}
                onClick={() =>
                  act("testSelf", { action: "testSelf", channel: ch }, (d) => {
                    const results = Object.entries(d.results as Record<Ch, string>);
                    return { kind: results.every(([, r]) => r === "accepted") ? "ok" : "err", text: results.map(([c, r]) => `${LABEL[c as Ch]}: ${say(REASON, r)}`).join(". ") + "." };
                  })
                }
              >
                Test to me: {ch === "both" ? "both" : LABEL[ch]}
              </button>
            ))}
          </div>
        </div>
      )}
      {v.isOwner && v.config.testers.length > 0 && (
        <div className="mt-4">
          <h4 className="text-xs font-medium text-zinc-400">Send a real message marked [Test] to a test account</h4>
          <ul className="mt-2 space-y-2">
            {v.config.testers.map((uid) => (
              <li key={uid} className="flex flex-wrap items-center gap-2 text-sm text-zinc-300">
                <span className="min-w-0 truncate">{name(uid)}</span>
                {CHANNELS.map((ch) => (
                  <button
                    key={ch}
                    type="button"
                    disabled={!!busy}
                    className={btn.ghost}
                    onClick={() =>
                      act("test", { action: "test", uid, channel: ch }, (d) => {
                        const o = d.outcome as { kind: string; reason?: string };
                        return o.kind === "accepted" ? { kind: "ok", text: `${LABEL[ch]} accepted the test. Check that it arrived.` } : { kind: "err", text: `${LABEL[ch]} test: ${o.kind}${o.reason ? ` (${o.reason})` : ""}.` };
                      })
                    }
                  >
                    Test {LABEL[ch]}
                  </button>
                ))}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Panel>
  );
}

function Send({ v, busy, act }: Part) {
  const [on, setOn] = useState<Record<Ch, boolean>>({ email: true, kingschat: true });
  const ui = useUi();
  const [time, setTime] = useState("");
  const [lastDay, setLastDay] = useState(() => (v.now < v.endsAt ? v.endsAt : (ui.lastDays.find((x) => x.end > v.now)?.end ?? v.window.end)));
  const [dayChosen, setDayChosen] = useState(v.now < v.window.end);
  const [ask, setAsk] = useState<"now" | "later" | null>(null);
  const d = v.dryRun;
  const use = { email: on.email && !v.missing.email.length, kingschat: on.kingschat && !v.missing.kingschat.length };
  const at = time ? lagosTime(time) : null;
  const over = v.now >= (ui.lastDays.length && dayChosen ? lastDay : v.window.end);
  const ready = !!d?.finishedAt && v.dryRunValid && (use.email || use.kingschat) && !over;
  const messages = d ? CHANNELS.reduce((n, ch) => n + (use[ch] ? d.eligible[ch] : 0), 0) : 0;
  const ends = ui.lastDays.length ? lastDay : v.window.end;
  const short = d ? CHANNELS.filter((ch) => use[ch] && v.now + (d.eligible[ch] / v.perHour[ch]) * 60 * 60_000 > ends) : [];
  if (v.phase === "sending" || v.phase === "paused") return null;
  return (
    <Panel>
      <h3 className="text-sm font-semibold text-white">Send to everyone</h3>
      <div className="mt-2 flex flex-wrap gap-4">
        {CHANNELS.map((ch) => (
          <label key={ch} className="flex items-center gap-2 text-sm text-zinc-300">
            <input type="checkbox" checked={use[ch]} disabled={v.missing[ch].length > 0} onChange={() => setOn({ ...on, [ch]: !on[ch] })} className="h-4 w-4 accent-cyan-400" />
            {LABEL[ch]}
            {v.missing[ch].length > 0 && <span className="text-zinc-400">(not ready)</span>}
          </label>
        ))}
      </div>
      {ui.lastDays.length > 0 && (
        <Labeled label="Keep sending until the end of (Lagos time)" className="mt-3 max-w-xs">
          <select
            value={dayChosen ? lastDay : ""}
            onChange={(e) => {
              setLastDay(Number(e.target.value));
              setDayChosen(true);
            }}
            className={field}
          >
            {!dayChosen && (
              <option value="" disabled>
                Choose a day
              </option>
            )}
            {ui.lastDays.filter((x) => x.end > v.now).map((x) => (
              <option key={x.end} value={x.end}>
                {x.label}
              </option>
            ))}
          </select>
        </Labeled>
      )}
      {short.length > 0 && !over && (
        <p role="alert" className="mt-2 text-sm text-amber-300">
          {short.map((ch) => `${LABEL[ch]} needs ${howLong(d!.eligible[ch], v.perHour[ch])}`).join("; ")}, so not everyone would be reached by then.{ui.lastDays.length > 0 && " Choose a later day."}
        </p>
      )}
      {!ready && <p className="mt-2 text-sm text-zinc-400">{over ? ui.over : !(use.email || use.kingschat) ? "Finish the setup above first." : "Count recipients first."}</p>}
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <button type="button" disabled={!ready || !!busy || v.now < v.window.start} className={btn.primary} onClick={() => setAsk("now")}>
          Send now
        </button>
        <Labeled label={`Or start at (${ui.lastDays.length ? "" : `on ${ui.day}, `}Lagos time)`}>
          <input type="datetime-local" min={lagosField(v.window.start)} max={lagosField(ends - 60_000)} value={time} onChange={(e) => setTime(e.target.value)} className={field} />
        </Labeled>
        <button type="button" disabled={!ready || !!busy || at === null} className={btn.ghost} onClick={() => setAsk("later")}>
          Schedule
        </button>
      </div>
      {ask && d && (
        <Confirm
          title={ask === "now" ? `Send the cards now? (${ui.title})` : `Schedule the cards for ${at ? inLagos(at) : ""} in Lagos?`}
          body={
            <>
              This sends <b className="text-white">{fmtNumber(messages)}</b> real messages: {CHANNELS.filter((ch) => use[ch]).map((ch) => `${fmtNumber(d.eligible[ch])} by ${LABEL[ch]}`).join(", ")}. {ui.lastDays.length > 0 && <>Sending stops at the end of {inLagos(ends - 60_000)} in Lagos. </>}Sent messages cannot be taken back.
            </>
          }
          confirmLabel={ask === "now" ? "Send now" : "Schedule"}
          typeToConfirm={ui.words(messages)}
          danger
          onCancel={() => setAsk(null)}
          onConfirm={async () => {
            await act(
              "confirm",
              { action: "confirm", channels: use, at: ask === "now" ? null : at, ...(ui.lastDays.length ? { endsAt: ends } : {}), words: ui.words(messages), dryRunId: d.id, totals: d.eligible },
              ask === "now" ? "Sending has started. It carries on if you close this page; keeping it open is faster." : "Scheduled.",
            );
            setAsk(null);
          }}
        />
      )}
    </Panel>
  );
}
