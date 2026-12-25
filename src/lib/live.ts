// Live updates without a permanently running server: each open page asks every few seconds for a
// short fingerprint of what it shows, and reloads its data when the fingerprint changes.
import { createHash } from "node:crypto";
import { currentUser } from "./auth";
import { db } from "./db";

const fingerprint = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("base64url").slice(0, 16);

/** What one tracking link can see. */
async function jobStamp(token: string) {
  if (!/^[A-Za-z0-9_-]{24}$/.test(token)) return null;
  const job = await db.job.findUnique({
    where: { trackToken: token },
    select: {
      status: true,
      technicianId: true,
      customer: { select: { phoneVerifiedAt: true, emailVerifiedAt: true } },
      invoice: { select: { status: true } },
      _count: { select: { events: true, attachments: true, quotes: true } },
    },
  });
  return job && fingerprint(job);
}

/** The office sees everything; a technician sees the jobs given to them. */
async function staffStamp() {
  const user = await currentUser();
  if (user?.role !== "ADMIN" && user?.role !== "TECHNICIAN") return null;
  const mine = user.role === "TECHNICIAN" ? { technicianId: user.id } : {};
  const scoped = user.role === "TECHNICIAN";
  return fingerprint(
    await Promise.all([
      db.job.count({ where: mine }),
      db.jobEvent.count({ where: scoped ? { job: mine } : {} }),
      db.attachment.count({ where: scoped ? { job: mine } : {} }),
      db.user.aggregate({
        where: scoped ? { customerJobs: { some: mine } } : {},
        _max: { phoneVerifiedAt: true, emailVerifiedAt: true },
      }),
      scoped ? 0 : db.emailLog.count(),
    ]),
  );
}

/** null when this visitor may not watch. */
export const liveStamp = (token?: string) => (token === undefined ? staffStamp() : jobStamp(token));
