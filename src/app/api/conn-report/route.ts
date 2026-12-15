// src/app/api/conn-report/route.ts
//
// POST: the meeting page's report of one LiveKit reconnect (what LiveKit
// logged, how busy the page was, the browser and network) — for working out
// why browsers in big meetings keep restarting (src/lib/webConnReports.ts).
// Signed-in only; kept under the caller's own account id.

import { NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { cleanWebConnReport, recordWebConnReport } from "@/lib/webConnReports";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BYTES = 24_576;

export async function POST(req: Request) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const text = await req.text().catch(() => "");
  if (text.length > MAX_BYTES) return NextResponse.json({ error: "too_large" }, { status: 413 });
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {}
  const report = cleanWebConnReport(body, userId);
  if (!report) return NextResponse.json({ error: "invalid_report" }, { status: 400 });
  return NextResponse.json({ ok: await recordWebConnReport(report) });
}
