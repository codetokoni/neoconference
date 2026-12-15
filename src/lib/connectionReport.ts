// src/lib/connectionReport.ts
//
// The meeting page's account of each time LiveKit had to reconnect it, sent
// to POST /api/conn-report (src/lib/webConnReports.ts).
//
// Why: in CE SA's meeting of 2026-12-14, 277 browser users had their
// connection restarted inside the page again and again (back about 4 s
// later, up to 43 times). That is livekit-client's own full reconnect: it
// sends the server a leave (logged CLIENT_INITIATED) and joins again on the
// same token. It chooses that when setting up media fails or times out, when
// a quick resume fails, or when the server asks — and nothing we kept could
// say which, or on what phone. This keeps what can: LiveKit's own recent log
// lines (which name the step that failed), how busy the page was (event-loop
// stalls, long tasks), the network the browser reports, and the device.
//
// One report per reconnect, at most MAX_REPORTS_PER_PAGE per page, sent when
// the reconnect ends (back in, or disconnected). Never blocks the meeting.
// No React import: the component is ConnectionReporter.

export const MAX_REPORTS_PER_PAGE = 10;
const LOG_KEEP = 30;
const WARN_KEEP = 10;
const LAG_TICK_MS = 500;
/** How far back "before the reconnect" looks for stalls and long tasks. */
export const BEFORE_MS = 30_000;

type Clock = () => number;

export type LogLine = [number, string, string];

export interface ReportEnv {
  ua: string | null;
  memoryGb: number | null;
  cores: number | null;
  net: string | null;
  downlinkMbps: number | null;
  rttMs: number | null;
  saveData: boolean;
  screen: string | null;
}

export interface RoomSnapshot {
  people: number | null;
  tracks: number | null;
  quality: string | null;
  selective: boolean;
}

export interface ConnReport {
  slug: string;
  outcome: string;
  kind: "restart" | "resume" | "unknown";
  sinceJoinMs: number;
  episodeMs: number;
  reportsBefore: number;
  hidden: boolean;
  wentHidden: boolean;
  online: boolean;
  maxLagBeforeMs: number;
  maxLagMs: number;
  longTasksBefore: number;
  longTaskMsBefore: number;
  env: ReportEnv;
  room: RoomSnapshot;
  logs: LogLine[];
  warns: LogLine[];
}

const LEVELS = ["trace", "debug", "info", "warn", "error"];

function short(v: unknown, max: number): string {
  if (v == null) return "";
  if (typeof v === "string") return v.slice(0, max);
  if (v instanceof Error) return (v.name + ": " + v.message).slice(0, max);
  try {
    return JSON.stringify(v).slice(0, max);
  } catch {
    return String(v).slice(0, max);
  }
}

/** What a LiveKit log call carries that says why: reason, error, state. */
export function logText(msg: unknown, context?: unknown): string {
  let text = short(msg, 140);
  if (context && typeof context === "object") {
    const c = context as Record<string, unknown>;
    const bits = ["reason", "error", "state", "connectionState", "iceConnectionState", "signalingState"]
      .filter((k) => c[k] != null)
      .map((k) => `${k}=${short(c[k], 80)}`);
    if (bits.length) text += " | " + bits.join(" ");
  }
  // LiveKit logs the URLs it connects to, access token and all (it redacts
  // the token today); never keep a query string.
  text = text.replace(/((?:wss?|https?):\/\/[^\s?]+)\?\S*/g, "$1?…");
  return text.slice(0, 240);
}

export function readEnv(nav: Partial<Navigator> & Record<string, unknown> = typeof navigator !== "undefined" ? (navigator as never) : {}, scr?: { width: number; height: number }): ReportEnv {
  const c = (nav.connection ?? null) as { effectiveType?: string; type?: string; downlink?: number; rtt?: number; saveData?: boolean } | null;
  const s = scr ?? (typeof screen !== "undefined" ? screen : undefined);
  return {
    ua: typeof nav.userAgent === "string" ? nav.userAgent.slice(0, 200) : null,
    memoryGb: typeof nav.deviceMemory === "number" ? nav.deviceMemory : null,
    cores: typeof nav.hardwareConcurrency === "number" ? nav.hardwareConcurrency : null,
    net: c ? [c.type, c.effectiveType].filter(Boolean).join("/") || null : null,
    downlinkMbps: typeof c?.downlink === "number" ? c.downlink : null,
    rttMs: typeof c?.rtt === "number" ? c.rtt : null,
    saveData: c?.saveData === true,
    screen: s ? `${s.width}x${s.height}` : null,
  };
}

/**
 * Collects the page's side of a meeting connection and builds one report per
 * reconnect. Fed by ConnectionReporter: LiveKit's log lines, the room's
 * reconnect events, timer ticks and long tasks.
 */
export class ConnectionRecorder {
  private readonly clock: Clock;
  private readonly started: number;
  private readonly logs: LogLine[] = [];
  private readonly warns: LogLine[] = [];
  private readonly lags: Array<[number, number]> = [];
  private readonly longTasks: Array<[number, number]> = [];
  private maxLag = 0;
  private lastTick: number;
  private episode: { at: number; kind: ConnReport["kind"]; wentHidden: boolean } | null = null;
  sent = 0;

  constructor(
    readonly slug: string,
    private readonly send: (r: ConnReport) => void,
    private readonly snapshot: () => RoomSnapshot,
    private readonly env: () => ReportEnv = () => readEnv(),
    private readonly page: () => { hidden: boolean; online: boolean } = () => ({
      hidden: typeof document !== "undefined" && document.visibilityState === "hidden",
      online: typeof navigator === "undefined" || navigator.onLine !== false,
    }),
    clock: Clock = () => Date.now(),
  ) {
    this.clock = clock;
    this.started = clock();
    this.lastTick = this.started;
  }

  private at() {
    return this.clock() - this.started;
  }

  /** A LiveKit log line (setLogExtension). */
  log(level: number, msg: unknown, context?: unknown) {
    const text = logText(msg, context);
    const line: LogLine = [this.at(), LEVELS[level] ?? String(level), text];
    this.logs.push(line);
    if (this.logs.length > LOG_KEEP) this.logs.shift();
    if (level >= 3) {
      this.warns.push(line);
      if (this.warns.length > WARN_KEEP) this.warns.shift();
    }
    if (this.episode) {
      if (/^reconnecting, attempt/.test(text)) this.episode.kind = "restart";
      else if (/^resuming signal connection/.test(text) && this.episode.kind === "unknown") this.episode.kind = "resume";
    }
  }

  /** Every LAG_TICK_MS: how late this tick came is how long the page was busy. */
  tick() {
    const now = this.clock();
    const lag = Math.max(0, now - this.lastTick - LAG_TICK_MS);
    this.lastTick = now;
    if (lag > this.maxLag) this.maxLag = lag;
    if (lag > 0) {
      this.lags.push([now - this.started, lag]);
      this.prune(this.lags, now - this.started);
    }
  }

  longTask(startMs: number, durationMs: number) {
    this.longTasks.push([startMs, durationMs]);
    this.prune(this.longTasks, this.at());
  }

  private prune(list: Array<[number, number]>, now: number) {
    while (list.length && list[0][0] < now - 2 * BEFORE_MS) list.shift();
  }

  hidden() {
    if (this.episode) this.episode.wentHidden = true;
  }

  /** LiveKit lost the connection and is getting it back. */
  reconnecting() {
    if (this.episode) return;
    this.episode = { at: this.at(), kind: "unknown", wentHidden: false };
    // The log line that names it can come just before the event.
    const recent = this.logs.filter(([t]) => t >= this.episode!.at - 2000).map(([, , m]) => m);
    if (recent.some((m) => /^reconnecting, attempt/.test(m))) this.episode.kind = "restart";
    else if (recent.some((m) => /^resuming signal connection/.test(m))) this.episode.kind = "resume";
  }

  /** Back in. */
  reconnected() {
    if (!this.episode) return;
    this.finish(this.episode.kind === "restart" ? "restarted" : this.episode.kind === "resume" ? "resumed" : "reconnected");
  }

  /** Out of the meeting. Reported only when it ended a reconnect, or was not asked for. */
  disconnected(reasonName: string) {
    if (!this.episode && /^(CLIENT_INITIATED|clientInitiated)$/.test(reasonName)) return;
    if (!this.episode) this.reconnecting();
    this.finish("disconnected:" + reasonName);
  }

  private finish(outcome: string) {
    const ep = this.episode;
    this.episode = null;
    if (!ep || this.sent >= MAX_REPORTS_PER_PAGE) return;
    const before = ep.at - BEFORE_MS;
    const lagsBefore = this.lags.filter(([t]) => t >= before && t <= ep.at + LAG_TICK_MS * 2);
    const tasksBefore = this.longTasks.filter(([t]) => t >= before && t <= ep.at);
    const page = this.page();
    let room: RoomSnapshot;
    try {
      room = this.snapshot();
    } catch {
      room = { people: null, tracks: null, quality: null, selective: false };
    }
    const report: ConnReport = {
      slug: this.slug,
      outcome,
      kind: ep.kind,
      sinceJoinMs: ep.at,
      episodeMs: this.at() - ep.at,
      reportsBefore: this.sent,
      hidden: page.hidden,
      wentHidden: ep.wentHidden,
      online: page.online,
      maxLagBeforeMs: lagsBefore.reduce((m, [, l]) => Math.max(m, l), 0),
      maxLagMs: this.maxLag,
      longTasksBefore: tasksBefore.length,
      longTaskMsBefore: Math.round(tasksBefore.reduce((s, [, d]) => s + d, 0)),
      env: this.env(),
      room,
      logs: this.logs.slice(),
      warns: this.warns.slice(),
    };
    this.sent++;
    try {
      this.send(report);
    } catch {
      // Never let a report break the meeting.
    }
  }
}

export const LAG_TICK = LAG_TICK_MS;
