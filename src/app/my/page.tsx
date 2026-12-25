import type { Metadata } from "next";
import Link from "next/link";
import { StatusBadge } from "@/components/ui";
import { requireRole } from "@/lib/auth";
import { OPEN_STATUSES, formatDate, jobRef, money } from "@/lib/constants";
import { db } from "@/lib/db";
import { maskContact, normalizeContact, contactOf, verifyBy } from "@/lib/contact";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "My requests — FixFlow", robots: { index: false, follow: false } };

export default async function MyPage() {
  const user = await requireRole("CUSTOMER");
  const [jobs, devices] = await Promise.all([
    db.job.findMany({
      where: { customerId: user.id },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        number: true,
        title: true,
        status: true,
        trackToken: true,
        createdAt: true,
        invoice: { select: { status: true, total: true } },
        quotes: { where: { status: "SENT" }, select: { id: true } },
      },
    }),
    db.device.findMany({
      where: { customerId: user.id },
      orderBy: { createdAt: "desc" },
      include: { jobs: { where: { status: "COMPLETED" }, select: { warrantyUntil: true } } },
    }),
  ]);
  const now = new Date();
  // The same rule createRequest uses to pick the record for a verified number or address.
  const by = verifyBy();
  const contact = normalizeContact(contactOf(user), by);
  const verifiedRecord = contact
    ? await db.user.findFirst({
        where:
          by === "email"
            ? { role: "CUSTOMER", email: contact, emailVerifiedAt: { not: null } }
            : { role: "CUSTOMER", phone: contact, phoneVerifiedAt: { not: null } },
        orderBy: { createdAt: "asc" },
        select: { id: true },
      })
    : null;

  return (
    <div className="container-page space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="h1">My requests</h1>
          <p className="muted">Hello {user.name}.</p>
          {verifiedRecord?.id === user.id && (
            <p className="muted">
              Bookings made with your verified {by === "email" ? "email" : "number"} {maskContact(contactOf(user))} appear
              here.
            </p>
          )}
        </div>
        <Link href="/request" className="btn">
          Book a repair
        </Link>
      </div>

      {jobs.length === 0 ? (
        <p className="card muted">You have no requests yet.</p>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2">
          {jobs.map((j) => (
            <li key={j.id}>
              <Link href={`/t/${j.trackToken}`} className="card block h-full transition hover:border-brand-500">
                <div className="flex items-start justify-between gap-3">
                  <p className="font-semibold break-words">{j.title}</p>
                  <StatusBadge status={j.status} />
                </div>
                <p className="muted mt-1">
                  {jobRef(j.number)} · {formatDate(j.createdAt)}
                </p>
                {j.quotes.length > 0 && OPEN_STATUSES.includes(j.status) && (
                  <p className="mt-2 text-sm font-semibold text-amber-700">A quotation is waiting for your approval</p>
                )}
                {j.invoice?.status === "UNPAID" && (
                  <p className="mt-2 text-sm font-semibold text-amber-700">Payment due: {money(j.invoice.total)}</p>
                )}
              </Link>
            </li>
          ))}
        </ul>
      )}

      <section>
        <h2 className="h2 mb-3">My appliances</h2>
        {devices.length === 0 ? (
          <p className="card muted">Appliances appear here after your first request.</p>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {devices.map((d) => {
              const until = d.jobs
                .flatMap((j) => (j.warrantyUntil && j.warrantyUntil > now ? [j.warrantyUntil] : []))
                .sort((a, b) => b.getTime() - a.getTime())[0];
              return (
                <li key={d.id}>
                  <Link href={`/d/${d.code}`} className="card block h-full transition hover:border-brand-500">
                    <p className="font-semibold break-words">
                      {[d.brand, d.model].filter(Boolean).join(" ") || d.category}
                    </p>
                    <p className="muted">
                      {d.category} · <span className="font-mono">{d.code}</span>
                    </p>
                    {until && (
                      <span className="badge mt-2 bg-emerald-100 text-emerald-800">Warranty till {formatDate(until)}</span>
                    )}
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
