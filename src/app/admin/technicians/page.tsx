import { requireRole } from "@/lib/auth";
import { db } from "@/lib/db";
import { CATEGORIES } from "@/lib/constants";
import { Stars } from "@/components/ui";
import { ActionForm, SubmitButton } from "@/components/forms";
import { LiveRefresh } from "@/components/live-refresh";
import { addTechnician, resetTechnicianPassword, setTechnicianActive } from "./actions";
import { ACTIVE_JOB_STATUSES } from "./active-statuses";

export const dynamic = "force-dynamic";

export default async function TechniciansPage() {
  await requireRole("ADMIN");
  const technicians = await db.user.findMany({
    where: { role: "TECHNICIAN" },
    orderBy: [{ active: "desc" }, { name: "asc" }],
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      skills: true,
      area: true,
      active: true,
      techJobs: { select: { status: true, feedback: { select: { rating: true } } } },
    },
  });

  return (
    <div className="container-page space-y-6">
      <LiveRefresh />
      <h1 className="h1">Technicians</h1>

      <div className="grid items-start gap-5 lg:grid-cols-3">
        <div className="min-w-0 space-y-3 lg:col-span-2">
          {technicians.length === 0 && <p className="card muted">No technicians yet. Add your first one.</p>}
          {technicians.map((t) => {
            const activeJobs = t.techJobs.filter((j) => ACTIVE_JOB_STATUSES.includes(j.status)).length;
            const completed = t.techJobs.filter((j) => j.status === "COMPLETED").length;
            const ratings = t.techJobs.flatMap((j) => (j.feedback ? [j.feedback.rating] : []));
            const rating = ratings.length ? ratings.reduce((a, b) => a + b, 0) / ratings.length : null;
            return (
              <article
                key={t.id}
                className={`card space-y-3 p-4 ${t.active ? "" : "bg-stone-100"}`}
                data-testid="technician-card"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h2 className="h2 break-words">{t.name}</h2>
                    <p className="muted break-all">
                      <a href={`tel:${t.phone}`} className="underline">
                        {t.phone}
                      </a>{" "}
                      · {t.email}
                    </p>
                    <p className="muted">{t.area || "No area set"}</p>
                  </div>
                  <span className={`badge ${t.active ? "bg-emerald-100 text-emerald-800" : "bg-slate-200 text-slate-600"}`}>
                    {t.active ? "Active" : "Inactive"}
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {t.skills
                    .split(",")
                    .filter(Boolean)
                    .map((s) => (
                      <span key={s} className="badge bg-brand-100 text-brand-700">
                        {s}
                      </span>
                    ))}
                </div>
                <dl className="grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-xl bg-stone-50 p-2">
                    <dd className="text-lg font-bold">{activeJobs}</dd>
                    <dt className="text-xs text-stone-500">Active jobs</dt>
                  </div>
                  <div className="rounded-xl bg-stone-50 p-2">
                    <dd className="text-lg font-bold">{completed}</dd>
                    <dt className="text-xs text-stone-500">Completed</dt>
                  </div>
                  <div className="rounded-xl bg-stone-50 p-2">
                    <dd className="text-lg font-bold">{rating ? rating.toFixed(1) : "—"}</dd>
                    <dt className="text-xs text-stone-500">
                      {rating ? (
                        <>
                          <Stars rating={rating} /> ({ratings.length})
                        </>
                      ) : (
                        "Not rated"
                      )}
                    </dt>
                  </div>
                </dl>
                <ActionForm action={setTechnicianActive.bind(null, t.id, !t.active)}>
                  <SubmitButton className={t.active ? "btn-danger" : "btn-secondary"}>
                    {t.active ? "Deactivate" : "Activate"}
                  </SubmitButton>
                </ActionForm>
                <details data-testid="reset-password">
                  <summary className="cursor-pointer text-sm font-semibold text-brand-700">Set a new password</summary>
                  <ActionForm action={resetTechnicianPassword.bind(null, t.id)} className="mt-3">
                    <label className="block">
                      <span className="label">New password for {t.name} (8 to 72 characters)</span>
                      <input
                        className="input"
                        type="password"
                        name="password"
                        required
                        minLength={8}
                        autoComplete="new-password"
                        data-testid="reset-password-input"
                      />
                    </label>
                    <SubmitButton className="btn-secondary mt-3">Save password</SubmitButton>
                  </ActionForm>
                </details>
              </article>
            );
          })}
        </div>

        <section className="card">
          <h2 className="h2">Add technician</h2>
          <ActionForm action={addTechnician} className="mt-4 space-y-4">
            <label className="block">
              <span className="label">Name</span>
              <input className="input" name="name" required maxLength={80} />
            </label>
            <label className="block">
              <span className="label">Email (used to sign in)</span>
              <input className="input" type="email" name="email" required autoComplete="off" />
            </label>
            <label className="block">
              <span className="label">Phone</span>
              <input className="input" type="tel" name="phone" required maxLength={20} />
            </label>
            <label className="block">
              <span className="label">Password (at least 8 characters)</span>
              <input className="input" type="password" name="password" required minLength={8} autoComplete="new-password" />
            </label>
            <fieldset>
              <legend className="label">Skills</legend>
              <div className="grid grid-cols-2 gap-2">
                {CATEGORIES.map((c) => (
                  <label key={c} className="flex items-center gap-2 text-sm">
                    <input type="checkbox" name="skills" value={c} className="size-4 accent-brand-600" />
                    {c}
                  </label>
                ))}
              </div>
            </fieldset>
            <label className="block">
              <span className="label">Area</span>
              <input className="input" name="area" maxLength={60} placeholder="e.g. Salt Lake" />
            </label>
            <SubmitButton className="btn w-full">Add technician</SubmitButton>
          </ActionForm>
        </section>
      </div>
    </div>
  );
}
