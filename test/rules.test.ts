import {test} from "node:test";
import assert from "node:assert/strict";
import {reconcile} from "../src/reconcile.ts";
import {parseFlashscoreStatus} from "../src/status.ts";
import {findCandidate, flashscoreIdFromKey, sameTeam} from "../src/names.ts";
import {sofaReadings, sofaStatus} from "../src/sources/sofascore.ts";
import {wrReadings, wrStatus} from "../src/sources/worldrugby.ts";
import {competitionBase} from "../src/sources/flashscore.ts";
import {isCandidate} from "../src/db.ts";
import type {Candidate, Reading} from "../src/types.ts";

const NOW = "2026-12-06T16:00:00.000Z";
const c = (over: Partial<Candidate> = {}): Candidate => ({
  id: 1, status: "LIVE", matchDate: "2026-12-06", kickoffTime: "15:00:00", homeName: "Toulon", awayName: "Bordeaux Begles",
  homeScore: 10, awayScore: 6, minute: 37, updatedAt: "2026-12-06T15:40:00.000Z", sourceUrl: null, sourceEventKey: null, ...over,
});
const r = (over: Partial<Reading>): Reading => ({
  source: "flashscore", official: false, status: "LIVE", homeScore: 10, awayScore: 6, minute: 50, observedAt: NOW, ref: "x", ...over,
});

test("finished match is never touched again", () => {
  const d = reconcile(c({status: "FT"}), [r({status: "LIVE"})], NOW);
  assert.equal(d.outcome, "skip");
});

test("single live source is published", () => {
  const d = reconcile(c(), [r({homeScore: 13})], NOW);
  assert.equal(d.outcome, "write");
  assert.deepEqual([d.write!.status, d.write!.home_score, d.write!.minute, d.write!.source], ["LIVE", 13, 50, "flashscore"]);
});

test("falls back to Sofascore when Flashscore has nothing", () => {
  const d = reconcile(c(), [r({source: "sofascore", minute: null, homeScore: 17})], NOW);
  assert.equal(d.outcome, "write");
  assert.equal(d.write!.source, "sofascore");
  assert.equal(d.write!.minute, null);
});

test("live disagreement without a clearer clock publishes nothing", () => {
  const d = reconcile(c(), [r({homeScore: 20}), r({source: "sofascore", homeScore: 13, minute: null})], NOW);
  assert.equal(d.outcome, "skip");
});

test("live disagreement: the more advanced clock wins", () => {
  const d = reconcile(c(), [r({homeScore: 20, minute: 62}), r({source: "sofascore", homeScore: 13, minute: 55})], NOW);
  assert.equal(d.write!.home_score, 20);
});

test("final from one unofficial source waits, then publishes after 10 stable minutes", () => {
  const ft = r({status: "FT", homeScore: 20, awayScore: 6, minute: null});
  const first = reconcile(c(), [ft], NOW);
  assert.equal(first.outcome, "skip");
  assert.deepEqual(first.pending, {source: "flashscore", homeScore: 20, awayScore: 6, firstSeen: NOW});
  const at = (min: number) => new Date(Date.parse(NOW) + min * 60000).toISOString();
  const early = reconcile(c(), [ft], at(8), first.pending!);
  assert.equal(early.outcome, "skip");
  assert.equal(early.pending!.firstSeen, NOW);
  const later = reconcile(c(), [ft], at(10), early.pending!);
  assert.equal(later.outcome, "write");
  assert.deepEqual([later.write!.status, later.write!.home_score, later.write!.source, later.pending], ["FT", 20, "flashscore", null]);
});

test("a changed single-source final restarts the 10 minutes", () => {
  const d = reconcile(c(), [r({status: "FT", homeScore: 20, awayScore: 13})], NOW,
    {source: "flashscore", homeScore: 20, awayScore: 6, firstSeen: "2026-12-06T15:30:00.000Z"});
  assert.equal(d.outcome, "skip");
  assert.equal(d.pending!.firstSeen, NOW);
});

test("a source that lost the match does not block a stable final", () => {
  const d = reconcile(c(), [r({status: "FT", homeScore: 20, awayScore: 6}), r({source: "sofascore", status: "NS", homeScore: null, awayScore: null, minute: null})], NOW,
    {source: "flashscore", homeScore: 20, awayScore: 6, firstSeen: "2026-12-06T15:45:00.000Z"});
  assert.equal(d.outcome, "write");
});

test("final confirmed when two sources agree", () => {
  const d = reconcile(c(), [r({status: "FT", homeScore: 20, awayScore: 6}), r({source: "sofascore", status: "FT", homeScore: 20, awayScore: 6})], NOW);
  assert.equal(d.outcome, "write");
  assert.deepEqual([d.write!.status, d.write!.home_score, d.write!.minute, d.write!.source], ["FT", 20, null, "flashscore+sofascore"]);
});

test("finals that disagree (20-6 vs 20-13) publish nothing", () => {
  const d = reconcile(c(), [r({status: "FT", homeScore: 20, awayScore: 6}), r({source: "sofascore", status: "FT", homeScore: 20, awayScore: 13})], NOW);
  assert.equal(d.outcome, "skip");
  assert.match(d.reason, /disagree/);
});

test("official final is enough on its own and beats others", () => {
  const d = reconcile(c(), [r({status: "FT", homeScore: 20, awayScore: 13}), r({source: "world-rugby", official: true, status: "FT", homeScore: 20, awayScore: 6})], NOW);
  assert.deepEqual([d.write!.status, d.write!.away_score, d.write!.source], ["FT", 6, "world-rugby"]);
});

test("one source final + another still live: wait, even if stable", () => {
  const d = reconcile(c(), [r({status: "FT", homeScore: 20, awayScore: 6}), r({source: "sofascore", status: "LIVE", homeScore: 20, awayScore: 6})], NOW,
    {source: "flashscore", homeScore: 20, awayScore: 6, firstSeen: "2026-12-06T15:00:00.000Z"});
  assert.equal(d.outcome, "skip");
  assert.equal(d.pending, null);
});

test("not-started reading never rewinds a live match", () => {
  const d = reconcile(c(), [r({status: "NS", homeScore: null, awayScore: null, minute: null})], NOW);
  assert.equal(d.outcome, "skip");
});

test("live reading without score is not published", () => {
  const d = reconcile(c(), [r({homeScore: null})], NOW);
  assert.equal(d.outcome, "skip");
});

test("live agreement uses the most advanced minute even over the official clock", () => {
  const d = reconcile(c(), [r({homeScore: 20, awayScore: 5, minute: 24}), r({source: "world-rugby", official: true, homeScore: 20, awayScore: 5, minute: 18})], NOW);
  assert.deepEqual([d.write!.minute, d.write!.source], [24, "flashscore+world-rugby"]);
});

test("live disagreement: official score wins", () => {
  const d = reconcile(c(), [r({homeScore: 27, awayScore: 5, minute: 30}), r({source: "world-rugby", official: true, homeScore: 20, awayScore: 5, minute: 28})], NOW);
  assert.deepEqual([d.write!.home_score, d.write!.source], [20, "world-rugby"]);
});

test("Flashscore status texts", () => {
  assert.deepEqual(parseFlashscoreStatus("2nd Half 57", true, "live"), {status: "LIVE", minute: 57});
  assert.deepEqual(parseFlashscoreStatus("Half Time", true, "live"), {status: "HT", minute: null});
  assert.deepEqual(parseFlashscoreStatus("Finished", true, "results"), {status: "FT", minute: null});
  assert.deepEqual(parseFlashscoreStatus("", true, "results"), {status: "FT", minute: null});
  assert.deepEqual(parseFlashscoreStatus("15:30", false, "live"), {status: "NS", minute: null});
  assert.deepEqual(parseFlashscoreStatus("Postponed", false, "live"), {status: "NS", minute: null});
  assert.deepEqual(parseFlashscoreStatus("40+2'", true, "live"), {status: "LIVE", minute: 42});
});

test("team names", () => {
  assert.ok(sameTeam("Union Bordeaux Bègles", "Bordeaux Begles"));
  assert.ok(sameTeam("RC Toulon", "Toulon"));
  assert.ok(!sameTeam("Toulon", "Toulouse"));
  // Name similarity alone is loose on purpose; the opponent + kickoff window + uniqueness
  // checks in findCandidate are what make a match identity safe.
  assert.ok(!sameTeam("Racing 92", "Stade Francais"));
});

test("candidate lookup requires orientation, time window and uniqueness", () => {
  const list = [c()];
  const k = Date.parse("2026-12-06T15:00:00Z");
  assert.equal(findCandidate(list, "RC Toulon", "Union Bordeaux Begles", k)?.id, 1);
  assert.equal(findCandidate(list, "Bordeaux Begles", "Toulon", k), null);
  assert.equal(findCandidate(list, "Toulon", "Bordeaux Begles", k + 3 * 3600000), null);
  assert.equal(findCandidate([c(), c({id: 2})], "Toulon", "Bordeaux Begles", k), null);
});

test("flashscore id and competition page", () => {
  assert.equal(flashscoreIdFromKey("fr-top-14-flashscore-abcd1234"), "abcd1234");
  assert.equal(flashscoreIdFromKey("fr-top-14-2026-12-06-toulon"), null);
  assert.equal(competitionBase("https://www.flashscore.com/rugby-union/france/top-14/results/#rn_status=delayed"), "https://www.flashscore.com/rugby-union/france/top-14");
  assert.equal(competitionBase("https://example.com/x"), null);
});

test("Sofascore and World Rugby mapping", () => {
  assert.equal(sofaStatus({status: {type: "inprogress", description: "Halftime"}}), "HT");
  assert.equal(sofaStatus({status: {type: "weird"}}), null);
  const sofa = sofaReadings([{id: 9, startTimestamp: Date.parse("2026-12-06T15:00:00Z") / 1000, homeTeam: {name: "Toulon"}, awayTeam: {name: "Bordeaux-Bègles"},
    homeScore: {current: 20}, awayScore: {current: 6}, status: {type: "finished"}}], [c()], NOW);
  assert.deepEqual([sofa.get(1)?.status, sofa.get(1)?.homeScore], ["FT", 20]);
  assert.equal(wrStatus("L2"), "LIVE");
  assert.equal(wrStatus("X"), null);
  const wr = wrReadings([{matchId: "m1", status: "C", teams: [{name: "Argentina"}, {name: "France"}], scores: [27, 13], time: {millis: Date.parse("2026-12-06T15:00:00Z")}}],
    [c({homeName: "Argentina", awayName: "France"})], NOW);
  assert.deepEqual([wr.get(1)?.status, wr.get(1)?.official, wr.get(1)?.homeScore], ["FT", true, 27]);
});

test("candidate window", () => {
  const now = Date.parse(NOW);
  assert.ok(isCandidate({status: "NS", match_date: "2026-12-06", kickoff_time: "16:10"}, now));
  assert.ok(!isCandidate({status: "NS", match_date: "2026-12-06", kickoff_time: "16:30"}, now));
  assert.ok(isCandidate({status: "LIVE", match_date: "2026-12-05", kickoff_time: null}, now));
  assert.ok(!isCandidate({status: "FT", match_date: "2026-12-06", kickoff_time: "15:00"}, now));
});
