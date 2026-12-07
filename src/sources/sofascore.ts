// Sofascore (fallback). Reads the day's rugby events from the JSON used by its public
// website, through the same headless browser (plain server requests are often refused).
// Events are tied to database matches by team names + kickoff (±45 min), never guessed.
import type {Browser} from "playwright";
import type {Candidate, MatchStatus, Reading, SourceResult} from "../types.ts";
import {findCandidate} from "../names.ts";

type SofaEvent = {
  id?: number; startTimestamp?: number;
  homeTeam?: {name?: string}; awayTeam?: {name?: string};
  homeScore?: {current?: number}; awayScore?: {current?: number};
  status?: {type?: string; description?: string; code?: number};
  time?: {currentPeriodStartTimestamp?: number; initial?: number};
};

export function sofaStatus(e: SofaEvent): MatchStatus | null {
  const type = e.status?.type, desc = String(e.status?.description ?? "").toLowerCase();
  if (type === "finished") return "FT";
  if (type === "canceled") return "CANC";
  if (type === "notstarted" || type === "postponed") return "NS";
  if (type === "inprogress") return /halftime|half time|pause|break/.test(desc) ? "HT" : "LIVE";
  return null; // unknown codes are never published
}

const score = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null;

export function sofaReadings(events: readonly SofaEvent[], candidates: readonly Candidate[], now: string): Map<number, Reading> {
  const out = new Map<number, Reading>();
  for (const e of events) {
    const status = sofaStatus(e);
    if (!status || !e.homeTeam?.name || !e.awayTeam?.name || typeof e.startTimestamp !== "number") continue;
    const c = findCandidate(candidates, e.homeTeam.name, e.awayTeam.name, e.startTimestamp * 1000);
    if (!c || out.has(c.id)) continue;
    out.set(c.id, {
      source: "sofascore", official: false, status,
      homeScore: status === "NS" ? null : score(e.homeScore?.current),
      awayScore: status === "NS" ? null : score(e.awayScore?.current),
      // Sofascore exposes no minute, only period start times. Computing one from the clock
      // would be invented data, so the minute stays empty.
      minute: null,
      observedAt: now, ref: `sofascore:${e.id}`,
    });
  }
  return out;
}

export async function readSofascore(browser: Browser, candidates: readonly Candidate[], now: string): Promise<SourceResult> {
  const days = [...new Set(candidates.map(c => c.matchDate))];
  const events: SofaEvent[] = [];
  const errors: string[] = [];
  const ctx = await browser.newContext({locale: "en-US"});
  try {
    for (const day of days) {
      try {
        const res = await ctx.request.get(`https://api.sofascore.com/api/v1/sport/rugby/scheduled-events/${day}`, {
          headers: {Accept: "application/json", Referer: "https://www.sofascore.com/"}, timeout: 15000,
        });
        if (!res.ok()) throw Error(`HTTP ${res.status()}`);
        const body = await res.json() as {events?: SofaEvent[]};
        events.push(...(body.events ?? []));
      } catch (e) { errors.push(`${day}: ${e instanceof Error ? e.message : e}`); }
    }
  } finally { await ctx.close().catch(() => {}); }
  return {source: "sofascore", ok: errors.length < days.length || !days.length, error: errors.join("; ") || undefined, readings: sofaReadings(events, candidates, now)};
}
