// /api/admin/comms/new-year — the New Year 2027 cards. What it answers is in
// src/lib/comms/greetings/admin.ts.

import { greetingRoutes } from "@/lib/comms/greetings/admin";
import { newYear } from "@/lib/comms/new-year/campaign";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const { GET, POST } = greetingRoutes(newYear, {
  audit: "new_year",
  targetId: "new-year-2027",
  label: "New Year cards 2027",
  why: {
    too_late: "1 January is over in Lagos. To send now, choose a later last day.",
    too_early: "1 January has not started in Lagos. Schedule it instead.",
    outside_day: "Choose a time between 1 January and the last day you picked, in Lagos.",
    bad_end: "The last day must be between 1 and 14 January 2027.",
  },
});
