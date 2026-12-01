// src/lib/kvList.ts
//
// Reading and writing a whole Redis list in pieces.
//
// Upstash refuses any request or reply over 10 MB ("ERR max request size
// exceeded"). One meeting's attendance list passed that: saregionalmeeting
// held 74,969 rows (15.5 MB) by 30 Nov 2026, from about 8,000 joins and
// leaves a session, twice a week. From then on every LRANGE 0 -1 of it
// failed. The owner's meeting report came back empty (listAttendance caught
// the error and returned nothing), and the nightly backup stopped on 30 Nov.
// The same read was in the trash snapshot, a person's data export and their
// erasure, whose rewrite also sent the whole list back in one RPUSH.
//
// Lists are read LIST_CHUNK items at a time, each piece its own await, so
// even a client that pipelines what is sent together sends each piece apart.

/** Items per request: a few hundred KB of attendance rows, far under 10 MB. */
export const LIST_CHUNK = 2000;

type ListReader = {
  llen(key: string): Promise<number>;
  lrange(key: string, start: number, stop: number): Promise<unknown[]>;
};
type ListWriter = { rpush(key: string, ...items: unknown[]): Promise<number> };

/**
 * Every item of a list, head first, as LRANGE 0 -1 would return it. Items
 * pushed while it reads may be included; none present at the start are
 * missed, since lists here only grow at the tail.
 */
export async function readList(client: ListReader, key: string, chunk = LIST_CHUNK): Promise<unknown[]> {
  const n = Number(await client.llen(key)) || 0;
  const out: unknown[] = [];
  for (let i = 0; i < n; i += chunk) {
    const part = (await client.lrange(key, i, i + chunk - 1)) ?? [];
    for (const x of part) out.push(x);
  }
  return out;
}

/** RPUSH of many items, chunk by chunk, in order. */
export async function pushList(client: ListWriter, key: string, items: unknown[], chunk = LIST_CHUNK): Promise<void> {
  for (let i = 0; i < items.length; i += chunk) {
    await client.rpush(key, ...items.slice(i, i + chunk));
  }
}
