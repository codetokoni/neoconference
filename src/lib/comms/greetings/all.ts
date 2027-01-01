// src/lib/comms/greetings/all.ts
//
// Every greeting campaign, for the parts of the app that serve them all: the
// scheduler tick, the daily cleanup, account deletion, delivery reports and
// private card links. One season failing never costs another its turn.

import { BRAND } from "@/lib/brand";
import { christmas } from "@/lib/comms/christmas/campaign";
import { cardPageHtml } from "@/lib/comms/christmas/core";
import type { MessageRef } from "@/lib/comms/log";
import { NEW_YEAR_APP, newYear } from "@/lib/comms/new-year/campaign";
import { newYearFile, newYearPageHtml } from "@/lib/comms/new-year/words";
import type { OpenCard } from "@/lib/comms/greetings/cards";

const ALL = [
  { engine: christmas, file: "christmas-card.jpg", page: (alt: string, imagePath: string) => cardPageHtml({ app: BRAND.name, alt, imagePath }) },
  { engine: newYear, file: newYearFile(NEW_YEAR_APP), page: (alt: string, imagePath: string) => newYearPageHtml({ app: NEW_YEAR_APP, alt, imagePath }) },
];
const warn = (what: string, id: string) => (e: unknown) => void console.warn(`[comms] ${id} ${what} failed`, e instanceof Error ? e.name : "");

/** One slice of whatever each confirmed campaign has left. */
export const runGreetings = (budgetMs: number) => Promise.all(ALL.map(({ engine }) => engine.run(budgetMs).catch(warn("cards", engine.season.id))));

/** Daily: pictures past their 30 days, and old records. */
export const purgeGreetings = () => Promise.all(ALL.map(({ engine }) => engine.purge().catch(warn("purge", engine.season.id))));

/** Account deletion. Not caught: a card left behind must stop the deletion from being called complete. */
export async function forgetGreetings(uid: string): Promise<number> {
  let n = 0;
  for (const { engine } of ALL) n += await engine.forget(uid);
  return n;
}

/** Was this email a card? Then its subject and address stay out of the delivery log. */
export const greetingLabel = (ref: MessageRef): string | null => (ref.christmas ? "Christmas card" : ref.newYear ? "New Year card" : null);

/** Resend's report on a card, counted by the campaign that sent it. */
export async function applyGreetingReport(ref: MessageRef, resendId: string, type: string): Promise<void> {
  if (!ref.userId) return;
  if (ref.christmas) await christmas.applyReport(ref.christmas, ref.userId, resendId, type);
  if (ref.newYear) await newYear.applyReport(ref.newYear, ref.userId, resendId, type);
}

export interface FoundCard {
  card: OpenCard;
  file: string;
  page(imagePath: string): string;
}
/** What a private link opens, whichever campaign made it. */
export async function findCard(token: unknown): Promise<FoundCard | null> {
  for (const s of ALL) {
    const card = await s.engine.cards.openCard(token);
    if (card) return { card, file: s.file, page: (imagePath) => s.page(card.alt, imagePath) };
  }
  return null;
}
