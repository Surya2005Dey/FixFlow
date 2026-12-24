import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/forms";
import { currentUser } from "@/lib/auth";
import { changePassword } from "./actions";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Account — FixFlow" };

export default async function AccountPage() {
  const user = await currentUser();
  if (!user) redirect("/login");

  return (
    <div className="container-page max-w-md">
      <h1 className="h1">Account</h1>
      <p className="muted mt-1 break-words">
        {user.name} · {user.email}
      </p>

      <section className="card mt-5" data-testid="change-password">
        <h2 className="h2">Change password</h2>
        <ActionForm action={changePassword} className="mt-4 space-y-4">
          <label className="block">
            <span className="label">Current password</span>
            <input
              className="input"
              type="password"
              name="currentPassword"
              required
              autoComplete="current-password"
              data-testid="current-password"
            />
          </label>
          <label className="block">
            <span className="label">New password (8 to 72 characters)</span>
            <input
              className="input"
              type="password"
              name="newPassword"
              required
              minLength={8}
              autoComplete="new-password"
              data-testid="new-password"
            />
          </label>
          <label className="block">
            <span className="label">Type the new password again</span>
            <input
              className="input"
              type="password"
              name="confirmPassword"
              required
              minLength={8}
              autoComplete="new-password"
              data-testid="confirm-password"
            />
          </label>
          <SubmitButton className="btn w-full">Change password</SubmitButton>
        </ActionForm>
      </section>
    </div>
  );
}
