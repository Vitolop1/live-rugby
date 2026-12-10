// The publishing rules. Pure function, fully unit-tested.
//
// 1. A finished match (FT) in the database is never touched again: it cannot go back to live.
// 2. Live data (LIVE/HT): use what the working sources say. If they agree, publish. If they
//    disagree on the score, the official source wins; otherwise the reading with the more
//    advanced clock wins (it is the more recent one). If that still does not decide, publish
//    nothing.
// 3. Final (FT) or cancellation (CANC): publish only if an official source says so, or if two
//    different sources report the same final score. Two finals that disagree publish nothing:
//    the match then ages into "Sin confirmar" on the site until the sources agree.
//    A final from one unofficial source, with no other source contradicting it, is published
//    once that same source has kept reporting the same final score for STABLE_FINAL_MS
//    (owner's decision, 7/12/2026: with only one working source, finals would otherwise wait hours).
// 4. A "not started" reading never overwrites a match that is already live.
// 5. Nothing is invented: no score, minute or status that no source reported.
import type {Candidate, Decision, PendingFinal, Reading} from "./types.ts";

export const STABLE_FINAL_MS = 10 * 60000;

const ACTIVE = new Set(["LIVE", "HT"]);
const sameScore = (a: Reading, b: Reading) => a.homeScore === b.homeScore && a.awayScore === b.awayScore;
const hasScore = (r: Reading) => Number.isInteger(r.homeScore) && Number.isInteger(r.awayScore);

function skip(c: Candidate, reason: string): Decision {
  return {matchId: c.id, outcome: "skip", reason, write: null};
}

function write(c: Candidate, r: Reading, sources: string, reason: string, now: string): Decision {
  return {
    matchId: c.id, outcome: "write", reason,
    write: {
      status: r.status,
      home_score: r.status === "NS" || r.status === "CANC" ? null : r.homeScore,
      away_score: r.status === "NS" || r.status === "CANC" ? null : r.awayScore,
      minute: r.status === "LIVE" ? r.minute : null,
      source: sources,
      updated_at: now,
    },
  };
}

export function reconcile(c: Candidate, readings: readonly Reading[], now: string, pending: PendingFinal | null = null): Decision {
  if (c.status === "FT") return skip(c, "already final");
  if (!readings.length) return skip(c, "no source reading");

  // --- Final / cancellation ------------------------------------------------------------
  const finals = readings.filter(r => r.status === "FT" && hasScore(r));
  const cancels = readings.filter(r => r.status === "CANC");
  const officialFinal = finals.find(r => r.official);
  if (officialFinal) return write(c, officialFinal, officialFinal.source, "final confirmed by official source", now);
  const officialCancel = cancels.find(r => r.official);
  if (officialCancel) return write(c, officialCancel, officialCancel.source, "cancellation confirmed by official source", now);
  for (let i = 0; i < finals.length; i++) {
    for (let j = i + 1; j < finals.length; j++) {
      if (finals[i].source !== finals[j].source && sameScore(finals[i], finals[j])) {
        return write(c, finals[i], `${finals[i].source}+${finals[j].source}`, "final confirmed by two sources", now);
      }
    }
  }
  if (cancels.length >= 2 && new Set(cancels.map(r => r.source)).size >= 2) {
    return write(c, cancels[0], cancels.map(r => r.source).join("+"), "cancellation confirmed by two sources", now);
  }
  if (finals.length === 1 && !cancels.length && readings.every(r => r === finals[0] || r.status === "NS" && r.homeScore == null)) {
    // One unofficial final and nobody saying otherwise (a source that lost the match is ignored,
    // one still showing it live or with another score is a contradiction).
    const f = finals[0];
    const same = pending && pending.source === f.source && pending.homeScore === f.homeScore && pending.awayScore === f.awayScore;
    const firstSeen = same ? pending!.firstSeen : now;
    if (Date.parse(now) - Date.parse(firstSeen) >= STABLE_FINAL_MS) {
      return {...write(c, f, f.source, "final from one source, stable for 10 minutes", now), pending: null};
    }
    return {...skip(c, "final reported by one unofficial source only: waiting until it is stable for 10 minutes"),
      pending: {source: f.source, homeScore: f.homeScore!, awayScore: f.awayScore!, firstSeen}};
  }
  if (finals.length || cancels.length || readings.some(r => r.status === "FT")) {
    return {...skip(c, finals.length > 1 ? "sources disagree on the final score" : "a source reports a final but another contradicts it: waiting"), pending: null};
  }

  // --- Live ------------------------------------------------------------------------------
  const live = readings.filter(r => ACTIVE.has(r.status) && hasScore(r));
  if (live.length) {
    // Agreement first: when every source has the same score, the most advanced clock is the
    // most recent reading (the official feed's clock was seen lagging minutes behind).
    if (live.every(r => sameScore(r, live[0]) && r.status === live[0].status)) {
      // Agreement: prefer the reading that carries a minute, then the most advanced one.
      const best = [...live].sort((a, b) => (b.minute ?? -1) - (a.minute ?? -1))[0];
      return write(c, best, live.map(r => r.source).join("+"), "live, sources agree", now);
    }
    const official = live.find(r => r.official);
    if (official) return write(c, official, official.source, "live, sources disagree: official source wins", now);
    const withMinute = live.filter(r => r.minute != null).sort((a, b) => b.minute! - a.minute!);
    if (withMinute.length >= 2 && withMinute[0].minute! > withMinute[1].minute!) {
      return write(c, withMinute[0], withMinute[0].source, "live, sources disagree: most advanced clock wins", now);
    }
    return skip(c, "live sources disagree on the score and none is clearly more recent");
  }

  // --- Not started -----------------------------------------------------------------------
  if (c.status && ACTIVE.has(c.status)) return skip(c, "source says not started but match is live: keep last reading");
  const ns = readings.find(r => r.status === "NS");
  if (ns) return skip(c, "not started yet");
  return skip(c, "no usable reading");
}
