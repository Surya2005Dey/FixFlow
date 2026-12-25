// Appliance Passport. Anyone holding the QR code can open this page, so it must never
// show the customer's name, phone, email, address, prices or tracking tokens.
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/forms";
import { PhoneVerify } from "@/components/phone-verify";
import { currentUser } from "@/lib/auth";
import { OPEN_STATUSES, formatDate } from "@/lib/constants";
import { contactOf, verifyBy, WORDS } from "@/lib/contact";
import { db } from "@/lib/db";
import { hasProven } from "@/lib/phone-session";
import { FileField } from "../../request/file-field";
import { reportProblem } from "./actions";
import { cloudUploads } from "@/lib/uploads";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Appliance Passport — FixFlow",
  robots: { index: false, follow: false },
};

/** The owner's number and address are read only to check the proof. They never reach the page. */
async function ownerProven(code: string) {
  const device = await db.device.findUnique({
    where: { code },
    select: { customer: { select: { phone: true, email: true } } },
  });
  return !!device && hasProven(contactOf(device.customer));
}

export default async function PassportPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const device = await db.device.findUnique({
    where: { code: code.toUpperCase() },
    select: {
      code: true,
      customerId: true,
      category: true,
      brand: true,
      model: true,
      jobs: {
        orderBy: { completedAt: "desc" },
        select: {
          id: true,
          status: true,
          title: true,
          workPerformed: true,
          completedAt: true,
          warrantyUntil: true,
          parts: { select: { id: true, name: true, qty: true } },
        },
      },
    },
  });
  if (!device) notFound();

  const user = await currentUser();
  const isOwner = user?.id === device.customerId;
  const history = device.jobs.filter((j) => j.status === "COMPLETED");
  const hasOpenRequest = device.jobs.some((j) => OPEN_STATUSES.includes(j.status));
  // The latest warranty end date across all repairs.
  const warrantyUntil = history.reduce<Date | null>(
    (latest, j) => (j.warrantyUntil && (!latest || j.warrantyUntil > latest) ? j.warrantyUntil : latest),
    null,
  );
  const covered = !!warrantyUntil && warrantyUntil > new Date();
  const needsPhone = !hasOpenRequest && device.jobs.length > 0 && !(await ownerProven(device.code));

  return (
    <div className="container-page max-w-2xl space-y-4">
      <section className="card">
        <p className="text-xs font-semibold tracking-wide text-brand-700 uppercase">Appliance Passport</p>
        <h1 className="h1 mt-1 break-words">{[device.brand, device.model].filter(Boolean).join(" ") || device.category}</h1>
        <p className="muted">
          {device.category} · <span className="font-mono">{device.code}</span>
        </p>
        <p
          className={`mt-4 rounded-xl px-3 py-2 text-sm font-semibold ${covered ? "bg-emerald-50 text-emerald-800" : "bg-stone-100 text-stone-600"}`}
        >
          {!warrantyUntil
            ? "No warranty on record."
            : covered
              ? `Under warranty until ${formatDate(warrantyUntil)}.`
              : `Warranty ended on ${formatDate(warrantyUntil)}.`}
        </p>
      </section>

      <section className="card">
        <h2 className="h2">Service history</h2>
        {history.length === 0 ? (
          <p className="muted mt-2">No completed repairs yet.</p>
        ) : (
          <ol className="mt-3 divide-y divide-stone-100">
            {history.map((j) => (
              <li key={j.id} className="py-3 first:pt-0 last:pb-0">
                {j.completedAt && <p className="text-xs text-stone-500">{formatDate(j.completedAt)}</p>}
                <p className="font-semibold break-words">{j.title}</p>
                <p className="mt-1 text-sm break-words whitespace-pre-line text-stone-600">{j.workPerformed}</p>
                {j.parts.length > 0 && (
                  <p className="muted mt-1">Parts: {j.parts.map((p) => `${p.name} × ${p.qty}`).join(", ")}</p>
                )}
              </li>
            ))}
          </ol>
        )}
      </section>

      {needsPhone ? (
        <PhoneVerify
          by={verifyBy()}
          target={{ kind: "device", code: device.code }}
          title="Report a problem"
          help={`Enter the ${WORDS[verifyBy()].name} registered for this appliance. We send it a 6 digit code, then you can describe the problem.`}
        />
      ) : (
        <section className="card">
          <h2 className="h2">Report a problem</h2>
          {hasOpenRequest ? (
            <p className="muted mt-2">
              A request is already open for this appliance.{" "}
              {isOwner ? (
                <Link href="/my" className="font-semibold text-brand-700 underline">
                  See my requests
                </Link>
              ) : (
                "Use the tracking link sent to the owner."
              )}
            </p>
          ) : device.jobs.length === 0 ? (
            <p className="muted mt-2">
              <Link href="/request" className="font-semibold text-brand-700 underline">
                Book a repair
              </Link>{" "}
              to send your first request.
            </p>
          ) : (
            <>
              <p className="muted mt-1">
                {covered
                  ? "This appliance is under warranty, so your report is raised as a warranty claim."
                  : "We will use the address from the last visit."}
              </p>
              <div data-testid="report-form">
                <ActionForm action={reportProblem.bind(null, device.code)} directUpload={cloudUploads()} className="mt-4 space-y-4">
                  <label className="block">
                    <span className="label">Problem in a few words</span>
                    <input className="input" name="title" required maxLength={120} />
                  </label>
                  <label className="block">
                    <span className="label">Details</span>
                    <textarea className="input" name="description" required rows={3} maxLength={2000} />
                  </label>
                  <label className="block">
                    <span className="label">Preferred time</span>
                    <input className="input" name="preferredTime" maxLength={80} placeholder="e.g. Tomorrow after 4 pm" />
                  </label>
                  <FileField />
                  <SubmitButton className="btn w-full">Report problem</SubmitButton>
                </ActionForm>
              </div>
            </>
          )}
        </section>
      )}
    </div>
  );
}
