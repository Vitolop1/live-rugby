export type MatchStatus = "NS" | "LIVE" | "HT" | "FT" | "CANC";
export type SourceName = "flashscore" | "sofascore" | "world-rugby";

/** A match the database expects to be about to start, in play or just finished. */
export type Candidate = {
  id: number;
  status: MatchStatus | null;
  matchDate: string; // YYYY-MM-DD (UTC)
  kickoffTime: string | null; // HH:MM[:SS] (UTC)
  homeName: string | null;
  awayName: string | null;
  homeScore: number | null;
  awayScore: number | null;
  minute: number | null;
  updatedAt: string | null;
  sourceUrl: string | null;
  sourceEventKey: string | null;
};

/** One source's reading of one match. Everything here is copied from the source. */
export type Reading = {
  source: SourceName;
  official: boolean;
  status: MatchStatus;
  homeScore: number | null;
  awayScore: number | null;
  minute: number | null;
  observedAt: string; // when we read it (ISO)
  ref: string; // source identifier, e.g. event id or URL
};

/** A final seen from a single unofficial source, kept between passes. */
export type PendingFinal = {source: string; homeScore: number; awayScore: number; firstSeen: string};

/** What the collector decided for one match. `write` is null when nothing may be published. */
export type Decision = {
  matchId: number;
  outcome: "write" | "skip";
  reason: string;
  write: {
    status: MatchStatus;
    home_score: number | null;
    away_score: number | null;
    minute: number | null;
    source: string;
    updated_at: string;
  } | null;
  /** Set when a single-source final must be remembered for the next pass; null clears it. */
  pending?: PendingFinal | null;
};

/** A source returns the readings it could attach to candidates, keyed by candidate id. */
export type SourceResult = {
  source: SourceName;
  ok: boolean;
  error?: string;
  readings: Map<number, Reading>;
};
