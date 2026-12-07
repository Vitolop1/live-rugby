// Flashscore (primary). Opens the public competition pages (/live and /results) in a
// headless browser and reads the match rows. A row is tied to a database match by the
// Flashscore event id already stored in the database, or else by team names + kickoff.
import type {Browser, Page} from "playwright";
import type {Candidate, Reading, SourceResult} from "../types.ts";
import {parseFlashscoreStatus, parseScore} from "../status.ts";
import {findCandidate, flashscoreIdFromKey} from "../names.ts";

type Row = {id: string | null; home: string; away: string; hs: string; as: string; status: string; startMs: number | null; debug?: string};

const READY = '[id^="g_"], .event__match, .event__row, [data-event-id]';
const CONSENT = ["#onetrust-reject-all-handler", 'button:has-text("Reject All")', "#onetrust-accept-btn-handler"];

/** Competition page base, without status fragment or trailing tab. */
export function competitionBase(sourceUrl: string | null): string | null {
  if (!sourceUrl) return null;
  try {
    const u = new URL(sourceUrl);
    if (!/(^|\.)flashscore\./.test(u.hostname)) return null;
    u.hash = ""; u.search = "";
    u.pathname = u.pathname.replace(/\/+(results|fixtures|live|standings)\/?$/, "").replace(/\/+$/, "");
    return u.toString();
  } catch { return null; }
}

// Runs inside the page. Kept as plain JavaScript text: the TypeScript runner adds helper
// calls to compiled functions that do not exist inside the browser page.
export const EXTRACT_ROWS = `(() => {
  const text = (el) => String((el && (el.innerText ?? el.textContent)) ?? "").trim();
  const out = [];
  for (const r of Array.from(document.querySelectorAll('[id^="g_"], .event__match'))) {
    if (r.querySelectorAll('[id^="g_"], .event__match').length > 0) continue;
    const home = text(r.querySelector(".event__participant--home, .event__homeParticipant")) || text(r.querySelectorAll(".event__participant")[0] || null);
    const away = text(r.querySelector(".event__participant--away, .event__awayParticipant")) || text(r.querySelectorAll(".event__participant")[1] || null);
    if (!home || !away) continue;
    const hs = text(r.querySelector(".event__score--home, [data-testid='wcl-matchRowScore'][data-side='1']")) || text(r.querySelectorAll(".event__score, [data-testid='wcl-matchRowScore']")[0] || null);
    const as = text(r.querySelector(".event__score--away, [data-testid='wcl-matchRowScore'][data-side='2']")) || text(r.querySelectorAll(".event__score, [data-testid='wcl-matchRowScore']")[1] || null);
    const status = [".event__stageTime", '[data-testid="wcl-stageTime"]', ".event__stage", ".event__time", ".event__status"]
      .map(s => text(r.querySelector(s))).filter((v, i, a) => v && a.indexOf(v) === i).join(" ");
    const rawId = r.getAttribute("id") || "";
    const link = r.querySelector("a[href*='/match/']");
    const href = (link && link.getAttribute("href")) || "";
    const m1 = rawId.match(/^g_\\d+_(\\w+)$/), m2 = href.match(/[?&]mid=(\\w+)/), m3 = href.match(/\\/match\\/(\\w{8})\\b/);
    const id = (m1 && m1[1]) || (m2 && m2[1]) || (m3 && m3[1]) || null;
    out.push({id, home, away, hs, as, status, startMs: null, debug: text(r).replace(/\\s+/g, " ").slice(0, 160) + " || " + Array.from(r.querySelectorAll("[class*=score], [data-testid]")).slice(0, 12).map(e => (e.getAttribute("data-testid") || e.className) + "=" + text(e)).join(", ")});
  }
  return out;
})()`;

async function openAndRead(page: Page, url: string): Promise<Row[]> {
  const res = await page.goto(url, {waitUntil: "domcontentloaded", timeout: 30000});
  if (res && res.status() >= 400) throw Error(`HTTP ${res.status()}`);
  for (const sel of CONSENT) {
    const el = page.locator(sel).first();
    if (await el.isVisible({timeout: 800}).catch(() => false)) { await el.click({timeout: 1500}).catch(() => {}); break; }
  }
  // An empty live page is normal (nothing in play); only time out quietly.
  await page.waitForSelector(READY, {timeout: 12000}).catch(() => {});
  return page.evaluate(EXTRACT_ROWS) as Promise<Row[]>;
}

export async function readFlashscore(browser: Browser, candidates: readonly Candidate[], now: string): Promise<SourceResult> {
  const readings = new Map<number, Reading>();
  const byId = new Map<string, Candidate>();
  for (const c of candidates) { const id = flashscoreIdFromKey(c.sourceEventKey); if (id) byId.set(id, c); }
  const bases = [...new Set(candidates.map(c => competitionBase(c.sourceUrl)).filter((b): b is string => !!b))];
  const errors: string[] = [];
  const page = await browser.newPage({timezoneId: "UTC", locale: "en-US"});
  await page.route("**/*", r => ["image", "font", "media"].includes(r.request().resourceType()) ? r.abort() : r.continue());
  try {
    for (const base of bases) {
      for (const tab of ["live", "results"] as const) {
        let rows: Row[];
        try { rows = await openAndRead(page, `${base}/${tab}/`); }
        catch (e) { errors.push(`${base}/${tab}: ${e instanceof Error ? e.message : e}`); continue; }
        for (const row of rows) {
          const c = (row.id && byId.get(row.id.toLowerCase())) || null;
          // Without the event id, names alone are not enough on a results page (old meetings
          // between the same teams): require the id there.
          const target = c ?? (tab === "live" ? findCandidate(candidates, row.home, row.away, Date.parse(now), 180) : null);
          if (!target) continue;
          const hs = parseScore(row.hs), as = parseScore(row.as);
          if (process.env.PROBE === "1") console.log(`  flashscore ${tab} #${target.id}: ${row.debug}`);
          // The same match can appear on both tabs; keep the reading that carries a score.
          const prev = readings.get(target.id);
          if (prev && (prev.homeScore !== null || hs === null)) continue;
          const parsed = parseFlashscoreStatus(row.status, hs !== null && as !== null, tab);
          readings.set(target.id, {
            source: "flashscore", official: false, status: parsed.status, minute: parsed.minute,
            homeScore: hs, awayScore: as, observedAt: now, ref: row.id ? `flashscore:${row.id}` : `${base}/${tab}`,
          });
        }
      }
    }
  } finally { await page.close().catch(() => {}); }
  return {source: "flashscore", ok: errors.length < bases.length * 2 || !bases.length, error: errors.join("; ") || undefined, readings};
}
