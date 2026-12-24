import type { Metadata } from "next";
import { LiveRefresh } from "@/components/live-refresh";
import { Stars } from "@/components/ui";
import { requireRole } from "@/lib/auth";
import { CATEGORIES, money } from "@/lib/constants";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Analytics — FixFlow" };

const ACTIVE = ["ASSIGNED", "EN_ROUTE", "IN_PROGRESS"];

// Months are counted in Indian time, whatever timezone the server runs in.
const monthFormat = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit" });
function monthKey(date: Date) {
  const parts = monthFormat.formatToParts(date);
  const part = (type: string) => parts.find((p) => p.type === type)?.value;
  return `${part("year")}-${part("month")}`;
}

/** The last `count` calendar months, oldest first, ending with the current one. */
function lastMonths(count: number) {
  const [year, month] = monthKey(new Date()).split("-").map(Number);
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(Date.UTC(year, month - count + i, 1));
    return {
      key: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`,
      short: d.toLocaleDateString("en-IN", { month: "short", timeZone: "UTC" }),
      long: d.toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }),
    };
  });
}

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const average = (values: number[]) => (values.length ? sum(values) / values.length : null);
const percent = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 100)}%` : "—");
const hours = (value: number | null) => (value === null ? "—" : `${value.toFixed(1)} h`);
const hoursBetween = (from: Date, to: Date) => (to.getTime() - from.getTime()) / 3_600_000;

/** Short rupee amount for axis ticks and chart labels, e.g. ₹2.5K or ₹1.2L. */
function compactRupees(rupees: number) {
  const short = (n: number) => String(Math.round(n * 10) / 10);
  if (rupees >= 1e7) return `₹${short(rupees / 1e7)}Cr`;
  if (rupees >= 1e5) return `₹${short(rupees / 1e5)}L`;
  if (rupees >= 1e3) return `₹${short(rupees / 1e3)}K`;
  return `₹${Math.round(rupees)}`;
}

/** A round gridline step (1, 2, 2.5 or 5 times a power of ten). */
function niceStep(raw: number) {
  const power = 10 ** Math.floor(Math.log10(raw));
  return ([1, 2, 2.5, 5, 10].find((m) => m * power >= raw) ?? 10) * power;
}

export default async function AnalyticsPage() {
  await requireRole("ADMIN");

  const [jobs, technicians] = await Promise.all([
    db.job.findMany({
      select: {
        id: true,
        status: true,
        category: true,
        technicianId: true,
        parentJobId: true,
        isWarrantyClaim: true,
        createdAt: true,
        completedAt: true,
        invoice: { select: { total: true, status: true, paidAt: true } },
        feedback: { select: { rating: true } },
        quotes: { select: { status: true } },
      },
    }),
    db.user.findMany({
      where: { role: "TECHNICIAN" },
      select: { id: true, name: true, active: true },
      orderBy: { name: "asc" },
    }),
  ]);

  type JobRow = (typeof jobs)[number];
  const collectedFrom = (list: JobRow[]) => sum(list.map((j) => (j.invoice?.status === "PAID" ? j.invoice.total : 0)));
  const turnaround = (list: JobRow[]) =>
    average(list.flatMap((j) => (j.completedAt ? [hoursBetween(j.createdAt, j.completedAt)] : [])));
  const ratingsOf = (list: JobRow[]) => list.flatMap((j) => (j.feedback ? [j.feedback.rating] : []));

  const completed = jobs.filter((j) => j.status === "COMPLETED");
  const unpaid = jobs.filter((j) => j.invoice?.status === "UNPAID");
  const ratings = ratingsOf(jobs);
  const rating = average(ratings);
  const decided = jobs.flatMap((j) => j.quotes).filter((q) => q.status === "APPROVED" || q.status === "REJECTED");
  const approved = decided.filter((q) => q.status === "APPROVED").length;
  const claims = jobs.filter((j) => j.isWarrantyClaim && j.status !== "CANCELLED" && j.parentJobId);
  const cameBack = new Set(claims.map((j) => j.parentJobId)).size;

  const tiles = [
    { label: "Revenue collected", value: money(collectedFrom(jobs)), note: "All paid invoices" },
    {
      label: "Outstanding",
      value: money(sum(unpaid.map((j) => j.invoice!.total))),
      note: `${unpaid.length} unpaid ${unpaid.length === 1 ? "invoice" : "invoices"}`,
    },
    {
      label: "Completed jobs",
      value: String(completed.length),
      note: `${jobs.filter((j) => !["COMPLETED", "CANCELLED"].includes(j.status)).length} still open`,
    },
    {
      label: "Average rating",
      value: rating === null ? "—" : `${rating.toFixed(1)} / 5`,
      note: `${ratings.length} ${ratings.length === 1 ? "review" : "reviews"}`,
    },
    { label: "Request to completion", value: hours(turnaround(completed)), note: "Average of completed jobs" },
    {
      label: "Quotation approval rate",
      value: percent(approved, decided.length),
      note: `${approved} of ${decided.length} decided quotations`,
    },
    {
      label: "Repeat rate",
      value: percent(cameBack, completed.length),
      note: `${cameBack} of ${completed.length} repairs came back under warranty`,
    },
    { label: "Warranty claims", value: String(claims.length), note: "Free repeat visits raised" },
  ];

  const months = lastMonths(6).map((m) => {
    const paid = jobs.flatMap((j) =>
      j.invoice?.status === "PAID" && j.invoice.paidAt && j.invoice.total > 0 && monthKey(j.invoice.paidAt) === m.key
        ? [j.invoice.total]
        : [],
    );
    return { ...m, total: sum(paid), payments: paid.length };
  });

  const counted = jobs.filter((j) => j.status !== "CANCELLED");
  const byType = CATEGORIES.map((category) => ({
    category,
    count: counted.filter((j) => j.category === category).length,
  })).sort((a, b) => b.count - a.count);
  const mostJobs = Math.max(1, ...byType.map((t) => t.count));

  const technicianOf = new Map(jobs.map((j) => [j.id, j.technicianId]));
  const performance = technicians
    .map((t) => {
      const own = jobs.filter((j) => j.technicianId === t.id);
      const done = own.filter((j) => j.status === "COMPLETED");
      return {
        ...t,
        completed: done.length,
        activeJobs: own.filter((j) => ACTIVE.includes(j.status)).length,
        revenue: collectedFrom(own),
        rating: average(ratingsOf(own)),
        turnaround: turnaround(done),
        comebacks: claims.filter((c) => technicianOf.get(c.parentJobId!) === t.id).length,
      };
    })
    .sort((a, b) => b.completed - a.completed);

  return (
    <div className="container-page space-y-6">
      <LiveRefresh />
      <div>
        <h1 className="h1">Analytics</h1>
        <p className="muted">How the business and each technician are doing.</p>
      </div>

      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {tiles.map((t) => (
          <div key={t.label} className="card">
            <dt className="muted">{t.label}</dt>
            <dd className="mt-1 text-2xl font-bold break-words">{t.value}</dd>
            <dd className="mt-1 text-xs text-stone-500">{t.note}</dd>
          </div>
        ))}
      </dl>

      <div className="grid gap-6 lg:grid-cols-5">
        <section className="card min-w-0 lg:col-span-3">
          <h2 className="h2">Revenue collected per month</h2>
          <p className="muted">Last 6 months, by payment date (India time)</p>
          <RevenueChart months={months} />
        </section>

        <section className="card min-w-0 lg:col-span-2">
          <h2 className="h2">Jobs by service type</h2>
          <p className="muted">All requests except cancelled ones</p>
          <ul className="mt-5 space-y-2">
            {byType.map((t) => (
              <li key={t.category} className="grid grid-cols-[5.5rem_1fr] items-center gap-3 text-sm">
                <span className="text-stone-600">{t.category}</span>
                <span
                  tabIndex={0}
                  className="group relative flex h-7 items-center border-l border-stone-300 outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                >
                  <span
                    className="h-4 rounded-r bg-brand-500 group-hover:opacity-80"
                    style={{ width: `calc((100% - 3rem) * ${t.count / mostJobs})` }}
                  />
                  <span className="ml-2 font-semibold">{t.count}</span>
                  <span className="pointer-events-none absolute right-0 bottom-full z-10 hidden rounded-lg bg-ink px-2 py-1 text-xs whitespace-nowrap text-white group-hover:block group-focus-visible:block">
                    {t.category}: {t.count} of {counted.length} jobs ({percent(t.count, counted.length)})
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      </div>

      <section className="card">
        <h2 className="h2">Technician performance</h2>
        <p className="muted">
          Turnaround is request to completion. A warranty comeback is a claim raised against a job the technician did
          earlier.
        </p>
        {performance.length === 0 ? (
          <p className="muted mt-4">No technicians yet.</p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[46rem] text-sm">
              <thead>
                <tr className="border-b border-stone-200 text-left text-xs text-stone-500 uppercase">
                  <th className="pb-2">Technician</th>
                  <th className="pb-2 pl-3 text-right">Completed</th>
                  <th className="pb-2 pl-3 text-right">Active</th>
                  <th className="pb-2 pl-3 text-right">Revenue collected</th>
                  <th className="pb-2 pl-3 text-right">Avg rating</th>
                  <th className="pb-2 pl-3 text-right">Avg turnaround</th>
                  <th className="pb-2 pl-3 text-right">Warranty comebacks</th>
                </tr>
              </thead>
              <tbody className="tabular-nums">
                {performance.map((t) => (
                  <tr key={t.id} className="border-b border-stone-100 last:border-0">
                    <th scope="row" className="py-2.5 text-left font-medium">
                      {t.name}
                      {!t.active && <span className="ml-2 text-xs font-normal text-stone-400">inactive</span>}
                    </th>
                    <td className="py-2.5 pl-3 text-right">{t.completed}</td>
                    <td className="py-2.5 pl-3 text-right">{t.activeJobs}</td>
                    <td className="py-2.5 pl-3 text-right">{money(t.revenue)}</td>
                    <td className="py-2.5 pl-3 text-right whitespace-nowrap">
                      {t.rating === null ? (
                        "—"
                      ) : (
                        <>
                          <Stars rating={t.rating} /> {t.rating.toFixed(1)}
                        </>
                      )}
                    </td>
                    <td className="py-2.5 pl-3 text-right">{hours(t.turnaround)}</td>
                    <td className="py-2.5 pl-3 text-right">{t.comebacks}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

/** Column chart in plain HTML/CSS with a hover/focus tooltip and a table view. */
function RevenueChart({
  months,
}: {
  months: { key: string; short: string; long: string; total: number; payments: number }[];
}) {
  const max = Math.max(...months.map((m) => m.total));
  if (max === 0) return <p className="muted mt-4">No payments were collected in the last 6 months.</p>;

  // Axis values are in rupees; invoice totals are in paise.
  const step = niceStep(max / 100 / 4);
  const top = Math.ceil(max / 100 / step) * step;
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  const position = (rupees: number) => `${(rupees / top) * 100}%`;

  return (
    <>
      <div className="mt-8 flex gap-2">
        <div className="relative h-48 w-11 shrink-0 text-right text-xs text-stone-500 tabular-nums" aria-hidden>
          {ticks.map((t) => (
            <span key={t} className="absolute right-0 translate-y-1/2" style={{ bottom: position(t) }}>
              {compactRupees(t)}
            </span>
          ))}
        </div>
        <div className="min-w-0 flex-1">
          <div className="relative h-48">
            {ticks.map((t) => (
              <div
                key={t}
                className={`absolute inset-x-0 border-t ${t === 0 ? "border-stone-300" : "border-stone-100"}`}
                style={{ bottom: position(t) }}
              />
            ))}
            <div className="absolute inset-0 flex">
              {months.map((m, i) => {
                const height = position(m.total / 100);
                // Label only the best month and the current one; the rest are in the tooltip and table.
                const labelled = m.total > 0 && (m.total === max || i === months.length - 1);
                return (
                  <div
                    key={m.key}
                    tabIndex={0}
                    aria-label={`${m.long}: ${money(m.total)} from ${m.payments} payments`}
                    className="group relative flex flex-1 items-end justify-center rounded outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                  >
                    {m.total > 0 && (
                      <div
                        className="min-h-0.5 w-6 max-w-full rounded-t bg-brand-500 group-hover:opacity-80"
                        style={{ height }}
                      />
                    )}
                    {labelled && (
                      <span
                        className="absolute mb-1 text-xs font-semibold whitespace-nowrap group-hover:invisible group-focus-visible:invisible"
                        style={{ bottom: height }}
                      >
                        {compactRupees(m.total / 100)}
                      </span>
                    )}
                    <span
                      className="pointer-events-none absolute z-10 mb-2 hidden rounded-lg bg-ink px-2 py-1 text-center text-xs whitespace-nowrap text-white group-hover:block group-focus-visible:block"
                      style={{ bottom: height }}
                    >
                      <span className="block font-semibold">{money(m.total)}</span>
                      {m.short} · {m.payments} paid
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
          <div className="mt-2 flex text-xs text-stone-500" aria-hidden>
            {months.map((m) => (
              <span key={m.key} className="flex-1 text-center">
                {m.short}
              </span>
            ))}
          </div>
        </div>
      </div>

      <details className="mt-4 text-sm">
        <summary className="cursor-pointer text-stone-500">Show as table</summary>
        <table className="mt-2 w-full tabular-nums">
          <thead>
            <tr className="border-b border-stone-200 text-left text-xs text-stone-500 uppercase">
              <th className="pb-2">Month</th>
              <th className="pb-2 text-right">Payments</th>
              <th className="pb-2 text-right">Collected</th>
            </tr>
          </thead>
          <tbody>
            {months.map((m) => (
              <tr key={m.key} className="border-b border-stone-100">
                <td className="py-1.5">{m.long}</td>
                <td className="py-1.5 text-right">{m.payments}</td>
                <td className="py-1.5 text-right">{money(m.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </>
  );
}
