import { createHash } from "node:crypto";
import { UserError } from "./errors";

const hits = new Map<string, { times: number[]; until: number; full: boolean }>();
const MAX_KEYS = 20_000;

/** In-memory limiter: at most `max` calls per `windowMs` for a key. */
export function rateLimit(key: string, max: number, windowMs: number) {
  const now = Date.now();
  // Keys contain visitor input, so store a fixed-size hash, never the raw text.
  const id = createHash("sha256").update(key).digest("base64url");
  if (hits.size >= MAX_KEYS) {
    for (const [k, v] of hits) if (v.until <= now) hits.delete(k);
    // Still full: drop the oldest entries, keeping keys that reached their limit for last.
    for (const spareFull of [true, false])
      for (const [k, v] of hits) {
        if (hits.size < MAX_KEYS) break;
        if (!(spareFull && v.full)) hits.delete(k);
      }
  }
  const recent = (hits.get(id)?.times ?? []).filter((t) => now - t < windowMs);
  const blocked = recent.length >= max;
  if (!blocked) recent.push(now);
  // Re-insert so the map is ordered by last use.
  hits.delete(id);
  hits.set(id, { times: recent, until: now + windowMs, full: recent.length >= max });
  if (blocked) throw new UserError("Too many attempts. Please wait a few minutes and try again.");
}
