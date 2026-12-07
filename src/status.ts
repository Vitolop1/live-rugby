import type {MatchStatus} from "./types.ts";

/**
 * Turns a Flashscore row status text ("2nd Half 57", "Half Time", "Finished", "15:30"...)
 * into a status and a minute. Only explicit source text counts: a kickoff time passing
 * never makes a match live, and a minute is never computed from the clock.
 */
export function parseFlashscoreStatus(
  raw: string,
  hasScore: boolean,
  page: "live" | "results",
): {status: MatchStatus; minute: number | null} {
  const s = (raw || "").toUpperCase().replace(/\s+/g, " ").trim();
  if (/POSTP|DELAY/.test(s)) return {status: "NS", minute: null};
  if (/CANC|ABAND|\bABD\b|WALK.?OVER|\bWO\b/.test(s)) return {status: "CANC", minute: null};
  if (/\bFT\b|^FINAL\b|FINISHED|FULL TIME|AFTER EXTRA TIME|\bAET\b|AFTER PENALTIES|AWARDED/.test(s)) {
    return {status: "FT", minute: null};
  }
  if (/\bHT\b|HALF TIME|HALF-TIME|BREAK/.test(s)) return {status: "HT", minute: null};
  const half = s.match(/(?:1ST HALF|FIRST HALF|2ND HALF|SECOND HALF|EXTRA TIME|LIVE)\s*(\d{1,3})\b|\b(\d{1,3})\s*(?:1ST HALF|FIRST HALF|2ND HALF|SECOND HALF)\b/);
  if (half) {
    const minute = Number(half[1] ?? half[2]);
    if (minute > 0 && minute <= 130) return {status: "LIVE", minute};
  }
  const tick = s.match(/(?:^|\s)(\d{1,3})(?:\s*\+\s*(\d{1,2}))?\s*['’′](?=\s|$)/);
  if (tick) return {status: "LIVE", minute: Number(tick[1]) + Number(tick[2] ?? 0)};
  if (page === "live" && /^\d{1,3}$/.test(s)) {
    const minute = Number(s);
    if (minute > 0 && minute <= 130) return {status: "LIVE", minute};
  }
  if (/LIVE|1ST HALF|2ND HALF|SECOND HALF/.test(s)) return {status: "LIVE", minute: null};
  // A results page row with a score and no other status is a finished match.
  if (page === "results" && hasScore) return {status: "FT", minute: null};
  return {status: "NS", minute: null};
}

export function parseScore(text: string | null | undefined): number | null {
  const t = String(text ?? "").trim();
  return /^\d{1,3}$/.test(t) ? Number(t) : null;
}
