import Link from "next/link";
import type { Prisma } from "@prisma/client";
import { requireRole } from "@/lib/auth";
import { db } from "@/lib/db";
import { OPEN_STATUSES, STATUSES, STATUS_LABEL, formatDate, jobRef, money } from "@/lib/constants";
import { StatusBadge } from "@/components/ui";
import { LiveRefresh } from "@/components/live-refresh";

export const dynamic = "force-dynamic";

// The tiles and the filter use the same conditions, so the numbers always match the list.
const VIEWS = {
  "needs-quote": {
    label: "Needs quotation",
    where: { status: { in: ["NEW", "REJECTED"] }, isWarrantyClaim: false },
  },
  "awaiting-approval": {
    label: "Awaiting customer approval",
    where: { status: { in: OPEN_STATUSES }, quotes: { some: { status: "SENT" } } },
  },
  "needs-tech": {
    label: "Needs a technician",
    where: { OR: [{ status: "APPROVED" }, { status: "NEW", isWarrantyClaim: true }] },
  },
  "in-progress": {
    label: "In progress",
    where: { status: { in: ["EN_ROUTE", "IN_PROGRESS"] } },
  },
  unpaid: {
    label: "Unpaid invoices",
    where: { invoice: { is: { status: "UNPAID" } } },
  },
} satisfies Record<string, { label: string; where: Prisma.JobWhereInput }>;

type View = keyof typeof VIEWS;

function viewWhere(status: string): Prisma.JobWhereInput {
  if (Object.hasOwn(VIEWS, status)) return VIEWS[status as View].where;
  if (status === "open") return { status: { in: OPEN_STATUSES } };
  if ((STATUSES as readonly string[]).includes(status)) return { status };
  return {};
}

function searchWhere(q: string): Prisma.JobWhereInput {
  if (!q) return {};
  const match = { contains: q, mode: "insensitive" as const };
  const or: Prisma.JobWhereInput[] = [{ title: match }, { customer: { is: { name: match } } }];
  const ref = q.match(/^(?:ff[-\s]?)?(\d{1,9})$/i);
  if (ref) or.push({ number: Number(ref[1]) });
  return { OR: or };
}

function age(since: Date) {
  const minutes = Math.max(0, Math.floor((Date.now() - since.getTime()) / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h`;
  return `${Math.floor(hours / 24)} days`;
}

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

export default async function AdminDashboard({
  searchParams,
}: {
  searchParams: Promise<{ status?: string | string[]; q?: string | string[] }>;
}) {
  await requireRole("ADMIN");
  const params = await searchParams;
  const status = first(params.status);
  const q = first(params.q).trim().slice(0, 100);

  const [jobs, needsQuote, awaiting, needsTech, inProgress, unpaid] = await Promise.all([
    db.job.findMany({
      where: { AND: [viewWhere(status), searchWhere(q)] },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        number: true,
        title: true,
        category: true,
        area: true,
        status: true,
        priority: true,
        isWarrantyClaim: true,
        createdAt: true,
        completedAt: true,
        customer: { select: { name: true } },
        technician: { select: { name: true } },
        invoice: { select: { status: true, total: true } },
        quotes: { where: { status: "SENT" }, select: { id: true } },
      },
    }),
    db.job.count({ where: VIEWS["needs-quote"].where }),
    db.job.count({ where: VIEWS["awaiting-approval"].where }),
    db.job.count({ where: VIEWS["needs-tech"].where }),
    db.job.count({ where: VIEWS["in-progress"].where }),
    db.invoice.aggregate({ where: { status: "UNPAID" }, _sum: { total: true }, _count: true }),
  ]);

  // Open jobs first (urgent, then longest waiting), then closed jobs (newest first).
  const open = jobs
    .filter((j) => OPEN_STATUSES.includes(j.status))
    .sort(
      (a, b) =>
        Number(b.priority === "URGENT") - Number(a.priority === "URGENT") ||
        a.createdAt.getTime() - b.createdAt.getTime(),
    );
  const sorted = [...open, ...jobs.filter((j) => !OPEN_STATUSES.includes(j.status))];

  const tiles: { view: View; value: string; hint?: string }[] = [
    { view: "needs-quote", value: String(needsQuote) },
    { view: "awaiting-approval", value: String(awaiting) },
    { view: "needs-tech", value: String(needsTech) },
    { view: "in-progress", value: String(inProgress), hint: "On the way or working" },
    {
      view: "unpaid",
      value: money(unpaid._sum.total ?? 0),
      hint: `${unpaid._count} invoice${unpaid._count === 1 ? "" : "s"}`,
    },
  ];

  return (
    <div className="container-page space-y-6">
      <LiveRefresh />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="h1">Jobs</h1>
        <Link href="/admin/jobs/new" className="btn" data-testid="new-job-button">
          + New job
        </Link>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        {tiles.map((t) => (
          <Link
            key={t.view}
            href={status === t.view ? "/admin" : `/admin?status=${t.view}`}
            aria-current={status === t.view ? "true" : undefined}
            className={`card p-4 transition hover:border-brand-500 ${status === t.view ? "border-brand-600 ring-2 ring-brand-100" : ""}`}
          >
            <p className="text-2xl font-bold break-words">{t.value}</p>
            <p className="muted">{VIEWS[t.view].label}</p>
            {t.hint && <p className="text-xs text-stone-400">{t.hint}</p>}
          </Link>
        ))}
      </div>

      <form key={`${status}|${q}`} action="/admin" className="flex flex-col gap-3 sm:flex-row">
        <input
          className="input sm:flex-1"
          type="search"
          name="q"
          defaultValue={q}
          placeholder="Search job number, customer or problem"
          aria-label="Search jobs"
        />
        <select className="input sm:w-64" name="status" defaultValue={status} aria-label="Filter by status">
          <option value="">All jobs</option>
          <option value="open">All open jobs</option>
          <optgroup label="To do">
            {Object.entries(VIEWS).map(([value, v]) => (
              <option key={value} value={value}>
                {v.label}
              </option>
            ))}
          </optgroup>
          <optgroup label="Status">
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {STATUS_LABEL[s]}
              </option>
            ))}
          </optgroup>
        </select>
        <button className="btn">Search</button>
        {(q || status) && (
          <Link href="/admin" className="btn-secondary">
            Clear
          </Link>
        )}
      </form>

      {sorted.length === 0 ? (
        <p className="card muted">{q || status ? "No jobs match this search." : "No service requests yet."}</p>
      ) : (
        <ul className="space-y-3">
          {sorted.map((j) => {
            const isOpen = OPEN_STATUSES.includes(j.status);
            return (
              <li key={j.id}>
                <Link
                  href={`/admin/jobs/${j.id}`}
                  className={`card flex flex-col gap-2 p-4 transition hover:border-brand-500 sm:flex-row sm:items-center sm:justify-between ${
                    isOpen && j.priority === "URGENT" ? "border-l-4 border-l-rose-500" : ""
                  }`}
                >
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-stone-500">{jobRef(j.number)}</span>
                      {j.priority === "URGENT" && <span className="badge bg-rose-600 text-white">Urgent</span>}
                      {j.isWarrantyClaim && (
                        <span className="badge bg-fuchsia-100 text-fuchsia-800">Warranty claim</span>
                      )}
                    </p>
                    <p className="font-semibold break-words">{j.title}</p>
                    <p className="muted break-words">
                      {j.customer.name} · {j.category}
                      {j.area && ` · ${j.area}`}
                      {j.technician && ` · ${j.technician.name}`}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 sm:shrink-0 sm:flex-col sm:items-end">
                    <StatusBadge status={j.status} />
                    {isOpen && j.quotes.length > 0 && j.status !== "QUOTED" && (
                      <span className="badge bg-amber-100 text-amber-800">Revision awaiting approval</span>
                    )}
                    {j.invoice?.status === "UNPAID" && (
                      <span className="badge bg-rose-100 text-rose-800">Unpaid {money(j.invoice.total)}</span>
                    )}
                    <span className="text-xs text-stone-500">
                      {isOpen
                        ? `waiting ${age(j.createdAt)}`
                        : formatDate(j.completedAt ?? j.createdAt)}
                    </span>
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
