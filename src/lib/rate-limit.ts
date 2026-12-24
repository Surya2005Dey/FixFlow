import { createHash } from "node:crypto";
import { db } from "./db";
import { UserError } from "./errors";

/**
 * At most `max` calls per `windowMs` for a key. The counters live in the database because a
 * hosted site runs on several short-lived servers that share no memory.
 */
export async function rateLimit(key: string, max: number, windowMs: number) {
  // Keys contain visitor input, so store a fixed-size hash, never the raw text.
  const id = createHash("sha256").update(key).digest("base64url");
  const now = new Date();
  const resetAt = new Date(now.getTime() + windowMs);
  // One statement, so parallel calls cannot slip past the limit.
  const [row] = await db.$queryRaw<{ count: number }[]>`
    INSERT INTO "RateLimit" ("key", "count", "resetAt") VALUES (${id}, 1, ${resetAt})
    ON CONFLICT ("key") DO UPDATE SET
      "count" = CASE WHEN "RateLimit"."resetAt" <= ${now} THEN 1
                     ELSE LEAST("RateLimit"."count", ${max}::int) + 1 END,
      "resetAt" = CASE WHEN "RateLimit"."resetAt" <= ${now} THEN ${resetAt} ELSE "RateLimit"."resetAt" END
    RETURNING "count"`;
  // Now and then, drop counters that have run out.
  if (Math.random() < 0.01) await db.$executeRaw`DELETE FROM "RateLimit" WHERE "resetAt" <= ${now}`;
  if (row.count > max) throw new UserError("Too many attempts. Please wait a few minutes and try again.");
}
