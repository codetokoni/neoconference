// src/app/api/cron/attendance-trim/route.ts
//
// Daily at 04:30 UTC (vercel.json), an hour after the nightly backup:
// removes attendance rows older than 90 days from the front of each
// meeting's list (src/lib/attendanceTrim.ts). A meeting that meets every
// week renews its list's expiry and would otherwise keep every row forever.
// Auth as the other crons.

import { NextResponse, type NextRequest } from "next/server";
import { cronRoute, isCronRequest } from "@/lib/ops/cron";
import { trimAttendance } from "@/lib/attendanceTrim";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

async function handle(req: NextRequest) {
  if (!isCronRequest(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const r = await trimAttendance({ budgetMs: 240_000 });
  return NextResponse.json({
    ok: true,
    removedRows: r.rows,
    fromLists: r.trimmed,
    listsLooked: r.lists,
    ...(r.done ? {} : { note: "stopped at its time limit; tomorrow's run carries on" }),
  });
}

export const GET = cronRoute("attendance-trim", handle, { lockMs: 6 * 60 * 1000 });
