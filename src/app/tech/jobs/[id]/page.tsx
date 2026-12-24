import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/forms";
import { LiveRefresh } from "@/components/live-refresh";
import { Attachments, QuoteTable, StatusBadge, Timeline } from "@/components/ui";
import { requireRole } from "@/lib/auth";
import { formatDate, jobRef } from "@/lib/constants";
import { db } from "@/lib/db";
import { finishJob, onTheWay, startJob } from "./actions";
import { PartsRows } from "./parts-rows";
import { cloudUploads } from "@/lib/uploads";

export const dynamic = "force-dynamic";

export default async function TechJob({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ photos?: string }>;
}) {
  const user = await requireRole("TECHNICIAN");
  const { id } = await params;
  const { photos } = await searchParams;

  // Explicit select: startCode, finishCode and trackToken must never reach this browser.
  // They are what proves that the technician really met the customer.
  const job = await db.job.findFirst({
    where: { id, technicianId: user.id },
    select: {
      id: true,
      number: true,
      title: true,
      description: true,
      category: true,
      address: true,
      area: true,
      preferredTime: true,
      priority: true,
      status: true,
      isWarrantyClaim: true,
      workPerformed: true,
      technicianNotes: true,
      warrantyUntil: true,
      createdAt: true,
      completedAt: true,
      deviceId: true,
      customer: { select: { name: true, phone: true } },
      device: { select: { brand: true, model: true, serialNo: true } },
      attachments: {
        orderBy: { createdAt: "asc" },
        select: { id: true, mime: true, originalName: true, kind: true },
      },
      quotes: {
        orderBy: { version: "desc" },
        select: {
          version: true,
          status: true,
          subtotal: true,
          discount: true,
          taxPercent: true,
          tax: true,
          total: true,
          note: true,
          items: { select: { id: true, kind: true, description: true, qty: true, unitPrice: true } },
        },
      },
      parts: { select: { id: true, name: true, qty: true, serialNo: true } },
      events: {
        orderBy: { createdAt: "asc" },
        select: { id: true, actor: true, message: true, createdAt: true },
      },
    },
  });
  if (!job) notFound();

  const history = await db.job.findMany({
    where: { deviceId: job.deviceId, id: { not: job.id }, createdAt: { lt: job.createdAt } },
    orderBy: { createdAt: "desc" },
    take: 10,
    select: {
      id: true,
      number: true,
      title: true,
      status: true,
      createdAt: true,
      completedAt: true,
      workPerformed: true,
      technicianNotes: true,
      warrantyUntil: true,
      technician: { select: { name: true } },
      parts: { select: { id: true, name: true, qty: true, serialNo: true } },
    },
  });

  const approved = job.quotes.find((q) => q.status === "APPROVED");
  const pending = job.quotes.find((q) => q.status === "SENT");
  const open = !["COMPLETED", "CANCELLED"].includes(job.status);
  const fullAddress = [job.address, job.area].filter(Boolean).join(", ");
  const appliance = [job.category, job.device.brand, job.device.model].filter(Boolean).join(" · ");

  const partsList = (parts: { id: string; name: string; qty: number; serialNo: string }[]) => (
    <ul className="list-disc pl-5 text-sm">
      {parts.map((p) => (
        <li key={p.id}>
          {p.name} × {p.qty}
          {p.serialNo && <span className="text-stone-500"> (serial {p.serialNo})</span>}
        </li>
      ))}
    </ul>
  );

  return (
    <div className="container-page max-w-2xl space-y-4">
      <LiveRefresh />
      <Link href="/tech" className="text-sm font-semibold text-brand-700">
        ← My jobs
      </Link>

      <header className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold text-stone-500">{jobRef(job.number)}</span>
          <StatusBadge status={job.status} />
          {job.priority === "URGENT" && open && <span className="badge bg-rose-600 text-white">Urgent</span>}
          {job.isWarrantyClaim && <span className="badge bg-emerald-100 text-emerald-800">Warranty claim</span>}
        </div>
        <h1 className="h1">{job.title}</h1>
      </header>

      {pending && open && (
        <p role="alert" className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          Quotation version {pending.version} is waiting for the customer&apos;s approval. You cannot start or finish
          the work until they answer.
          {approved && " Do only the work in the approved quotation below."}
        </p>
      )}
      {photos === "failed" && (
        <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">
          The job was completed, but the after-repair files could not be saved. Please tell the office.
        </p>
      )}

      <section className="card space-y-3">
        <div>
          <h2 className="h2">{job.customer.name}</h2>
          <p className="muted">{fullAddress}</p>
          {job.preferredTime && <p className="muted">Preferred time: {job.preferredTime}</p>}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <a className="btn-secondary" href={`tel:${job.customer.phone.replace(/[^\d+]/g, "")}`}>
            Call {job.customer.phone}
          </a>
          <a
            className="btn-secondary"
            href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(fullAddress)}`}
            target="_blank"
            rel="noreferrer"
          >
            Open in Maps
          </a>
        </div>
      </section>

      {job.status === "ASSIGNED" && (
        <ActionForm key="en-route" action={onTheWay.bind(null, job.id)}>
          <SubmitButton className="btn w-full">I&apos;m on the way</SubmitButton>
        </ActionForm>
      )}

      {(job.status === "ASSIGNED" || job.status === "EN_ROUTE") && (
        <section key="start" className="card">
          <h2 className="h2">Start work</h2>
          <p className="muted mb-3">At the customer&apos;s place, ask for the 4 digit start code.</p>
          <ActionForm action={startJob.bind(null, job.id)}>
            <label className="label" htmlFor="start-code">
              Start code
            </label>
            <input
              id="start-code"
              name="code"
              className="input mb-3 text-center !text-2xl tracking-[0.5em]"
              inputMode="numeric"
              pattern="[0-9]{4}"
              maxLength={4}
              autoComplete="off"
              required
            />
            <SubmitButton className="btn w-full">Start work</SubmitButton>
          </ActionForm>
        </section>
      )}

      {job.status === "IN_PROGRESS" && (
        <section key="finish" className="card">
          <h2 className="h2 mb-3">Completion report</h2>
          <ActionForm action={finishJob.bind(null, job.id)} directUpload={cloudUploads()} className="space-y-4">
            <div>
              <label className="label" htmlFor="work">
                Work performed
              </label>
              <textarea id="work" name="workPerformed" className="input" rows={4} maxLength={2000} required />
            </div>
            <div>
              <label className="label" htmlFor="notes">
                Technician notes
              </label>
              <textarea id="notes" name="technicianNotes" className="input" rows={3} maxLength={2000} />
            </div>
            <PartsRows />
            {job.isWarrantyClaim ? (
              <p className="muted">Warranty repair: the original warranty end date stays the same.</p>
            ) : (
              <div>
                <label className="label" htmlFor="warranty">
                  Warranty (days)
                </label>
                <input
                  id="warranty"
                  name="warrantyDays"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={1825}
                  defaultValue={90}
                  required
                  className="input"
                />
              </div>
            )}
            <div>
              <label className="label" htmlFor="files">
                After-repair photos or video (optional)
              </label>
              <input
                id="files"
                name="files"
                type="file"
                multiple
                accept="image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime"
                className="input"
              />
              <p className="muted mt-1">Up to 5 files, 25 MB each, 50 MB in total.</p>
            </div>
            <div>
              <label className="label" htmlFor="finish-code">
                Finish code (ask the customer when the work is done)
              </label>
              <input
                id="finish-code"
                name="code"
                className="input text-center !text-2xl tracking-[0.5em]"
                inputMode="numeric"
                pattern="[0-9]{4}"
                maxLength={4}
                autoComplete="off"
                required
              />
            </div>
            <SubmitButton className="btn w-full">Complete job</SubmitButton>
          </ActionForm>
        </section>
      )}

      {job.status === "COMPLETED" && (
        <section className="card space-y-3">
          <h2 className="h2">Service report</h2>
          {job.completedAt && <p className="muted">Completed {formatDate(job.completedAt)}</p>}
          <div>
            <h3 className="label">Work performed</h3>
            <p className="text-sm whitespace-pre-wrap">{job.workPerformed}</p>
          </div>
          {job.technicianNotes && (
            <div>
              <h3 className="label">Technician notes</h3>
              <p className="text-sm whitespace-pre-wrap">{job.technicianNotes}</p>
            </div>
          )}
          <div>
            <h3 className="label">Parts used</h3>
            {job.parts.length ? partsList(job.parts) : <p className="muted">No parts.</p>}
          </div>
          <p className="text-sm">
            {job.warrantyUntil ? `Warranty until ${formatDate(job.warrantyUntil)}` : "No warranty given."}
          </p>
          <a className="btn w-full" href={`/api/jobs/${job.id}/pdf?type=report`} target="_blank" rel="noreferrer">
            Service report (PDF)
          </a>
        </section>
      )}

      <section className="card space-y-3">
        <h2 className="h2">Problem</h2>
        <p className="text-sm whitespace-pre-wrap">{job.description}</p>
        <p className="muted">
          {appliance}
          {job.device.serialNo && ` · serial ${job.device.serialNo}`}
        </p>
        <Attachments items={job.attachments} />
      </section>

      {(approved || job.isWarrantyClaim) && (
        <section className="card">
          <h2 className="h2 mb-3">{job.isWarrantyClaim ? "Warranty claim" : "Approved work"}</h2>
          {job.isWarrantyClaim || !approved ? (
            <p className="muted">Covered by warranty. Do not collect any money.</p>
          ) : (
            <QuoteTable quote={approved} />
          )}
        </section>
      )}

      <section className="card space-y-4">
        <h2 className="h2">Earlier service of this appliance</h2>
        {history.length === 0 && <p className="muted">No earlier service records.</p>}
        {history.map((h) => (
          <article key={h.id} className="space-y-1 border-t border-stone-100 pt-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-stone-500">{jobRef(h.number)}</span>
              <StatusBadge status={h.status} />
              <span className="text-xs text-stone-500">{formatDate(h.completedAt ?? h.createdAt)}</span>
            </div>
            <p className="text-sm font-semibold">{h.title}</p>
            {h.technician && <p className="muted">Technician: {h.technician.name}</p>}
            {h.workPerformed && <p className="text-sm whitespace-pre-wrap">{h.workPerformed}</p>}
            {h.technicianNotes && <p className="muted whitespace-pre-wrap">Notes: {h.technicianNotes}</p>}
            {h.parts.length > 0 && partsList(h.parts)}
            {h.warrantyUntil && <p className="muted">Warranty until {formatDate(h.warrantyUntil)}</p>}
          </article>
        ))}
      </section>

      <section className="card">
        <h2 className="h2 mb-3">Timeline</h2>
        <Timeline events={job.events} />
      </section>
    </div>
  );
}
