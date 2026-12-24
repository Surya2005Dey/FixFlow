import type { Metadata } from "next";
import Link from "next/link";
import { ActionForm, SubmitButton } from "@/components/forms";
import { FileField } from "@/app/request/file-field";
import { requireRole } from "@/lib/auth";
import { CATEGORIES } from "@/lib/constants";
import { createJobForCaller } from "./actions";
import { cloudUploads } from "@/lib/uploads";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "New job — FixFlow" };

export default async function NewJobPage() {
  await requireRole("ADMIN");

  return (
    <div className="container-page max-w-2xl">
      <Link href="/admin" className="text-sm font-medium text-brand-700 hover:underline">
        ← All jobs
      </Link>
      <h1 className="h1 mt-2">New job</h1>
      <p className="muted mt-1">
        For customers who phone the shop. Afterwards, send them the tracking link so they can approve the price.
      </p>

      <div data-testid="new-job-form">
        <ActionForm action={createJobForCaller} directUpload={cloudUploads()} className="mt-5 space-y-4">
          <fieldset className="card space-y-4">
            <legend className="sr-only">Customer</legend>
            <h2 className="h2">Customer</h2>
            <label className="block">
              <span className="label">Name</span>
              <input className="input" name="name" required maxLength={80} autoComplete="off" data-testid="new-job-name" />
            </label>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block">
                <span className="label">Mobile number</span>
                <input
                  className="input"
                  type="tel"
                  name="phone"
                  required
                  maxLength={20}
                  autoComplete="off"
                  data-testid="new-job-phone"
                />
              </label>
              <label className="block">
                <span className="label">Email (optional)</span>
                <input
                  className="input"
                  type="email"
                  name="email"
                  maxLength={200}
                  autoComplete="off"
                  data-testid="new-job-email"
                />
              </label>
            </div>
            <p className="muted">
              If this mobile number was verified before, the job joins that customer&apos;s history and their saved name
              and email are kept.
            </p>
          </fieldset>

          <fieldset className="card space-y-4">
            <legend className="sr-only">What needs repair</legend>
            <h2 className="h2">What needs repair?</h2>
            <label className="block">
              <span className="label">Service type</span>
              <select className="input" name="category" required defaultValue="" data-testid="new-job-category">
                <option value="" disabled>
                  Choose one
                </option>
                {CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </label>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block">
                <span className="label">Brand (optional)</span>
                <input className="input" name="brand" maxLength={60} />
              </label>
              <label className="block">
                <span className="label">Model (optional)</span>
                <input className="input" name="model" maxLength={60} />
              </label>
            </div>
            <label className="block">
              <span className="label">Problem in a few words</span>
              <input className="input" name="title" required maxLength={120} data-testid="new-job-title" />
            </label>
            <label className="block">
              <span className="label">Details</span>
              <textarea
                className="input"
                name="description"
                required
                rows={4}
                maxLength={2000}
                data-testid="new-job-description"
              />
            </label>
            <FileField />
          </fieldset>

          <fieldset className="card space-y-4">
            <legend className="sr-only">Where and when</legend>
            <h2 className="h2">Where and when?</h2>
            <label className="block">
              <span className="label">Address</span>
              <textarea
                className="input"
                name="address"
                required
                rows={2}
                maxLength={300}
                data-testid="new-job-address"
              />
            </label>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block">
                <span className="label">Area / locality</span>
                <input className="input" name="area" maxLength={60} placeholder="e.g. Salt Lake" />
              </label>
              <label className="block">
                <span className="label">Preferred time</span>
                <input className="input" name="preferredTime" maxLength={80} placeholder="e.g. Tomorrow after 4 pm" />
              </label>
            </div>
            <div>
              <span className="label">How urgent is it?</span>
              <div className="flex flex-wrap gap-4 text-sm">
                <label className="flex cursor-pointer items-center gap-2">
                  <input type="radio" name="priority" value="NORMAL" defaultChecked className="accent-brand-600" />
                  Normal
                </label>
                <label className="flex cursor-pointer items-center gap-2">
                  <input type="radio" name="priority" value="URGENT" className="accent-brand-600" />
                  Urgent
                </label>
              </div>
            </div>
          </fieldset>

          <SubmitButton className="btn w-full py-3 text-base">Create job</SubmitButton>
        </ActionForm>
      </div>
    </div>
  );
}
