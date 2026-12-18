// Run: npx tsx src/lib/__tests__/rosterPhotos.smoke.ts
//
// A roster uploaded as a Word document with a photo in each row (an awards
// list: S/N, PHOTO, NAME, AGE, COUNTRY), driven through the real routes
// with KV, R2 and Clerk stood in for (./apiV1-stubs): the upload keeps each
// photo for its slot, the boards get the photo with the name and country,
// the photo route serves a signed-out viewer only the person on air, and
// re-uploads, deletes, resets and wipes take photos out of storage.

import assert from "node:assert/strict";
import * as XLSX from "xlsx";
import { Document, ImageRun, Packer, Paragraph, Table, TableCell, TableRow, TextRun } from "docx";
import "./apiV1-stubs/install";

process.env.ADMIN_EMAILS = "admin@example.com";
process.env.VIDEO_ROOM_ADMIN_EMAILS = "admin@example.com";

type Stubbed = typeof globalThis & {
  __users: Record<string, { plan?: string; emails?: string[] }>;
  __who?: string;
  __r2Bytes?: Map<string, Uint8Array>;
  __r2Writes?: { op: string; key: string }[];
  __r2PutFails?: boolean;
};
const g = globalThis as Stubbed;
g.__users = {
  user_admin: { emails: ["admin@example.com"] },
  user_mod: { emails: ["moderator@example.com"] },
};
// Screens show roster photos here; the last check turns them off (the
// production default since 2026-12-18).
process.env.ROSTER_PHOTOS_ON_SCREENS = "1";
// The media server is not here: the boards report nobody live.
globalThis.fetch = (async () => {
  throw new Error("offline in tests");
}) as typeof fetch;

let n = 0;
const t = async (name: string, fn: () => Promise<void>) => {
  await fn();
  n++;
  console.log("  ok  " + name);
};

// A 1×1 PNG; a byte after IEND tells the pictures apart and keeps each a PNG.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const pic = (i: number) => Buffer.concat([PNG, Buffer.from([i])]);

type Person = { sn?: string; name: string; age: string; country: string; photo?: Buffer; photoType?: "png" | "bmp" };

/** An awards list as Word lays it out: a letterhead table, then the list with letter-spaced headers. */
async function awardsDocx(people: Person[]): Promise<Buffer> {
  const cell = (text: string) => new TableCell({ children: [new Paragraph({ children: [new TextRun(text)] })] });
  const picCell = (data?: Buffer, type: "png" | "bmp" = "png") =>
    new TableCell({
      children: [
        new Paragraph({
          children: data ? [new ImageRun({ type, data, transformation: { width: 40, height: 40 } })] : [],
        }),
      ],
    });
  const letterhead = new Table({
    rows: [new TableRow({ children: [picCell(pic(200)), cell("Future Leaders Foundation   A W A R D S   2 0 2 6")] })],
  });
  const list = new Table({
    rows: [
      new TableRow({ children: ["S / N", "P H O T O", "N A M E", "A G E", "C O U N T R Y", "S E C T O R"].map(cell) }),
      ...people.map(
        (p, i) =>
          new TableRow({
            children: [cell(p.sn ?? String(i + 1).padStart(2, "0")), picCell(p.photo, p.photoType), cell(p.name), cell(p.age), cell(p.country), cell("")],
          }),
      ),
    ],
  });
  const doc = new Document({ sections: [{ children: [letterhead, new Paragraph(""), list] }] });
  return Buffer.from(await Packer.toBuffer(doc));
}

function xlsxOf(rows: (string | number)[][]): Buffer {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), "Sheet1");
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

async function main() {
  const roster = await import("../../app/api/video/room/roster/route");
  const participant = await import("../../app/api/video/room/roster/participant/route");
  const roomRoute = await import("../../app/api/video/room/route");
  const photoRoute = await import("../../app/api/video/room/photo/route");
  const feature = await import("../../app/api/video/feature/route");
  const codes = await import("../participantCodes");
  const { headerWord, parseRosterDocx } = await import("../rosterDocx");
  const { listRosterPhotos } = await import("../rosterPhotos");

  const BASE = "https://www.neoconference.app";
  async function upload(room: string, bytes: Buffer, name: string, type: string, append = false) {
    const form = new FormData();
    form.append("file", new File([new Uint8Array(bytes)], name, { type }));
    if (append) form.append("append", "1");
    const res = await roster.POST(new Request(`${BASE}/api/video/room/roster?room=${room}`, { method: "POST", body: form }));
    return { status: res.status, body: await res.json() };
  }
  async function board(room: string) {
    const res = await roomRoute.GET(new Request(`${BASE}/api/video/room?room=${room}&screen=all`));
    const j = await res.json();
    assert.equal(res.status, 200, JSON.stringify(j));
    return j.participants as { slot: number; name: string; streamId: string; live: boolean; claimed: boolean; meta?: Record<string, string>; photo?: string }[];
  }
  const photoGet = (url: string) => photoRoute.GET(new Request(BASE + url));
  const stored = async (room: string) =>
    Object.fromEntries([...(await listRosterPhotos(room))].map(([slot, p]) => [slot, p.key]));
  const inBucket = (key: string) => g.__r2Bytes?.has(key) ?? false;
  const puts = () => (g.__r2Writes ?? []).filter((w) => w.op === "put" && w.key.startsWith("video/roster-photos/")).length;

  console.log("roster photos: reading a Word roster");
  await t("letter-spaced headers read as words; ordinary ones keep their spaces", async () => {
    assert.equal(headerWord("N A M E"), "name");
    assert.equal(headerWord("S / N"), "s/n");
    assert.equal(headerWord("C O U N T R Y"), "country");
    assert.equal(headerWord("F U L L   N A M E"), "full name");
    assert.equal(headerWord("Full Name"), "full name");
    assert.equal(headerWord("Country"), "country");
  });

  await t("the list's rows, each with its own picture; the letterhead table is not a row; empty columns are not kept", async () => {
    const rows = await parseRosterDocx(
      await awardsDocx([
        { name: "Precious Nataka", age: "24", country: "Uganda", photo: pic(1) },
        { name: "Arum David", age: "24", country: "Nigeria", photo: pic(2) },
        { name: "No Picture", age: "30", country: "Kenya" },
        // A picture a browser cannot show (a bitmap) is not kept as a photo.
        { name: "Bitmap Only", age: "31", country: "Chad", photo: pic(4), photoType: "bmp" },
      ]),
    );
    assert.deepEqual(
      rows.map((r) => [r.slot, r.name, r.meta]),
      [
        [1, "Precious Nataka", { age: "24", country: "Uganda" }],
        [2, "Arum David", { age: "24", country: "Nigeria" }],
        [3, "No Picture", { age: "30", country: "Kenya" }],
        [4, "Bitmap Only", { age: "31", country: "Chad" }],
      ],
    );
    assert.equal(rows[3].photo, undefined, "a bitmap is not a photo the boards can show");
    assert.deepEqual(rows[0].photo?.bytes, pic(1));
    assert.deepEqual(rows[1].photo?.bytes, pic(2));
    assert.equal(rows[0].photo?.type, "image/png");
    assert.equal(rows[2].photo, undefined, "a row without a picture gets none (not the letterhead's)");
  });

  await t("a file that is not a Word document, or has no NAME table, is refused with a sentence", async () => {
    await assert.rejects(parseRosterDocx(Buffer.from("not a zip at all")), /could not be opened as a Word document/);
    const noTable = Buffer.from(await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph("Hello")] }] })));
    await assert.rejects(parseRosterDocx(noTable), /table with a NAME column/);
  });

  console.log("roster photos: upload, boards and on air");
  g.__who = "user_admin";
  await codes.mintCodes("falf", 5);
  const first = await awardsDocx([
    { name: "Precious Nataka", age: "24", country: "Uganda", photo: pic(1) },
    { name: "Arum David", age: "24", country: "Nigeria", photo: pic(2) },
    { name: "Tobi Johnson", age: "25", country: "Nigeria", photo: pic(3) },
  ]);

  await t("uploading the Word roster names the slots and keeps a photo for each", async () => {
    const r = await upload("falf", first, "FALF_AWARDS.docx", DOCX);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.updated, 3);
    assert.equal(r.body.photos, 3);
    assert.equal(r.body.photosFailed, 0);
    const keys = await stored("falf");
    assert.deepEqual(Object.keys(keys).map(Number).sort(), [1, 2, 3]);
    for (const k of Object.values(keys)) {
      assert.match(k, /^video\/roster-photos\/falf\/\d-[0-9a-f]{12}\.png$/);
      assert.ok(inBucket(k), "stored in R2: " + k);
    }
    assert.deepEqual(Buffer.from(g.__r2Bytes!.get(keys[2])!), pic(2), "slot 2 has row 2's picture");
  });

  let p2Url = "";
  let p1Url = "";
  await t("the board carries each person's photo, name and country; slots without a photo carry none", async () => {
    g.__who = "user_mod";
    const ps = await board("falf");
    const by = new Map(ps.map((p) => [p.slot, p]));
    assert.equal(by.get(1)!.name, "Precious Nataka");
    assert.equal(by.get(1)!.meta?.country, "Uganda");
    assert.match(by.get(1)!.photo!, /^\/api\/video\/room\/photo\?room=falf&slot=1&v=[0-9a-f]{12}$/);
    assert.equal(by.get(4)!.photo, undefined);
    assert.equal(by.get(5)!.photo, undefined);
    p1Url = by.get(1)!.photo!;
    p2Url = by.get(2)!.photo!;
  });

  await t("the media server can't say who is broadcasting: whoever has joined counts as live, nobody else", async () => {
    // fetch throws here, as when AMS answered every REST call with 403
    // (2026-12-18): boards must still try the cameras of people who joined.
    g.__who = "user_mod";
    const before = await board("falf");
    assert.equal(before.filter((p) => p.live).length, 0, "nobody joined yet");
    const entry = (await codes.listCodes("falf")).find((c) => c.slot === 2)!;
    const claim = await codes.claimCode("falf", entry.code, "device-a", async () => false);
    assert.equal(claim.ok, true);
    const ps = await board("falf");
    const by = new Map(ps.map((p) => [p.slot, p]));
    assert.equal(by.get(2)!.claimed, true);
    assert.equal(by.get(2)!.live, true, "joined: live, so the board opens their video");
    assert.equal(ps.filter((p) => p.live).length, 1, "only the one who joined");
  });

  await t("signed in: the photo route serves the picture as an image", async () => {
    const res = await photoGet(p2Url);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), pic(2));
    assert.equal((await photoGet("/api/video/room/photo?room=falf&slot=4")).status, 404, "no photo: 404");
    assert.equal((await photoGet("/api/video/room/photo?room=falf&slot=abc")).status, 404);
  });

  await t("signed out: nobody's photo, until they are on air; then only theirs", async () => {
    g.__who = undefined;
    assert.equal((await photoGet(p2Url)).status, 404);
    g.__who = "user_mod";
    const slot2 = (await board("falf")).find((p) => p.slot === 2)!;
    const res = await feature.POST(
      new Request(`${BASE}/api/video/feature?room=falf`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        // A photo in the request is not taken: the server looks it up.
        body: JSON.stringify({ streamId: slot2.streamId, label: slot2.name, country: "Nigeria", photo: "/api/video/room/photo?room=falf&slot=1&v=x" }),
      }),
    );
    const j = await res.json();
    assert.equal(j.featured.photo, p2Url, "the featured state carries their photo");
    g.__who = undefined;
    assert.equal((await photoGet(p2Url)).status, 200, "the person on air");
    assert.equal((await photoGet(p1Url)).status, 404, "anyone else");
    assert.equal((await photoGet("/api/video/room/photo?room=falf&slot=3")).status, 404, "anyone else, without a version");
  });

  await t("featuring someone with no photo carries none, whatever the request says", async () => {
    g.__who = "user_mod";
    const slot4 = (await board("falf")).find((p) => p.slot === 4)!;
    const res = await feature.POST(
      new Request(`${BASE}/api/video/feature?room=falf`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ streamId: slot4.streamId, label: slot4.name, photo: p1Url }),
      }),
    );
    assert.equal((await res.json()).featured.photo, undefined);
  });

  await t("the roster download gives the Word table's columns back, with the codes", async () => {
    g.__who = "user_admin";
    const res = await roster.GET(new Request(`${BASE}/api/video/room/roster?room=falf`));
    assert.equal(res.status, 200);
    const wb = XLSX.read(Buffer.from(await res.arrayBuffer()), { type: "buffer" });
    const rows = XLSX.utils.sheet_to_json<string[]>(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: "" });
    const header = rows.find((r) => r.includes("NAME"))!.map(String);
    for (const col of ["S/N", "NAME", "AGE", "COUNTRY", "PASSCODE"]) assert.ok(header.includes(col), `${col} in ${header}`);
    assert.ok(rows.some((r) => r.includes("Tobi Johnson") && r.includes("Nigeria")));
  });

  console.log("roster photos: re-uploads, deletes, resets");
  await t("a Word re-upload replaces a changed picture, drops a removed one, and leaves an unchanged one alone", async () => {
    const before = await stored("falf");
    const putsBefore = puts();
    const r = await upload(
      "falf",
      await awardsDocx([
        { name: "Precious Nataka", age: "24", country: "Uganda", photo: pic(11) },
        { name: "Arum David", age: "24", country: "Nigeria" },
        { name: "Tobi Johnson", age: "25", country: "Nigeria", photo: pic(3) },
      ]),
      "FALF_AWARDS.docx",
      DOCX,
    );
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const after = await stored("falf");
    assert.notEqual(after[1], before[1], "slot 1: a new picture");
    assert.ok(!inBucket(before[1]), "the old picture is out of storage");
    assert.equal(after[2], undefined, "slot 2: no picture any more");
    assert.ok(!inBucket(before[2]));
    assert.equal(after[3], before[3], "slot 3: the same picture");
    assert.equal(puts() - putsBefore, 1, "only the changed picture was stored");
  });

  await t("a spreadsheet upload renames people and leaves their photos as they are", async () => {
    const before = await stored("falf");
    const r = await upload("falf", xlsxOf([["S/N", "NAME", "COUNTRY"], [1, "Precious V. Nataka", "Uganda"]]), "fix.xlsx", XLSX_MIME);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.photos, undefined);
    assert.deepEqual(await stored("falf"), before);
  });

  await t("appended, a Word roster's photos go to the slots its rows landed in", async () => {
    const r = await upload(
      "falf",
      await awardsDocx([
        { sn: "01", name: "Late Entry One", age: "22", country: "Ghana", photo: pic(21) },
        { sn: "02", name: "Late Entry Two", age: "23", country: "Chad", photo: pic(22) },
      ]),
      "late.docx",
      DOCX,
      true,
    );
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.slotStart, r.body.slotEnd], [4, 5]);
    const keys = await stored("falf");
    assert.deepEqual(Buffer.from(g.__r2Bytes!.get(keys[4])!), pic(21));
    assert.deepEqual(Buffer.from(g.__r2Bytes!.get(keys[5])!), pic(22));
    assert.ok(keys[1], "the first upload's photos stay");
  });

  await t("a picture that cannot be stored is counted; the name still goes in", async () => {
    await codes.mintCodes("partial", 2);
    g.__r2PutFails = true;
    try {
      const r = await upload("partial", await awardsDocx([{ name: "Ada", age: "20", country: "Togo", photo: pic(31) }]), "p.docx", DOCX);
      assert.equal(r.status, 200);
      assert.deepEqual([r.body.updated, r.body.photos, r.body.photosFailed], [1, 0, 1]);
    } finally {
      g.__r2PutFails = false;
    }
    assert.deepEqual(await stored("partial"), {});
    assert.equal((await codes.listCodes("partial"))[0].name, "Ada");
  });

  await t("deleting a person takes their photo out of storage", async () => {
    const key = (await stored("falf"))[5];
    const res = await participant.DELETE(new Request(`${BASE}/api/video/room/roster/participant?room=falf&slot=5`, { method: "DELETE" }));
    assert.equal(res.status, 200);
    assert.equal((await stored("falf"))[5], undefined);
    assert.ok(!inBucket(key));
  });

  await t("resetting the names takes every photo out of storage", async () => {
    const keys = Object.values(await stored("falf"));
    assert.ok(keys.length >= 2);
    const res = await roster.DELETE(new Request(`${BASE}/api/video/room/roster?room=falf&scope=names`, { method: "DELETE" }));
    assert.equal(res.status, 200);
    assert.deepEqual(await stored("falf"), {});
    for (const k of keys) assert.ok(!inBucket(k), k);
    assert.ok((await board("falf")).every((p) => !p.photo));
  });

  await t("wiping the room takes every photo out of storage", async () => {
    await upload("falf", first, "FALF_AWARDS.docx", DOCX);
    const keys = Object.values(await stored("falf"));
    assert.equal(keys.length, 3);
    const res = await roster.DELETE(new Request(`${BASE}/api/video/room/roster?room=falf&scope=wipe`, { method: "DELETE" }));
    assert.equal(res.status, 200);
    assert.deepEqual(await stored("falf"), {});
    for (const k of keys) assert.ok(!inBucket(k), k);
  });

  await t("photos off on screens (the default): still stored, but no board, on-air state or photo link shows one", async () => {
    await upload("falf", first, "FALF_AWARDS.docx", DOCX);
    assert.equal(Object.keys(await stored("falf")).length, 3, "the upload still keeps them");
    const who = g.__who;
    g.__who = "user_mod";
    const on = await board("falf");
    const url = on.find((p) => p.slot === 2)!.photo!;
    assert.ok(url, "on: the board carries it");

    delete process.env.ROSTER_PHOTOS_ON_SCREENS;
    try {
      const off = await board("falf");
      assert.ok(off.every((p) => p.photo === undefined), "off: no photo on any participant");
      assert.equal(off.find((p) => p.slot === 2)!.meta?.country, "Nigeria", "name and country still there");
      assert.equal((await photoGet(url)).status, 404, "off: the photo link answers 404, even signed in");
      const res = await feature.POST(
        new Request(`${BASE}/api/video/feature?room=falf`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ streamId: off.find((p) => p.slot === 2)!.streamId, label: "Arum David" }),
        }),
      );
      assert.equal((await res.json()).featured.photo, undefined, "off: on air carries no photo");
    } finally {
      process.env.ROSTER_PHOTOS_ON_SCREENS = "1";
      g.__who = who;
    }
  });

  await t("a broken .docx is refused with the reason, and nothing is named", async () => {
    await codes.mintCodes("broken", 2);
    const r = await upload("broken", Buffer.concat([Buffer.from("PK\x03\x04"), Buffer.alloc(2000, 1)]), "list.docx", DOCX);
    assert.equal(r.status, 400);
    assert.match(r.body.error, /could not be opened as a Word document/);
    assert.ok((await codes.listCodes("broken")).every((c) => c.name.startsWith("Child ")));
  });

  console.log(`\n${n} checks passed`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
