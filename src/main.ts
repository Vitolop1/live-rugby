// One collection pass: read candidate matches, ask every source, apply the rules, write.
// DRY_RUN=1 reads everything and prints the decisions without writing.
import fs from "node:fs";
import {chromium} from "playwright";
import {applyDecision, connect, readCandidates} from "./db.ts";
import {reconcile} from "./reconcile.ts";
import {loadPending, savePending} from "./pending.ts";
import {readFlashscore} from "./sources/flashscore.ts";
import {readSofascore} from "./sources/sofascore.ts";
import {readWorldRugby} from "./sources/worldrugby.ts";
import type {Reading, SourceResult} from "./types.ts";

async function main() {
  // PROBE=1: read-only check of sources and matching against recent matches. Never writes.
  const probe = process.env.PROBE === "1";
  const dryRun = probe || process.env.DRY_RUN === "1";
  const startedAt = new Date();
  const now = startedAt.toISOString();
  const db = connect();
  const candidates = await readCandidates(db, startedAt.getTime(), probe);
  const report: Record<string, unknown> = {startedAt: now, dryRun, probe, candidates: candidates.length};
  console.log(`Candidates: ${candidates.length}`);
  if (!candidates.length) { finish(report, "idle"); return; }

  const browser = await chromium.launch({headless: true});
  let results: SourceResult[];
  try {
    // Independent sources: one failing never blocks the others.
    const settled = await Promise.allSettled([
      readFlashscore(browser, candidates, now),
      readSofascore(browser, candidates, now),
      readWorldRugby(candidates, now),
    ]);
    const names = ["flashscore", "sofascore", "world-rugby"] as const;
    results = settled.map((s, i) => s.status === "fulfilled" ? s.value
      : {source: names[i], ok: false, error: String(s.reason), readings: new Map<number, Reading>()});
  } finally { await browser.close().catch(() => {}); }

  report.sources = results.map(r => ({source: r.source, ok: r.ok, matched: r.readings.size, error: r.error ?? null}));
  for (const r of results) console.log(`Source ${r.source}: ${r.ok ? "ok" : "FAILED"}, matched ${r.readings.size}${r.error ? ` (${r.error})` : ""}`);

  const pending = loadPending(startedAt.getTime());
  const decisions = [];
  let written = 0, failures = 0;
  for (const c of candidates) {
    const readings = results.map(r => r.readings.get(c.id)).filter((r): r is Reading => !!r);
    // In a probe the database row may already be final; judge the readings as if it were live.
    const d = reconcile(probe ? {...c, status: "LIVE"} : c, readings, now, pending.get(c.id) ?? null);
    if (d.pending) pending.set(c.id, d.pending); else if (d.pending === null) pending.delete(c.id);
    let applied = false;
    if (!dryRun && d.outcome === "write") {
      try { applied = await applyDecision(db, d); if (applied) written++; }
      catch (e) { failures++; console.log(`WARN ${e instanceof Error ? e.message : e}`); }
    }
    decisions.push({id: c.id, match: `${c.homeName} v ${c.awayName}`, readings, decision: d.outcome, reason: d.reason, write: d.write, applied});
    console.log(`#${c.id} ${c.homeName} v ${c.awayName} | db ${c.status} ${c.homeScore}-${c.awayScore} | ${readings.map(r => `${r.source} ${r.status} ${r.homeScore}-${r.awayScore}${r.minute != null ? ` ${r.minute}'` : ""}`).join(" | ") || "no source matched"}`);
    console.log(`#${c.id} ${c.homeName} v ${c.awayName}: ${d.outcome} (${d.reason})${d.write ? ` -> ${d.write.status} ${d.write.home_score}-${d.write.away_score}${d.write.minute != null ? ` ${d.write.minute}'` : ""} [${d.write.source}]${applied ? " applied" : dryRun ? " (dry run)" : " not applied"}` : ""}`);
  }
  // A dry run or probe must not advance the 10-minute clock of a real pass.
  if (!dryRun) savePending(pending);
  Object.assign(report, {written, failures, decisions, pendingFinals: Object.fromEntries(pending)});
  const allDown = results.every(r => !r.ok);
  finish(report, allDown ? "all-sources-down" : failures ? "degraded" : "completed");
  if (allDown || failures) process.exitCode = 1;
}

function finish(report: Record<string, unknown>, status: string) {
  report.status = status;
  report.finishedAt = new Date().toISOString();
  fs.mkdirSync("logs", {recursive: true});
  fs.writeFileSync("logs/run.json", JSON.stringify(report, null, 2) + "\n");
  console.log(`Run status: ${status}`);
}

main().catch(e => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; });
