// Single-source finals waiting to become stable. Kept between passes in a small JSON file
// that the workflow carries over with the Actions cache. Losing it only delays a final.
import fs from "node:fs";
import type {PendingFinal} from "./types.ts";

export const PENDING_FILE = process.env.PENDING_FILE || "state/pending-finals.json";
const MAX_AGE_MS = 6 * 3600000;

export function loadPending(now: number, file = PENDING_FILE): Map<number, PendingFinal> {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, PendingFinal>;
    return new Map(Object.entries(raw)
      .filter(([, p]) => now - Date.parse(p.firstSeen) < MAX_AGE_MS)
      .map(([id, p]) => [Number(id), p]));
  } catch { return new Map(); }
}

export function savePending(pending: Map<number, PendingFinal>, file = PENDING_FILE) {
  fs.mkdirSync(file.replace(/\/[^/]*$/, ""), {recursive: true});
  fs.writeFileSync(file, JSON.stringify(Object.fromEntries(pending), null, 2) + "\n");
}
