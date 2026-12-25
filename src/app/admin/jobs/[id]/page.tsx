import { verifyBy } from "@/lib/contact";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireRole } from "@/lib/auth";
import { db } from "@/lib/db";
import {
  CANCELLABLE,
  OPEN_STATUSES,
  PAYMENT_METHODS,
  formatDate,
  formatDateTime,
  invoiceRef,
  jobRef,
  money,
  whatsappLink,
} from "@/lib/constants";
import * as flow from "@/lib/workflow";
import { Attachments, QuoteTable, Stars, StatusBadge, Timeline } from "@/components/ui";
import { ActionForm, SubmitButton } from "@/components/forms";
import { LiveRefresh } from "@/components/live-refresh";
import {
  abortVisitAction,
  assignAction,
  cancelAction,
  correctEmailAction,
  correctPhoneAction,
  declineWarrantyAction,
  markPaidAction,
  resetCodesAction,
  sendQuoteAction,
} from "./actions";
import { CopyLink } from "./copy-link";
import { QuoteBuilder, type QuoteDraft } from "./quote-builder";

export const dynamic = "force-dynamic";

const QUOTE_STATUS: Record<string, { label: string; tone: string }> = {
  SENT: { label: "Waiting for customer", tone: "bg-amber-100 text-amber-800" },
  APPROVED: { label: "Approved", tone: "bg-emerald-100 text-emerald-800" },
  REJECTED: { label: "Declined", tone: "bg-rose-100 text-rose-800" },
  SUPERSEDED: { label: "Replaced", tone: "bg-slate-200 text-slate-600" },
};

const rupees = (paise: number) => (paise ? String(paise / 100) : "");

export default async function AdminJobPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ new?: string | string[] }>;
}) {
  await requireRole("ADMIN");
  const { id } = await params;
  const justCreated = (await searchParams).new === "1";

  // The start and finish codes are never loaded here: only the customer may see them.
  const job = await db.job.findUnique({
    where: { id },
    omit: { startCode: true, finishCode: true },
    include: {
      customer: { select: { name: true, email: true, phone: true, phoneVerifiedAt: true, emailVerifiedAt: true } },
      technician: { select: { id: true, name: true, phone: true } },
      device: true,
      attachments: { orderBy: { createdAt: "asc" } },
      quotes: { orderBy: { version: "desc" }, include: { items: true } },
      parts: true,
      invoice: true,
      feedback: true,
      events: { orderBy: { createdAt: "asc" } },
    },
  });
  if (!job) notFound();

  const isOpen = OPEN_STATUSES.includes(job.status);
  const canAssign =
    ["APPROVED", "ASSIGNED", "EN_ROUTE"].includes(job.status) || (job.isWarrantyClaim && job.status === "NEW");
  const canDeclineWarranty = job.isWarrantyClaim && ["NEW", "ASSIGNED"].includes(job.status);

  const [history, suggestions, parent] = await Promise.all([
    db.job.findMany({
      where: { deviceId: job.deviceId, id: { not: job.id }, createdAt: { lt: job.createdAt } },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        number: true,
        title: true,
        status: true,
        createdAt: true,
        workPerformed: true,
        warrantyUntil: true,
      },
    }),
    canAssign ? flow.suggestTechnicians(job.id) : Promise.resolve([]),
    job.parentJobId
      ? db.job.findUnique({ where: { id: job.parentJobId }, select: { id: true, number: true, warrantyUntil: true } })
      : null,
  ]);

  const [latest] = job.quotes;
  const pending = job.quotes.find((q) => q.status === "SENT");
  const approved = job.quotes.find((q) => q.status === "APPROVED");

  const draft: QuoteDraft = {
    items:
      latest?.items.map((i) => ({
        kind: i.kind,
        description: i.description,
        qty: String(i.qty),
        price: String(i.unitPrice / 100),
      })) ?? [],
    discount: rupees(latest?.discount ?? 0),
    taxPercent: latest?.taxPercent ? String(latest.taxPercent) : "",
    note: latest?.note ?? "",
  };

  const url = flow.trackUrl(job.trackToken);
  const about = `${jobRef(job.number)} (${job.title})`;
  const message =
    pending && isOpen
      ? `Hello ${job.customer.name}, your quotation of ${money(pending.total)} for ${about} is ready. Approve or decline it here: ${url}`
      : job.status === "COMPLETED"
        ? `Hello ${job.customer.name}, ${about} is complete. Your invoice and report are here: ${url}`
        : `Hello ${job.customer.name}, you can track your request ${about} here: ${url}`;

  const nextStep = !isOpen
    ? job.invoice?.status === "UNPAID"
      ? "Collect the payment and mark it paid."
      : ""
    : pending
      ? "Waiting for the customer to approve the quotation."
      : job.status === "REJECTED"
        ? "The customer declined. Revise the quotation or cancel the request."
        : job.status === "NEW" && job.isWarrantyClaim
          ? "Check the warranty claim, then assign a technician."
          : job.status === "NEW"
            ? "Send a quotation."
            : job.status === "APPROVED"
              ? "Assign a technician."
              : "Waiting for the technician.";

  // Until the customer is proven (e.g. a job taken over the phone), sharing the link is the next
  // thing to do, so it moves to the top of the page.
  const by = verifyBy();
  const what = by === "email" ? "email address" : "number";
  const verifiedAt = by === "email" ? job.customer.emailVerifiedAt : job.customer.phoneVerifiedAt;
  // Only whether an account exists; the hash itself is never loaded.
  const hasAccount = !!(await db.user.findFirst({
    where: { id: job.customerId, passwordHash: { not: null } },
    select: { id: true },
  }));
  const shareFirst = isOpen && (justCreated || !verifiedAt);
  const share = (
    <>
      <CopyLink url={url} />
      <a
        href={whatsappLink(job.customer.phone, message)}
        target="_blank"
        rel="noreferrer"
        className="btn w-full"
        data-testid="share-whatsapp"
      >
        Send on WhatsApp
      </a>
    </>
  );

  return (
    <div className="container-page space-y-5">
      <LiveRefresh />

      <div>
        <Link href="/admin" className="text-sm font-medium text-brand-700 hover:underline">
          ← All jobs
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold text-stone-500">{jobRef(job.number)}</span>
          <StatusBadge status={job.status} />
          {job.priority === "URGENT" && <span className="badge bg-rose-600 text-white">Urgent</span>}
          {job.isWarrantyClaim && <span className="badge bg-fuchsia-100 text-fuchsia-800">Warranty claim</span>}
        </div>
        <h1 className="h1 mt-1 break-words">{job.title}</h1>
        {nextStep && <p className="muted mt-1">Next step: {nextStep}</p>}
      </div>

      {shareFirst && (
        <section className="space-y-3 rounded-2xl border border-brand-500 bg-brand-50 p-5" data-testid="share-banner">
          <h2 className="h2">
            {job.isWarrantyClaim || approved
              ? "Send the customer this link"
              : "Send the customer this link to approve"}
          </h2>
          <p className="text-sm">
            {verifiedAt
              ? `This ${what} was verified before. The customer may be asked for a one-time code before approving.`
              : by === "email" && !job.customer.email
                ? "There is no email address yet. Add one in the Customer box, or they cannot approve or see their job codes."
                : `Their ${by === "email" ? "email address" : "phone number"} is not verified yet. They open the link and confirm the ${what} with a one-time code before they can approve or see their job codes.`}
          </p>
          <div className="max-w-md space-y-2">{share}</div>
        </section>
      )}

      {job.isWarrantyClaim && (
        <section className="rounded-2xl border border-fuchsia-300 bg-fuchsia-50 p-5">
          <h2 className="h2">Free warranty claim</h2>
          <p className="mt-1 text-sm">
            This appliance was repaired before and is still under warranty
            {parent && (
              <>
                {" "}
                (
                <Link href={`/admin/jobs/${parent.id}`} className="font-semibold underline">
                  {jobRef(parent.number)}
                </Link>
                {parent.warrantyUntil && `, valid until ${formatDate(parent.warrantyUntil)}`})
              </>
            )}
            . No quotation is needed and nothing is charged.
          </p>
          {canDeclineWarranty && (
            <ActionForm action={declineWarrantyAction.bind(null, job.id)} className="mt-3">
              <SubmitButton className="btn-secondary">Not covered — quote instead</SubmitButton>
            </ActionForm>
          )}
        </section>
      )}

      <div className="grid items-start gap-5 lg:grid-cols-3">
        <div className="min-w-0 space-y-5 lg:col-span-2">
          <section className="card space-y-3">
            <h2 className="h2">Request</h2>
            <p className="text-sm break-words whitespace-pre-wrap">{job.description}</p>
            <dl className="grid gap-3 text-sm sm:grid-cols-2">
              <div>
                <dt className="muted">Service</dt>
                <dd>{job.category}</dd>
              </div>
              <div>
                <dt className="muted">Raised</dt>
                <dd>{formatDateTime(job.createdAt)}</dd>
              </div>
              <div>
                <dt className="muted">Preferred time</dt>
                <dd>{job.preferredTime || "Any time"}</dd>
              </div>
              <div>
                <dt className="muted">Address</dt>
                <dd className="break-words">
                  <a
                    href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(job.address)}`}
                    target="_blank"
                    rel="noreferrer"
                    className="underline"
                  >
                    {job.address}
                  </a>
                  {job.area && <span className="muted"> ({job.area})</span>}
                </dd>
              </div>
            </dl>
            <Attachments items={job.attachments} />
          </section>

          {job.status === "COMPLETED" && (
            <section className="card space-y-3 text-sm">
              <h2 className="h2">Work done</h2>
              <p className="break-words whitespace-pre-wrap">{job.workPerformed}</p>
              {job.technicianNotes && <p className="muted break-words">Technician notes: {job.technicianNotes}</p>}
              {job.parts.length > 0 && (
                <ul className="list-disc pl-5">
                  {job.parts.map((p) => (
                    <li key={p.id}>
                      {p.qty} × {p.name}
                      {p.serialNo && <span className="muted"> (serial {p.serialNo})</span>}
                    </li>
                  ))}
                </ul>
              )}
              <p className="muted">
                {job.completedAt && `Completed ${formatDateTime(job.completedAt)}. `}
                {job.warrantyUntil ? `Warranty until ${formatDate(job.warrantyUntil)}.` : "No warranty."}
              </p>
            </section>
          )}

          {job.feedback && (
            <section className="card">
              <h2 className="h2">Customer feedback</h2>
              <p className="mt-1 text-lg">
                <Stars rating={job.feedback.rating} />
              </p>
              {job.feedback.comment && <p className="mt-1 text-sm break-words">{job.feedback.comment}</p>}
            </section>
          )}

          {job.quotes.length > 0 && (
            <section className="card space-y-3">
              <h2 className="h2">Quotations</h2>
              {job.quotes.map((q, index) => (
                <details key={q.id} open={index === 0} className="rounded-xl border border-stone-200 p-3">
                  <summary className="flex cursor-pointer flex-wrap items-center gap-2 text-sm font-semibold">
                    Version {q.version} · {money(q.total)}
                    <span className={`badge ${QUOTE_STATUS[q.status]?.tone ?? "bg-stone-100"}`}>
                      {QUOTE_STATUS[q.status]?.label ?? q.status}
                    </span>
                  </summary>
                  <p className="muted mt-2">
                    Sent {formatDateTime(q.createdAt)}
                    {q.decidedAt && ` · answered ${formatDateTime(q.decidedAt)}`}
                  </p>
                  {q.rejectReason && (
                    <p className="mt-2 rounded-xl bg-rose-50 px-3 py-2 text-sm break-words text-rose-700">
                      Reason for declining: {q.rejectReason}
                    </p>
                  )}
                  <div className="mt-2 overflow-x-auto">
                    <QuoteTable quote={q} />
                  </div>
                </details>
              ))}
            </section>
          )}

          {isOpen && !job.isWarrantyClaim && (
            <section className="card">
              <details open={latest?.status !== "APPROVED"}>
                <summary className="h2 cursor-pointer">
                  {approved ? "Extra work or changes" : latest ? "Revise quotation" : "Create quotation"}
                </summary>
                {latest && (
                  <p className="muted mt-2">
                    Filled in from version {latest.version}. The new version replaces it, so keep the items that still
                    apply and add any extra work.
                    {approved && " The job cannot be closed until the customer answers."}
                  </p>
                )}
                <ActionForm action={sendQuoteAction.bind(null, job.id)} className="mt-4">
                  {/* A new version remounts the fields with fresh values. */}
                  <QuoteBuilder key={latest?.version ?? 0} initial={draft} />
                  <SubmitButton className="btn mt-4 w-full sm:w-auto">
                    {latest ? `Send version ${latest.version + 1}` : "Send quotation"}
                  </SubmitButton>
                </ActionForm>
              </details>
            </section>
          )}

          <section className="card space-y-3">
            <h2 className="h2">Timeline</h2>
            <Timeline events={job.events} />
          </section>
        </div>

        <div className="min-w-0 space-y-5">
          <section className="card space-y-2 text-sm">
            <h2 className="h2">Customer</h2>
            <p className="font-medium break-words">{job.customer.name}</p>
            <p>
              <a href={`tel:${job.customer.phone}`} className="underline">
                {job.customer.phone}
              </a>
            </p>
            <p className="flex flex-wrap items-center gap-2" data-testid="phone-verification">
              {verifiedAt ? (
                <>
                  <span className="badge bg-emerald-100 text-emerald-800">{by === "email" ? "Email" : "Phone"} verified</span>
                  <span className="text-xs text-stone-500">{formatDate(verifiedAt)}</span>
                </>
              ) : (
                <span className="badge bg-amber-100 text-amber-800">{by === "email" ? "Email" : "Phone"} not verified</span>
              )}
            </p>
            {!job.customer.phoneVerifiedAt && !hasAccount && (
              <details data-testid="correct-phone">
                <summary className="cursor-pointer font-semibold text-brand-700">Fix a wrong number</summary>
                <ActionForm action={correctPhoneAction.bind(null, job.id)} className="mt-2 space-y-2">
                  <input className="input" type="tel" name="phone" required maxLength={20} aria-label="Correct mobile number" />
                  <SubmitButton className="btn-secondary w-full">Save number</SubmitButton>
                </ActionForm>
              </details>
            )}
            {job.customer.email && (
              <p className="break-all">
                <a href={`mailto:${job.customer.email}`} className="underline">
                  {job.customer.email}
                </a>
              </p>
            )}
            {by === "email" && !verifiedAt && !hasAccount && (
              <details data-testid="correct-email">
                <summary className="cursor-pointer font-semibold text-brand-700">
                  {job.customer.email ? "Fix a wrong email" : "Add an email"}
                </summary>
                <ActionForm action={correctEmailAction.bind(null, job.id)} className="mt-2 space-y-2">
                  <input className="input" type="email" name="email" required maxLength={200} aria-label="Customer email" />
                  <SubmitButton className="btn-secondary w-full">Save email</SubmitButton>
                </ActionForm>
              </details>
            )}
          </section>

          <section className="card space-y-3">
            <h2 className="h2">Technician</h2>
            {job.technician ? (
              <p className="text-sm">
                <span className="font-medium">{job.technician.name}</span> ·{" "}
                <a href={`tel:${job.technician.phone}`} className="underline">
                  {job.technician.phone}
                </a>
              </p>
            ) : (
              <p className="muted">No technician assigned.</p>
            )}
            {!canAssign && !job.technician && isOpen && (
              <p className="muted">You can assign one after the customer approves the quotation.</p>
            )}
            {canAssign && suggestions.length === 0 && (
              <p className="muted">
                No active technicians.{" "}
                <Link href="/admin/technicians" className="underline">
                  Add one
                </Link>
                .
              </p>
            )}
            {canAssign && suggestions.length > 0 && (
              <ol className="space-y-3">
                {suggestions.map((s, index) => (
                  <li
                    key={s.id}
                    className={`rounded-xl border p-3 ${index === 0 ? "border-brand-500 bg-brand-50" : "border-stone-200"}`}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold">{s.name}</span>
                      {index === 0 && <span className="badge bg-brand-600 text-white">Recommended</span>}
                      {s.id === job.technicianId && <span className="badge bg-stone-200">Assigned</span>}
                    </div>
                    <p className="muted mt-1">{s.reasons.join(" · ")}</p>
                    {!(s.id === job.technicianId && job.status !== "NEW") && (
                      <ActionForm action={assignAction.bind(null, job.id, s.id)} className="mt-2">
                        <SubmitButton className={index === 0 ? "btn w-full" : "btn-secondary w-full"}>
                          Assign {s.name}
                        </SubmitButton>
                      </ActionForm>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </section>

          <section className="card space-y-3">
            <h2 className="h2">Payment</h2>
            {!job.invoice ? (
              <p className="muted">
                {job.status === "CANCELLED"
                  ? "Cancelled: no invoice."
                  : "The invoice is created when the technician completes the job."}
              </p>
            ) : (
              <>
                <p className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-medium">{invoiceRef(job.invoice.number)}</span>
                  <span className="text-lg font-bold">{money(job.invoice.total)}</span>
                  <span
                    className={`badge ${job.invoice.status === "PAID" ? "bg-emerald-100 text-emerald-800" : "bg-rose-100 text-rose-800"}`}
                  >
                    {job.invoice.status === "PAID" ? "Paid" : "Unpaid"}
                  </span>
                </p>
                {job.invoice.status === "PAID" ? (
                  <p className="muted">
                    {job.invoice.method}
                    {job.invoice.paidAt && ` · ${formatDateTime(job.invoice.paidAt)}`}
                  </p>
                ) : (
                  <ActionForm action={markPaidAction.bind(null, job.id)}>
                    <label className="block">
                      <span className="label">Payment method</span>
                      <select className="input" name="method" required defaultValue="">
                        <option value="" disabled>
                          Choose…
                        </option>
                        {PAYMENT_METHODS.map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                      </select>
                    </label>
                    <SubmitButton className="btn mt-3 w-full">Mark paid</SubmitButton>
                  </ActionForm>
                )}
                <a
                  href={`/api/jobs/${job.id}/pdf?type=invoice`}
                  target="_blank"
                  rel="noreferrer"
                  className="btn-secondary w-full"
                >
                  Invoice PDF
                </a>
              </>
            )}
            {job.status === "COMPLETED" && (
              <a
                href={`/api/jobs/${job.id}/pdf?type=report`}
                target="_blank"
                rel="noreferrer"
                className="btn-secondary w-full"
              >
                Service report PDF
              </a>
            )}
          </section>

          {!shareFirst && (
            <section className="card space-y-3">
              <h2 className="h2">Share with customer</h2>
              {share}
            </section>
          )}

          <section className="card space-y-3 text-sm">
            <h2 className="h2">Appliance</h2>
            <p>
              {[job.device.category, job.device.brand, job.device.model].filter(Boolean).join(" · ")}
              {job.device.serialNo && <span className="muted"> (serial {job.device.serialNo})</span>}
            </p>
            <p className="muted">{job.device.code}</p>
            <Link href={`/admin/label/${job.device.code}`} className="btn-secondary w-full">
              Print QR sticker
            </Link>
            <h3 className="font-semibold">Earlier service</h3>
            {history.length === 0 ? (
              <p className="muted">This is the first request for this appliance.</p>
            ) : (
              <ul className="space-y-2">
                {history.map((h) => (
                  <li key={h.id} className="rounded-xl border border-stone-200 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <Link href={`/admin/jobs/${h.id}`} className="font-semibold underline">
                        {jobRef(h.number)}
                      </Link>
                      <StatusBadge status={h.status} />
                    </div>
                    <p className="mt-1 break-words">{h.title}</p>
                    {h.workPerformed && <p className="muted break-words">{h.workPerformed}</p>}
                    <p className="text-xs text-stone-500">
                      {formatDate(h.createdAt)}
                      {h.warrantyUntil && ` · warranty until ${formatDate(h.warrantyUntil)}`}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {isOpen && (
            <section className="card space-y-3">
              <h2 className="h2">Verification codes</h2>
              <p className="muted">
                Only the customer can see the start and finish codes. Reset them if they are locked or were shared too
                early.
              </p>
              {job.failedCodes >= 25 ? (
                <p className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800">
                  Locked for good after {job.failedCodes} wrong codes. Resetting will not help: stop the visit if one is
                  under way, cancel this request and create a new one.
                </p>
              ) : (
                job.failedCodes > 0 && <p className="muted">{job.failedCodes} of 25 wrong codes used on this job.</p>
              )}
              {job.codeAttempts > 0 && (
                <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-800">
                  {job.codeAttempts >= 5
                    ? "Locked: too many wrong codes. Reset them."
                    : `${job.codeAttempts} wrong code attempt${job.codeAttempts > 1 ? "s" : ""}.`}
                </p>
              )}
              <ActionForm action={resetCodesAction.bind(null, job.id)}>
                <SubmitButton className="btn-secondary w-full">Reset codes</SubmitButton>
              </ActionForm>
            </section>
          )}

          {(job.status === "EN_ROUTE" || job.status === "IN_PROGRESS") && (
            <section className="card" data-testid="abort-visit">
              <details>
                <summary className="cursor-pointer text-sm font-semibold text-rose-700">Stop this visit</summary>
                <p className="muted mt-2">
                  Use this if the technician cannot finish. The job returns to assignment with new codes.
                </p>
                <ActionForm action={abortVisitAction.bind(null, job.id)} className="mt-3 space-y-3">
                  <label className="block">
                    <span className="label">Reason</span>
                    <input className="input" name="reason" required maxLength={300} />
                  </label>
                  <SubmitButton className="btn-danger w-full">Stop the visit</SubmitButton>
                </ActionForm>
              </details>
            </section>
          )}

          {CANCELLABLE.includes(job.status) && (
            <section className="card">
              <details>
                <summary className="cursor-pointer text-sm font-semibold text-rose-700">Cancel this request</summary>
                <ActionForm action={cancelAction.bind(null, job.id)} className="mt-3">
                  <label className="block">
                    <span className="label">Reason (optional)</span>
                    <input className="input" name="reason" maxLength={300} />
                  </label>
                  <SubmitButton className="btn-danger mt-3 w-full">Cancel request</SubmitButton>
                </ActionForm>
              </details>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
