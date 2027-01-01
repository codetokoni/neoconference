// /api/admin/comms/christmas — the Christmas cards. What it answers is in
// src/lib/comms/greetings/admin.ts.

import { christmas } from "@/lib/comms/christmas/campaign";
import { greetingRoutes } from "@/lib/comms/greetings/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const { GET, POST } = greetingRoutes(christmas, {
  audit: "christmas",
  targetId: "christmas-2026",
  label: "Christmas cards 2026",
  why: {
    too_late: "Christmas Day is over in Lagos, so nothing can be sent.",
    too_early: "Christmas Day has not started in Lagos. Schedule it instead.",
    outside_day: "Choose a time on 25 December 2026 in Lagos.",
  },
});
