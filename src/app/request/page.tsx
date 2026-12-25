import type { Metadata } from "next";
import { changePhone } from "@/app/phone-actions";
import { ActionForm, SubmitButton } from "@/components/forms";
import { PhoneVerify } from "@/components/phone-verify";
import { CATEGORIES } from "@/lib/constants";
import { contactOf, maskContact, WORDS } from "@/lib/contact";
import { verifiedContacts } from "@/lib/phone-session";
import { bookRepair } from "./actions";
import { bookingIdentity } from "./booking-identity";
import { FileField } from "./file-field";
import { cloudUploads } from "@/lib/uploads";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Book a repair — FixFlow" };

export default async function RequestPage({
  searchParams,
}: {
  searchParams: Promise<{ category?: string | string[] }>;
}) {
  const { category } = await searchParams;
  const preset = CATEGORIES.find((c) => c === category) ?? "";
  const { customer, contact, by } = await bookingIdentity();
  const thing = by === "email" ? "email address" : "number";

  if (!contact) {
    // A signed-in customer may have proven something else, which does not count here.
    const otherProven = !!customer && (await verifiedContacts()).length > 0;
    return (
      <div className="container-page max-w-2xl">
        <h1 className="h1">Book a repair</h1>
        <p className="muted mt-1">
          First verify your {by === "email" ? "email address" : "mobile number"}. Then tell us what is broken and you get
          a private page to track it.
        </p>
        {otherProven && (
          <p role="alert" className="mt-3 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
            Your account uses the {thing} {maskContact(contactOf(customer))}. Please verify that one, or sign out to book
            with another {thing}.
          </p>
        )}
        <div className="mt-5">
          <PhoneVerify
            by={by}
            target={{ kind: "own" }}
            title={
              customer
                ? `Verify the ${thing} on your account`
                : `Verify your ${by === "email" ? "email address" : "mobile number"}`
            }
            help={
              customer
                ? `Enter your account ${thing} ${maskContact(contactOf(customer))}. We send it a 6 digit code.`
                : `We send a 6 digit code to this ${thing}. No account or password needed.`
            }
          />
        </div>
      </div>
    );
  }

  return (
    <div className="container-page max-w-2xl">
      <h1 className="h1">Book a repair</h1>
      <p className="muted mt-1">
        {customer
          ? `Booking as ${customer.name} (${customer.email}).`
          : "No account or password needed. You will get a private page to track your request."}
      </p>

      <section className="card mt-5 flex flex-wrap items-center justify-between gap-3" data-testid="verified-phone">
        <div>
          <span className="label">{WORDS[by].label}</span>
          <span className="font-semibold break-all">{contact}</span>
          <span className="badge ml-2 bg-emerald-100 text-emerald-800">Verified</span>
        </div>
        {!customer && (
          <form action={changePhone} data-testid="change-phone">
            <SubmitButton className="btn-secondary">Use a different {thing}</SubmitButton>
          </form>
        )}
      </section>

      <div data-testid="booking-form">
        <ActionForm action={bookRepair} directUpload={cloudUploads()} className="mt-4 space-y-4">
          <fieldset className="card space-y-4">
            <legend className="sr-only">What needs repair</legend>
            <h2 className="h2">What needs repair?</h2>
            <label className="block">
              <span className="label">Service type</span>
              <select className="input" name="category" required defaultValue={preset}>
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
                <input className="input" name="brand" maxLength={60} placeholder="e.g. Voltas, Dell" />
              </label>
              <label className="block">
                <span className="label">Model (optional)</span>
                <input className="input" name="model" maxLength={60} />
              </label>
            </div>
            <label className="block">
              <span className="label">Problem in a few words</span>
              <input className="input" name="title" required maxLength={120} placeholder="e.g. AC is not cooling" />
            </label>
            <label className="block">
              <span className="label">Details</span>
              <textarea
                className="input"
                name="description"
                required
                rows={4}
                maxLength={2000}
                placeholder="When did it start? Any noise, smell or error message?"
              />
            </label>
            <FileField />
          </fieldset>

          <fieldset className="card space-y-4">
            <legend className="sr-only">Where and when</legend>
            <h2 className="h2">Where and when?</h2>
            <label className="block">
              <span className="label">Address</span>
              <textarea className="input" name="address" required rows={2} maxLength={300} autoComplete="street-address" />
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

          {!customer && (
            <fieldset className="card space-y-4">
              <legend className="sr-only">Your details</legend>
              <h2 className="h2">Your details</h2>
              <label className="block">
                <span className="label">Name</span>
                <input className="input" name="name" required maxLength={80} autoComplete="name" />
              </label>
              {by === "email" ? (
                <label className="block">
                  <span className="label">Mobile number</span>
                  <input className="input" type="tel" name="phone" required maxLength={20} autoComplete="tel" />
                  <span className="muted mt-1 block">The technician calls this number.</span>
                </label>
              ) : (
                <label className="block">
                  <span className="label">Email</span>
                  <input className="input" type="email" name="email" required maxLength={200} autoComplete="email" />
                </label>
              )}
            </fieldset>
          )}

          <SubmitButton className="btn w-full py-3 text-base">Send request</SubmitButton>
        </ActionForm>
      </div>
    </div>
  );
}
