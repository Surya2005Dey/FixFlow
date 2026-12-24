import Link from "next/link";
import { LiveRefresh } from "@/components/live-refresh";
import { StatusBadge } from "@/components/ui";
import { requireRole } from "@/lib/auth";
import { formatDate, jobRef } from "@/lib/constants";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

// Listed in the order the technician should see them.
const ACTIVE = ["IN_PROGRESS", "EN_ROUTE", "ASSIGNED"];
// Still assigned to the technician, but waiting on the office or the customer.
const WAITING = ["NEW", "QUOTED", "REJECTED", "APPROVED"];

// Explicit select: verification codes and the tracking token must never be loaded here.
const CARD = {
  id: true,
  number: true,
  title: true,
  category: true,
  status: true,
  priority: true,
  address: true,
  area: true,
  preferredTime: true,
  isWarrantyClaim: true,
  createdAt: true,
  completedAt: true,
  customer: { select: { name: true } },
} as const;

export default async function TechHome() {
  const user = await requireRole("TECHNICIAN");
  const [open, completed] = await Promise.all([
    db.job.findMany({
      where: { technicianId: user.id, status: { in: [...ACTIVE, ...WAITING] } },
      orderBy: { createdAt: "asc" },
      select: CARD,
    }),
    db.job.findMany({
      where: { technicianId: user.id, status: "COMPLETED" },
      orderBy: { completedAt: "desc" },
      take: 10,
      select: CARD,
    }),
  ]);

  const urgent = (j: { priority: string }) => (j.priority === "URGENT" ? 0 : 1);
  const active = open
    .filter((j) => ACTIVE.includes(j.status))
    .sort((a, b) => urgent(a) - urgent(b) || ACTIVE.indexOf(a.status) - ACTIVE.indexOf(b.status));
  const waiting = open.filter((j) => WAITING.includes(j.status));

  const list = (jobs: typeof open) => (
    <ul className="space-y-3">
      {jobs.map((j) => (
        <li key={j.id}>
          <Link href={`/tech/jobs/${j.id}`} className="card block transition hover:border-brand-500">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-stone-500">{jobRef(j.number)}</span>
              <StatusBadge status={j.status} />
              {j.priority === "URGENT" && j.status !== "COMPLETED" && (
                <span className="badge bg-rose-600 text-white">Urgent</span>
              )}
              {j.isWarrantyClaim && <span className="badge bg-emerald-100 text-emerald-800">Warranty</span>}
            </div>
            <p className="mt-2 font-semibold">{j.title}</p>
            <p className="muted">
              {j.category} · {j.customer.name}
            </p>
            {j.status === "COMPLETED" ? (
              j.completedAt && <p className="muted">Completed {formatDate(j.completedAt)}</p>
            ) : (
              <>
                <p className="muted">{[j.address, j.area].filter(Boolean).join(", ")}</p>
                {j.preferredTime && <p className="muted">Preferred time: {j.preferredTime}</p>}
              </>
            )}
          </Link>
        </li>
      ))}
    </ul>
  );

  return (
    <div className="container-page max-w-xl space-y-8">
      <LiveRefresh />
      <section className="space-y-3">
        <h1 className="h1">My jobs</h1>
        {active.length ? list(active) : <p className="card muted">No active jobs right now.</p>}
      </section>
      {waiting.length > 0 && (
        <section className="space-y-3">
          <h2 className="h2">Waiting for approval</h2>
          {list(waiting)}
        </section>
      )}
      {completed.length > 0 && (
        <section className="space-y-3">
          <h2 className="h2">Recently completed</h2>
          {list(completed)}
        </section>
      )}
    </div>
  );
}
