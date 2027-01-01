// POST { name? }: a sample card (notifications:send). Nothing is stored.

import { greetingRoutes } from "@/lib/comms/greetings/admin";
import { newYear } from "@/lib/comms/new-year/campaign";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = greetingRoutes(newYear, { audit: "", targetId: "", label: "" }).sample;
