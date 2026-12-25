import { redirect } from "next/navigation";
import { currentUser, homeFor } from "@/lib/auth";
import { ActionForm, SubmitButton } from "@/components/forms";
import { login } from "../auth-actions";

export default async function LoginPage() {
  const user = await currentUser();
  if (user) redirect(homeFor(user.role));
  return (
    <div className="container-page max-w-md">
      <div className="card">
        <h1 className="h1">Sign in</h1>
        <p className="muted mt-1">For the shop owner, technicians and customers with an account.</p>
        <ActionForm action={login} className="mt-5 space-y-4">
          <label className="block">
            <span className="label">Email</span>
            <input className="input" type="email" name="email" required autoComplete="username" />
          </label>
          <label className="block">
            <span className="label">Password</span>
            <input className="input" type="password" name="password" required autoComplete="current-password" />
          </label>
          <SubmitButton className="btn w-full">Sign in</SubmitButton>
        </ActionForm>
        <p className="muted mt-3">
          Customer and forgot your password? Open the tracking link of any request, verify with a one-time code and set a new one.
        </p>
        {process.env.NODE_ENV !== "production" && (
          <p className="muted mt-4 rounded-xl bg-stone-100 p-3">
            Demo accounts are listed in <code>prisma/seed.ts</code> and the README.
          </p>
        )}
      </div>
    </div>
  );
}
