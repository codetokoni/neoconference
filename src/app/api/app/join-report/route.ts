// src/app/api/app/join-report/route.ts
//
// POST: the Android app's account of one meeting connection — steps, stalls,
// what LiveKit said — for working out why app joins in big meetings drop
// about 21 s in (src/lib/appJoinReports.ts). Signed-in only; the report is
// kept under the caller's own account id.

import { NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { cleanJoinReport, recordJoinReport } from "@/lib/appJoinReports";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BYTES = 16_384;

export async function POST(req: Request) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const text = await req.text().catch(() => "");
  if (text.length > MAX_BYTES) return NextResponse.json({ error: "too_large" }, { status: 413 });
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {}
  const report = cleanJoinReport(body, userId);
  if (!report) return NextResponse.json({ error: "invalid_report" }, { status: 400 });
  const kept = await recordJoinReport(report);
  return NextResponse.json({ ok: kept });
}
