// The meeting transcript as one piece of text, for "Copy all" and "Download"
// in the room's Transcript panel (src/components/MeetingTranscript.tsx).

export interface TranscriptLine {
  id: string;
  speaker: string;
  text: string;
  ts: number;
}

/**
 * The server's transcript plus any sentence this page heard that the server
 * does not have yet (pages send theirs every 10 s), or that this page loaded
 * before the server dropped it to make room in a long meeting. Oldest first,
 * each once.
 */
export function mergeTranscript(server: readonly TranscriptLine[], local: readonly TranscriptLine[]): TranscriptLine[] {
  const seen = new Set(server.map((l) => l.id));
  const extra = local.filter((l) => !seen.has(l.id));
  return [...server, ...extra].sort((a, b) => a.ts - b.ts);
}

function clock(ts: number, timeZone?: string): string {
  return new Date(ts).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone });
}

/** "[14:05] Ada: Welcome." — one line per sentence, ready to paste. */
export function transcriptText(lines: readonly TranscriptLine[], opts: { timeZone?: string } = {}): string {
  return lines
    .map((l) => {
      const who = l.speaker.trim();
      return `[${clock(l.ts, opts.timeZone)}] ${who ? `${who}: ` : ""}${l.text.trim()}`;
    })
    .join("\n");
}
