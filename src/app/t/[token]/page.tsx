import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/forms";
import { LiveRefresh } from "@/components/live-refresh";
import { PhoneVerify } from "@/components/phone-verify";
import { Attachments, QuoteTable, Stars, StatusBadge, Timeline } from "@/components/ui";
import { currentUser } from "@/lib/auth";
import { CANCELLABLE, OPEN_STATUSES, formatDate, formatDateTime, jobRef, money } from "@/lib/constants";
import { contactOf, maskContact, verifyBy, WORDS } from "@/lib/contact";
import { db } from "@/lib/db";
import { maskPhone } from "@/lib/phone";
import { hasProven } from "@/lib/phone-session";
import { approveQuote, cancelRequest, createAccount, declineQuote, resetPassword, sendFeedback } from "./actions";
import { InvoiceCard } from "./invoice-card";
import { Progress, nextStep } from "./progress";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Track your request — FixFlow",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

const QUOTE_STATUS: Record<string, string> = {
  SENT: "Waiting for you",
  APPROVED: "Approved",
  REJECTED: "Declined",
  SUPERSEDED: "Replaced",
};

function CodeCard({ title, code, help, testId }: { title: string; code: string; help: string; testId: string }) {
  return (
    <section
      className="rounded-2xl border-2 border-dashed border-brand-500 bg-brand-50 p-5 text-center"
      data-testid={testId}
    >
      <h2 className="text-sm font-semibold tracking-wide text-brand-700 uppercase">{title}</h2>
      <p className="mt-2 pl-[0.4em] font-mono text-5xl font-bold tracking-[0.4em]">{code}</p>
      <p className="mt-3 text-sm text-stone-600">{help}</p>
    </section>
  );
}

export default async function TrackingPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const job = await db.job.findUnique({
    where: { trackToken: token },
    // The visit codes and the password hash are never loaded here.
    omit: { startCode: true, finishCode: true },
    include: {
      customer: { select: { name: true, email: true, phone: true } },
      technician: { select: { name: true, phone: true } },
      device: true,
      quotes: { orderBy: { version: "desc" }, include: { items: true } },
      attachments: {
        orderBy: { createdAt: "asc" },
        select: { id: true, mime: true, originalName: true, kind: true },
      },
      parts: true,
      invoice: true,
      feedback: true,
      events: { orderBy: { createdAt: "asc" } },
    },
  });
  if (!job) notFound();

  const open = OPEN_STATUSES.includes(job.status);
  const pending = open ? job.quotes.find((q) => q.status === "SENT") : undefined;
  const approved = job.quotes.find((q) => q.status === "APPROVED");
  const older = job.quotes.filter((q) => q !== pending && q !== approved);
  const completed = job.status === "COMPLETED";
  const showStartCode = job.status === "ASSIGNED" || job.status === "EN_ROUTE";
  const showFinishCode = job.status === "IN_PROGRESS";
  const pdf = (type: "invoice" | "report") => `/api/jobs/${job.id}/pdf?type=${type}&t=${encodeURIComponent(token)}`;

  // Offer an account to someone signed out, if the record has none and the email is free.
  let offerAccount = false;
  let offerReset = false;
  if (!(await currentUser())) {
    offerReset = !!(await db.user.findFirst({
      where: { id: job.customerId, role: "CUSTOMER", passwordHash: { not: null } },
      select: { id: true },
    }));
    const [claimable, taken] = await Promise.all([
      db.user.findFirst({ where: { id: job.customerId, role: "CUSTOMER", passwordHash: null }, select: { id: true } }),
      db.user.findFirst({ where: { email: job.customer.email, passwordHash: { not: null } }, select: { id: true } }),
    ]);
    offerAccount = !!claimable && !taken && !!job.customer.email;
  }

  // The link is enough to look. Acting, or seeing a visit code, needs the job's phone or email.
  const by = verifyBy();
  const contact = contactOf(job.customer);
  const proven = await hasProven(contact);
  const codes =
    proven && (showStartCode || showFinishCode)
      ? await db.job.findUnique({ where: { trackToken: token }, select: { startCode: true, finishCode: true } })
      : null;
  const needsPhone =
    !proven &&
    (showStartCode ||
      showFinishCode ||
      !!pending ||
      CANCELLABLE.includes(job.status) ||
      (completed && !job.feedback) ||
      offerAccount ||
      offerReset);

  return (
    <div className="container-page">
      <LiveRefresh token={token} />

      <header>
        <p className="muted">
          {jobRef(job.number)} · raised {formatDateTime(job.createdAt)}
        </p>
        <h1 className="h1 mt-1 break-words">{job.title}</h1>
        <div className="mt-2 flex flex-wrap gap-2">
          <StatusBadge status={job.status} />
          {job.priority === "URGENT" && <span className="badge bg-rose-100 text-rose-800">Urgent</span>}
          {job.isWarrantyClaim && <span className="badge bg-teal-100 text-teal-800">Warranty claim</span>}
        </div>
      </header>

      <section className="card mt-4">
        <Progress status={job.status} warranty={job.isWarrantyClaim} />
        <p className="mt-3 text-sm text-stone-600">{nextStep(job.status, job.isWarrantyClaim)}</p>
        <p className="muted mt-2">
          Keep this link private: anyone with it can see this request. Only your {by} unlocks the visit codes and price
          approval.
        </p>
      </section>

      {needsPhone && !contact && (
        <p className="card mt-4 max-w-xl border-amber-300" data-testid="no-contact">
          This request has no email address yet. Please call the shop to add one. Then you can see your visit codes and
          approve the price.
        </p>
      )}
      {needsPhone && contact && (
        <div className="mt-4 max-w-xl">
          <PhoneVerify
            by={by}
            target={{ kind: "job", token }}
            hint={maskContact(contact)}
            title={`Verify your ${by} to continue`}
            help={`${
              showStartCode || showFinishCode
                ? "Your visit code is hidden until we know it is you. We send a 6 digit code to"
                : pending
                  ? "To approve or decline the price, enter the code we send to"
                  : "To make changes here, enter the code we send to"
            } the ${by === "email" ? "email address" : "number"} on this request.`}
          />
        </div>
      )}

      <div className="mt-4 grid items-start gap-4 lg:grid-cols-3">
        {/* Things to act on come first on phones. */}
        <div className="space-y-4 lg:order-2">
          {codes && (showStartCode || showFinishCode) && job.failedCodes > 0 && (
            <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
              {job.failedCodes} wrong code {job.failedCodes === 1 ? "try has" : "tries have"} been made on this job. Call
              the shop if nobody is at your door.
            </p>
          )}
          {codes && showStartCode && (
            <CodeCard
              testId="start-code"
              title="Start code"
              code={codes.startCode}
              help="Give this code to the technician only when they are at your door and you want the work to begin. Never share it on a phone call."
            />
          )}
          {codes && showFinishCode && (
            <CodeCard
              testId="finish-code"
              title="Finish code"
              code={codes.finishCode}
              help="Give this code to the technician only when the work is done and you have checked that it works. It closes the job."
            />
          )}

          {job.invoice && <InvoiceCard invoice={job.invoice} pdfUrl={pdf("invoice")} />}

          {job.technician && job.status !== "CANCELLED" && (
            <section className="card">
              <h2 className="h2">Your technician</h2>
              <p className="mt-2 font-medium">{job.technician.name}</p>
              <a href={`tel:${job.technician.phone}`} className="btn-secondary mt-3 w-full">
                Call {job.technician.phone}
              </a>
            </section>
          )}

          {completed && (
            <section className="card">
              <h2 className="h2">Warranty and report</h2>
              <p className="mt-2 text-sm">
                {!job.warrantyUntil
                  ? "No warranty was given on this job."
                  : job.warrantyUntil > new Date()
                    ? `Under warranty until ${formatDate(job.warrantyUntil)}.`
                    : `Warranty ended on ${formatDate(job.warrantyUntil)}.`}
              </p>
              <a href={pdf("report")} className="btn-secondary mt-3 w-full">
                Download service report (PDF)
              </a>
            </section>
          )}

          <section className="card">
            <h2 className="h2">Appliance Passport</h2>
            <p className="muted mt-1">
              {[job.device.category, job.device.brand, job.device.model].filter(Boolean).join(" · ")}
            </p>
            <Link href={`/d/${job.device.code}`} className="btn-secondary mt-3 w-full">
              Open passport {job.device.code}
            </Link>
          </section>
        </div>

        <div className="space-y-4 lg:order-1 lg:col-span-2">
          {pending && (
            <section className="card border-amber-300">
              <h2 className="h2">
                Quotation v{pending.version}: {money(pending.total)}
              </h2>
              <p className="muted mt-1 mb-4">
                {approved
                  ? "This is a revised quotation. The job cannot be closed until you decide. If you decline it, the quotation you approved earlier stays."
                  : "Work starts only after you approve the price."}
              </p>
              <QuoteTable quote={pending} />
              {proven ? (
                <>
                  <div data-testid="approve-quote">
                    <ActionForm action={approveQuote.bind(null, token, pending.id)} className="mt-4">
                      <SubmitButton className="btn w-full">Approve {money(pending.total)}</SubmitButton>
                    </ActionForm>
                  </div>
                  <details className="mt-3" data-testid="decline-quote">
                    <summary className="cursor-pointer text-sm font-semibold text-rose-700">
                      Decline this quotation
                    </summary>
                    <ActionForm action={declineQuote.bind(null, token, pending.id)} className="mt-3 space-y-3">
                      <label className="block">
                        <span className="label">Reason (optional)</span>
                        <textarea className="input" name="reason" rows={2} maxLength={300} />
                      </label>
                      <SubmitButton className="btn-danger w-full">Decline</SubmitButton>
                    </ActionForm>
                  </details>
                </>
              ) : (
                <p className="muted mt-4">Verify your {WORDS[by].name} above to approve or decline.</p>
              )}
            </section>
          )}

          {completed && (
            <section className="card" data-testid="feedback">
              <h2 className="h2">How was our service?</h2>
              {job.feedback ? (
                <div className="mt-2">
                  <Stars rating={job.feedback.rating} />
                  {job.feedback.comment && <p className="muted mt-1">{job.feedback.comment}</p>}
                </div>
              ) : !proven ? (
                <p className="muted mt-2">Verify your {WORDS[by].name} above to rate this job.</p>
              ) : (
                <ActionForm action={sendFeedback.bind(null, token)} className="mt-3 space-y-3">
                  <fieldset>
                    <legend className="label">Your rating (1 = poor, 5 = great)</legend>
                    <div className="flex gap-2">
                      {[1, 2, 3, 4, 5].map((n) => (
                        <label key={n} className="cursor-pointer">
                          <input type="radio" name="rating" value={n} required className="peer sr-only" />
                          <span className="flex size-11 items-center justify-center rounded-xl border border-stone-300 text-sm font-semibold peer-checked:border-amber-500 peer-checked:bg-amber-100 peer-focus-visible:ring-2 peer-focus-visible:ring-brand-500">
                            {n}★
                          </span>
                        </label>
                      ))}
                    </div>
                  </fieldset>
                  <label className="block">
                    <span className="label">Comment (optional)</span>
                    <textarea className="input" name="comment" rows={3} maxLength={500} />
                  </label>
                  <SubmitButton>Send feedback</SubmitButton>
                </ActionForm>
              )}
            </section>
          )}

          {completed && (
            <section className="card">
              <h2 className="h2">Work performed</h2>
              <p className="mt-2 text-sm whitespace-pre-line">{job.workPerformed}</p>
              {job.parts.length > 0 && (
                <ul className="mt-3 list-disc pl-5 text-sm text-stone-600">
                  {job.parts.map((p) => (
                    <li key={p.id}>
                      {p.name} × {p.qty}
                      {p.serialNo && ` (serial ${p.serialNo})`}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {approved && (
            <section className="card">
              <details open={!completed && !pending}>
                <summary className="h2 cursor-pointer">
                  Approved quotation v{approved.version}: {money(approved.total)}
                </summary>
                <div className="mt-4">
                  <QuoteTable quote={approved} />
                </div>
              </details>
            </section>
          )}

          {older.length > 0 && (
            <section className="card">
              <details>
                <summary className="h2 cursor-pointer">Other quotation versions ({older.length})</summary>
                <div className="mt-4 space-y-5">
                  {older.map((q) => (
                    <div key={q.id}>
                      <p className="mb-2 text-sm font-semibold">
                        v{q.version} · {QUOTE_STATUS[q.status] ?? q.status}
                        {q.rejectReason && <span className="muted font-normal"> — {q.rejectReason}</span>}
                      </p>
                      <QuoteTable quote={q} />
                    </div>
                  ))}
                </div>
              </details>
            </section>
          )}

          <section className="card">
            <h2 className="h2">Request details</h2>
            <p className="mt-2 text-sm break-words whitespace-pre-line">{job.description}</p>
            <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
              <div>
                <dt className="muted">Name</dt>
                <dd>{job.customer.name}</dd>
              </div>
              <div>
                <dt className="muted">Phone</dt>
                <dd data-testid="customer-phone">{proven ? job.customer.phone : maskPhone(job.customer.phone)}</dd>
              </div>
              <div>
                <dt className="muted">Address</dt>
                <dd className="break-words">
                  {job.address}
                  {job.area && `, ${job.area}`}
                </dd>
              </div>
              <div>
                <dt className="muted">Preferred time</dt>
                <dd>{job.preferredTime || "Any time"}</dd>
              </div>
            </dl>
            <h3 className="mt-5 mb-2 text-sm font-semibold">Photos and videos</h3>
            <Attachments items={job.attachments} token={token} />
          </section>

          <section className="card">
            <h2 className="h2 mb-4">Timeline</h2>
            <Timeline events={job.events} />
          </section>

          {proven && offerAccount && (
            <section className="card border-brand-500" data-testid="create-account">
              <h2 className="h2">Create an account to see all your appliances</h2>
              <p className="muted mt-1">
                Set a password for {job.customer.email}. You can then see your requests and appliances in one place.
              </p>
              <ActionForm action={createAccount.bind(null, token)} className="mt-3 space-y-3">
                <label className="block">
                  <span className="label">New password (at least 8 characters)</span>
                  <input
                    className="input"
                    type="password"
                    name="password"
                    required
                    minLength={8}
                    maxLength={72}
                    autoComplete="new-password"
                  />
                </label>
                <SubmitButton>Create account</SubmitButton>
              </ActionForm>
            </section>
          )}

          {proven && offerReset && (
            <details className="card" data-testid="reset-account-password">
              <summary className="cursor-pointer text-sm font-semibold">Forgot your account password?</summary>
              <ActionForm action={resetPassword.bind(null, token)} className="mt-3 space-y-3">
                <label className="block">
                  <span className="label">New password (at least 8 characters)</span>
                  <input className="input" type="password" name="password" required minLength={8} maxLength={72} autoComplete="new-password" />
                </label>
                <SubmitButton>Set new password</SubmitButton>
              </ActionForm>
            </details>
          )}

          {proven && CANCELLABLE.includes(job.status) && (
            <details className="card" data-testid="cancel-request">
              <summary className="cursor-pointer text-sm font-semibold text-rose-700">Cancel this request</summary>
              <ActionForm action={cancelRequest.bind(null, token)} className="mt-3 space-y-3">
                <label className="block">
                  <span className="label">Reason (optional)</span>
                  <input className="input" name="reason" maxLength={300} />
                </label>
                <SubmitButton className="btn-danger">Yes, cancel the request</SubmitButton>
              </ActionForm>
            </details>
          )}
        </div>
      </div>
    </div>
  );
}
