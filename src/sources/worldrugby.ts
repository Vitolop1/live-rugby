// World Rugby (official). Public match feed behind world.rugby. Covers international
// fixtures; club competitions mostly do not appear here. Official: a final it reports is
// published without needing a second source.
import type {Candidate, MatchStatus, Reading, SourceResult} from "../types.ts";
import {findCandidate} from "../names.ts";

const API = "https://api.wr-rims-prod.pulselive.com/rugby/v3";
const SPORTS = ["mru", "wru"]; // men's and women's fifteens

type WrMatch = {
  matchId?: string; status?: string;
  teams?: {name?: string}[]; scores?: number[];
  time?: {millis?: number}; clock?: {secs?: number};
};

/** Source status code → status. Unknown codes are never published. */
export function wrStatus(code: unknown): MatchStatus | null {
  const c = String(code ?? "").toUpperCase();
  if (c === "C") return "FT";
  if (c === "U") return "NS";
  if (c === "LHT" || c === "HT") return "HT";
  if (c === "L" || /^L(1|2|ET|X|\d)/.test(c)) return "LIVE";
  return null;
}

const score = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null;

export function wrReadings(matches: readonly WrMatch[], candidates: readonly Candidate[], now: string): Map<number, Reading> {
  const out = new Map<number, Reading>();
  for (const m of matches) {
    const status = wrStatus(m.status);
    const home = m.teams?.[0]?.name, away = m.teams?.[1]?.name;
    if (!status || !home || !away || typeof m.time?.millis !== "number") continue;
    const c = findCandidate(candidates, home, away, m.time.millis);
    if (!c || out.has(c.id)) continue;
    const secs = m.clock?.secs;
    out.set(c.id, {
      source: "world-rugby", official: true, status,
      homeScore: status === "NS" ? null : score(m.scores?.[0]),
      awayScore: status === "NS" ? null : score(m.scores?.[1]),
      minute: status === "LIVE" && typeof secs === "number" && secs > 0 ? Math.floor(secs / 60) : null,
      observedAt: now, ref: `world-rugby:${m.matchId}`,
    });
  }
  return out;
}

export async function readWorldRugby(candidates: readonly Candidate[], now: string, read: typeof fetch = fetch): Promise<SourceResult> {
  const days = candidates.map(c => c.matchDate).sort();
  if (!days.length) return {source: "world-rugby", ok: true, readings: new Map()};
  // The feed answers 400 when start and end are the same day: always ask for at least two days.
  const from = days[0], to = new Date(Date.parse(`${days[days.length - 1]}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
  const matches: WrMatch[] = [];
  const errors: string[] = [];
  // Variants tried in order; the first that answers is used. sport=mrs is the form the
  // website already uses for Sevens; the fifteens code is not documented.
  const variants = [...SPORTS.map(sp => `sport=${sp}`), ""];
  let answered = 0;
  for (const v of variants) {
    if (v === "" && answered) break;
    try {
      const res = await read(`${API}/match?startDate=${from}&endDate=${to}&sort=asc&pageSize=100&page=0${v ? `&${v}` : ""}`, {
        headers: {Accept: "application/json", "User-Agent": "live-rugby/1.0"}, signal: AbortSignal.timeout(10000),
      });
      if (process.env.PROBE === "1") console.log(`  world-rugby [${v || "no sport"}] ${from}..${to} HTTP ${res.status}${res.ok ? "" : ` ${(await res.clone().text().catch(() => "")).slice(0, 150)}`}`);
      if (!res.ok) throw Error(`HTTP ${res.status}`);
      const body = await res.json() as {content?: WrMatch[]};
      matches.push(...(body.content ?? []));
      answered++;
    } catch (e) { errors.push(`${v || "no sport"}: ${e instanceof Error ? e.message : e}`); }
  }
  return {source: "world-rugby", ok: answered > 0, error: errors.join("; ") || undefined, readings: wrReadings(matches, candidates, now)};
}
