// POST { name? }: a sample card (notifications:send). Nothing is stored.

import { greetingRoutes } from "@/lib/comms/greetings/admin";
import { christmas } from "@/lib/comms/christmas/campaign";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = greetingRoutes(christmas, { audit: "", targetId: "", label: "" }).sample;
