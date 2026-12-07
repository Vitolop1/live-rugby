// Team identity across sources. Deliberately conservative: a reading that cannot be
// tied to exactly one candidate is dropped, never guessed.
import type {Candidate} from "./types.ts";

const NOISE = new Set(["rugby", "club", "rc", "fc", "rfc", "ru", "union", "the", "de", "du", "la", "le", "les", "sa", "xv"]);

export function normalizeName(name: string | null | undefined): string[] {
  return String(name ?? "")
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ")
    .split(" ").filter(t => t && !NOISE.has(t));
}

/** True when two team names very likely denote the same team. */
export function sameTeam(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = normalizeName(a), y = normalizeName(b);
  if (!x.length || !y.length) return false;
  const jx = x.join(" "), jy = y.join(" ");
  if (jx === jy) return true;
  // "Toulon" vs "RC Toulonnais" is not handled on purpose; "Stade Toulousain" vs "Toulouse" neither.
  const short = x.length <= y.length ? x : y, long = x.length <= y.length ? y : x;
  const shared = short.filter(t => long.includes(t)).length;
  return shared === short.length && shared >= 1 && short.join("").length >= 4;
}

export function kickoffMs(c: Pick<Candidate, "matchDate" | "kickoffTime">): number {
  if (!c.kickoffTime) return NaN;
  const t = c.kickoffTime.length === 5 ? `${c.kickoffTime}:00` : c.kickoffTime;
  return Date.parse(`${c.matchDate}T${t}Z`);
}

/**
 * Finds the single candidate with the same home and away team (same orientation)
 * starting within `windowMin` minutes of `startMs`. Returns null when zero or several match.
 */
export function findCandidate(
  candidates: readonly Candidate[],
  home: string, away: string, startMs: number | null, windowMin = 45,
): Candidate | null {
  const hits = candidates.filter(c => {
    if (!sameTeam(c.homeName, home) || !sameTeam(c.awayName, away)) return false;
    if (startMs == null) return false;
    const k = kickoffMs(c);
    return Number.isFinite(k) && Math.abs(k - startMs) <= windowMin * 60000;
  });
  return hits.length === 1 ? hits[0] : null;
}

/** Flashscore event id stored in the database key ("<competition>-flashscore-<id>", lowercased). */
export function flashscoreIdFromKey(key: string | null): string | null {
  const m = key?.match(/-flashscore-([a-z0-9]+)$/i);
  return m ? m[1].toLowerCase() : null;
}
