// Database access. Reads only matches that are about to start, in play or just finished,
// and writes with guards inside the UPDATE itself:
//  - a FT row is never changed to a non-final state;
//  - an older reading never overwrites a newer one (updated_at check);
//  - a LIVE/HT row is never written back to NS.
import {createClient, type SupabaseClient} from "@supabase/supabase-js";
import type {Candidate, Decision, MatchStatus} from "./types.ts";

type Row = {
  id: number; status: MatchStatus | null; match_date: string; kickoff_time: string | null;
  home_team_id: number | null; away_team_id: number | null; home_score: number | null; away_score: number | null;
  minute: number | null; updated_at: string | null; source_url: string | null; source_event_key: string | null;
};

export function connect(): SupabaseClient {
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw Error("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");
  return createClient(url, key, {auth: {persistSession: false}});
}

/** Same window as the website's live clock: LIVE/HT, or NS from 15 min before to 180 min after kickoff. */
export function isCandidate(row: {status: string | null; match_date: string; kickoff_time: string | null}, now: number): boolean {
  if (row.status === "FT" || row.status === "CANC") return false;
  if (row.status === "LIVE" || row.status === "HT") return true;
  if (!row.kickoff_time) return false;
  const t = row.kickoff_time.length === 5 ? `${row.kickoff_time}:00` : row.kickoff_time;
  const k = Date.parse(`${row.match_date}T${t}Z`);
  return Number.isFinite(k) && now - k >= -15 * 60000 && now - k <= 180 * 60000;
}

/**
 * probe=true: every match of yesterday and today that has a kickoff, finished ones included.
 * Used only by the read-only probe that checks sources and matching outside match time.
 */
export async function readCandidates(db: SupabaseClient, now: number, probe = false): Promise<Candidate[]> {
  const day = (o: number) => new Date(now + o * 86400000).toISOString().slice(0, 10);
  const {data, error} = await db.from("matches")
    .select("id,status,match_date,kickoff_time,home_team_id,away_team_id,home_score,away_score,minute,updated_at,source_url,source_event_key")
    .gte("match_date", day(probe ? -Math.max(1, Number(process.env.PROBE_DAYS) || 1) : -1)).lte("match_date", probe ? day(0) : day(1)).not("status", "in", probe ? "(CANC)" : "(FT,CANC)").order("id").limit(1000);
  if (error) throw Error(`Read matches failed: ${error.message}`);
  const rows = ((data ?? []) as Row[]).filter(r => probe ? !!r.kickoff_time && Date.parse(`${r.match_date}T${r.kickoff_time}Z`) <= now : isCandidate(r, now));
  const teamIds = [...new Set(rows.flatMap(r => [r.home_team_id, r.away_team_id]).filter((v): v is number => Number.isInteger(v)))];
  const names = new Map<number, string>();
  if (teamIds.length) {
    const {data: teams, error: teamError} = await db.from("teams").select("id,name").in("id", teamIds);
    if (teamError) throw Error(`Read teams failed: ${teamError.message}`);
    for (const t of (teams ?? []) as {id: number; name: string}[]) names.set(t.id, t.name);
  }
  return rows.map(r => ({
    id: r.id, status: r.status, matchDate: r.match_date, kickoffTime: r.kickoff_time,
    homeName: r.home_team_id != null ? names.get(r.home_team_id) ?? null : null,
    awayName: r.away_team_id != null ? names.get(r.away_team_id) ?? null : null,
    homeScore: r.home_score, awayScore: r.away_score, minute: r.minute, updatedAt: r.updated_at,
    sourceUrl: r.source_url, sourceEventKey: r.source_event_key,
  }));
}

export async function applyDecision(db: SupabaseClient, d: Decision): Promise<boolean> {
  if (d.outcome !== "write" || !d.write) return false;
  const w = d.write;
  if ((w.status === "LIVE" || w.status === "HT" || w.status === "FT") &&
      ![w.home_score, w.away_score].every(v => Number.isSafeInteger(v) && (v as number) >= 0)) {
    throw Error(`Refusing to write ${w.status} without a valid score (match ${d.matchId})`);
  }
  let q = db.from("matches").update(w).eq("id", d.matchId).or(`updated_at.is.null,updated_at.lte.${w.updated_at}`);
  if (w.status !== "FT") q = q.neq("status", "FT");
  if (w.status === "NS") q = q.neq("status", "LIVE").neq("status", "HT");
  const {data, error} = await q.select("id");
  if (error) throw Error(`Update match ${d.matchId} failed: ${error.message}`);
  return !!data?.length;
}
