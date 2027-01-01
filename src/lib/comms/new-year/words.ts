// New Year 2027: the approved words, dates and
// rules every Neo app shares, with no database, network or framework in them.
// The same file is copied into each app (separate repositories).
//
// The picture itself is drawn by the supplied artwork kit (kit.ts). The words
// here are what goes around it: the email, the KingsChat message and the page
// a private link opens. They are the kit's own (Campaign.json and
// Email_template.html), which the tests compare; change none of them.

import { escapeText, graphemes, isJpeg, ownUrl, tidy, type InlineImage } from "../christmas/core";

export const NEW_YEAR = "new-year-2027";
export const NEW_YEAR_YEAR = 2027;
/** The only artwork that may go to everyone. Anything else can be previewed and tested. */
export const APPROVED_REVISION = "personalized-v3";
export const APPROVED_SIZE = { width: 1122, height: 1550 } as const;

/** 1 January 2027 in Lagos (UTC+1), as [start, end) in epoch ms. */
export const NEW_YEAR_WINDOW = { start: Date.UTC(2026, 11, 31, 23), end: Date.UTC(2027, 0, 1, 23) } as const;
/** KingsChat can take days. The owner may choose a later end, up to the end of 14 January in Lagos. */
export const NEW_YEAR_LATEST_END = Date.UTC(2027, 0, 14, 23);

/** The blessing on both cards, line for line, as the owner gave it on 1 January 2027. */
const BLESSING = [
  "God will preserve you as you walk",
  "through the thickest darkness.",
  "You are preserved forever.",
  "You are preserved in Jesus Christ.",
];

/** What each app says, as its own card does. The colours are its email's. */
const APPS: Record<string, { thanks: string; scene: string; paper: string; ink: string; love: string }> = {
  NeoReview: {
    thanks: "Thank you for letting us be part of your creative process, from the first cut to the final frame.",
    scene: "A golden filmstrip frames a sunrise over the mountains.",
    paper: "#f4eff5",
    ink: "#280b32",
    love: "#652e74",
  },
  NeoLinguaMeet: {
    thanks: "Thank you for bringing people together across languages and time zones with NeoLinguaMeet.",
    scene: "Golden light rises over Africa as waves of sound cross the horizon.",
    paper: "#eff3fa",
    ink: "#031b42",
    love: "#144892",
  },
};
const wordsOf = (app: string) => {
  const w = APPS[app];
  if (!w) throw new Error("No New Year words for this app");
  return w;
};

/** Mailboxes and stand-ins: nobody's name. */
const NOBODY = /^(?:new user|user|member|guest|host|admin|administrator|test|tester|demo|unknown|anonymous|friend|info|office|support|contact|sales|hello|mail|email|team|account|accounts|noreply|no reply|null|none|undefined|deleted(?: user| account)?|king ?s ?chat(?: user)?|kc user)$/iu;

/**
 * For somebody the stricter rules leave without a name: the name their
 * account shows, tidied, even when it is also their username. The owner asked
 * for this on 1 January 2027, so that "Friend" is only for those who have
 * none. Never a whole address, a link or an id. Pass the best source first.
 */
export function shownName(sources: readonly unknown[]): string | null {
  for (const raw of sources) {
    if (typeof raw !== "string" || raw.length > 200) continue;
    const v = tidy(raw);
    if (/[@<>{}:/\\]|www\.|\.(?:com|net|org|app|io)\b/iu.test(v) || /^(?:user|kc|acct|id)[-_ ]?\d|^(?:user|kc|acct)_|^[a-f0-9-]{20,}$/iu.test(v)) continue;
    // "ada_obi77" is Ada Obi; "x7k2p" is nobody.
    const parts = v.replace(/[._|]+/gu, " ").split(/\s+/u).map((w) => w.replace(/^[\d-]+|[\d-]+$/gu, "")).filter(Boolean);
    const name = parts.map((w) => (w === w.toLowerCase() ? w.replace(/^\p{L}/u, (c) => c.toUpperCase()) : w)).join(" ");
    if (!parts.some((w) => graphemes(w).length >= 3) || /\d/u.test(name) || NOBODY.test(name) || graphemes(name).length > 80) continue;
    return name;
  }
  return null;
}

export interface NewYearCopy {
  app: string;
  name: string;
  salutation: string;
  subject: string;
  alt: string;
}

export function newYearCopy(rawName: string, app: string): NewYearCopy {
  const name = tidy(rawName) || "Friend";
  if (/[<>{}]/u.test(name) || graphemes(name).length > 80) throw new Error("Check the recipient name");
  return Object.freeze({
    app,
    name,
    salutation: `Dear ${name},`,
    subject: `Happy New Year 2027, ${name}! A card from ${app}`,
    alt: `Dear ${name}, Happy New Year 2027 from ${app}. ${wordsOf(app).scene}`,
  });
}

const signed = (c: NewYearCopy) => `With love,\nThe ${c.app} Team`;

export function newYearChat(c: NewYearCopy, o: { origin: string; cardUrl: string }): string {
  return [`Happy New Year 2027, ${c.name}! 🎉`, BLESSING.join("\n"), signed(c), `Open your New Year card\n${ownUrl(o.cardUrl, o.origin)}`].join("\n\n");
}

/** The supplied responsive layout, word for word. */
export function newYearEmail(
  c: NewYearCopy,
  picture: { jpeg: Buffer; width: number; height: number },
  o: { origin: string; unsubscribeUrl: string },
): { subject: string; html: string; text: string; attachments: InlineImage[] } {
  if (!isJpeg(picture.jpeg)) throw new Error("A JPEG is required");
  const e = escapeText;
  const w = wordsOf(c.app);
  const unsub = ownUrl(o.unsubscribeUrl, o.origin);
  const cid = `${c.app.toLowerCase()}-${NEW_YEAR}`;
  const tall = Math.round((560 * picture.height) / picture.width);
  const html = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="x-apple-disable-message-reformatting"><title>Happy New Year 2027 from ${e(c.app)}!</title></head>
<body style="margin:0;padding:0;background:${w.paper};color:${w.ink}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${e(BLESSING.join(" "))}</div>
<div align="center" style="text-align:center;padding:12px 8px">
<!--[if mso]><style>img.postcard{width:560px !important;height:${tall}px !important}</style><table role="presentation" width="560" border="0" cellpadding="0" cellspacing="0" align="center"><tr><td align="center"><![endif]-->
<div style="max-width:560px;margin:0 auto;background-color:#ffffff">
<img class="postcard" src="cid:${cid}" alt="${e(c.alt)}" style="border:0;display:block;width:100%;max-width:560px;height:auto;font:16px/1.6 Arial,sans-serif;color:${w.ink}">
<div align="center" style="padding:26px 22px 25px;font:17px/1.55 Arial,Helvetica,sans-serif;color:${w.ink};overflow-wrap:anywhere">
<h1 style="word-break:break-word;overflow-wrap:anywhere;font: bold 27px/1.2 Georgia,serif;margin:0 0 15px;color:${w.ink}">Happy New Year, <bdi>${e(c.name)}</bdi>!</h1>
<p style="margin:0 0 14px">${e(w.thanks)}</p>
<p style="margin:0 0 20px">${BLESSING.map(e).join("<br>")}</p>
<p style="margin:0;font:italic 18px/1.4 Georgia,serif;color:${w.love}">With love,</p>
<p style="margin:2px 0 0;font-weight:bold">The ${e(c.app)} Team</p>
</div><div align="center" style="border-top:1px solid #dedee5;padding:17px 16px;color:#4d5464;font:13px/1.6 Arial,sans-serif">You received this greeting because you use ${e(c.app)}.<br><a href="${e(unsub)}" style="color:#36425d">Unsubscribe from greetings</a></div></div>
<!--[if mso]></td></tr></table><![endif]-->
</div></body></html>`;
  return {
    subject: c.subject,
    html,
    text: [`Happy New Year, ${c.name}!`, w.thanks, BLESSING.join("\n"), signed(c), `Unsubscribe from greetings\n${unsub}`].join("\n\n"),
    attachments: [{ filename: newYearFile(c.app), content: picture.jpeg, contentType: "image/jpeg", contentId: cid }],
  };
}

export const newYearFile = (app: string) => `${app}_New_Year_2027.jpg`;

/** A whole page with no scripts, tracking or outside files. Link previews never name the person. */
export function newYearPageHtml(o: { app: string; alt: string; imagePath: string }): string {
  const e = escapeText;
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="robots" content="noindex,nofollow,noarchive"><meta name="referrer" content="no-referrer"><title>A New Year card from ${e(o.app)}</title>` +
    `<meta property="og:title" content="A New Year card from ${e(o.app)}"><meta property="og:description" content="A private New Year greeting.">` +
    `<style>body{margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;padding:20px;box-sizing:border-box;background:#061634;color:#fff9e9;font:17px/1.5 Georgia,serif;text-align:center}img{display:block;width:auto;max-width:100%;height:auto;max-height:calc(100vh - 120px);border-radius:6px}a{background:#f7d57a;color:#061634;padding:12px 28px;border-radius:999px;text-decoration:none;font-weight:bold}a:focus-visible{outline:3px solid #fff9e9;outline-offset:3px}</style></head><body>` +
    `<img src="${e(o.imagePath)}" alt="${e(o.alt)}"><a href="${e(o.imagePath)}?download=1" download="${e(newYearFile(o.app))}">Download Card</a></body></html>`
  );
}
