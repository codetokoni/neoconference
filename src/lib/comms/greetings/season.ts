// src/lib/comms/greetings/season.ts
//
// What makes one greeting campaign different from another. The engine
// (engine.ts) does everything else.

import type { CardChannel, InlineImage, NameSource } from "@/lib/comms/christmas/core";
import type { MessageRef } from "@/lib/comms/log";

export interface Greeting {
  jpeg: Buffer;
  alt: string;
  mail(o: { origin: string; cardUrl: string; unsubscribeUrl: string }): { subject: string; html: string; text: string; attachments: InlineImage[] };
  chat(o: { origin: string; cardUrl: string }): string;
}

export interface Design {
  /** Which edition of the artwork this is. */
  revision: string;
  /** A readiness code: why this artwork may be tested but not sent to everyone. */
  problem: string | null;
  resolveName(p: NameSource): { name: string; fallback: boolean };
  drawable(name: string): boolean;
  alt(name: string): string;
  /** `jpeg`: the card already stored for them, so only the words are made. */
  greet(name: string, jpeg?: Buffer): Promise<Greeting>;
}

export interface Season {
  /** In logs and the audit trail. */
  id: string;
  /** In delivery keys and link tokens. Never change one that has been sent. */
  campaign: string;
  product: string;
  year: number;
  /** Redis prefix and R2 folder. */
  prefix(env: string): string;
  objects: string;
  /** Remember the artwork's edition with each card, so new artwork replaces unsent ones. */
  dated: boolean;
  window: { start: number; end: number };
  /** The furthest end the owner may choose. */
  latestEnd: number;
  /** What the owner types to confirm, given how many messages that is. */
  words(messages: number): string;
  /** What a channel really manages in an hour, where the provider is slower than our pace. */
  perHour?: Record<CardChannel, number>;
  messageRef(env: string, uid: string): MessageRef;
  /** Loaded only when a card is needed: the scheduler tick that also rings meetings must not depend on it. */
  design(): Promise<Design>;
}

/** A name the card cannot print. The person is left for review; nothing is sent. */
export class CannotDraw extends Error {
  constructor() {
    super("The card cannot print this name");
    this.name = "CardRenderError";
  }
}
