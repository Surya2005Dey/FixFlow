"use client";

import { useActionState, useState } from "react";
import { checkPhoneCode, sendPhoneCode, type PhoneState, type PhoneTarget } from "@/app/phone-actions";
import { SubmitButton } from "./forms";

/**
 * Two steps: send a code, then type it. For kind "job" the number is fixed (pass `hint`,
 * a masked number); otherwise the visitor types it. Do not place inside another <form>.
 * When the code is right the page re-renders with the verified state.
 */
export function PhoneVerify({ target, hint, title, help }: { target: PhoneTarget; hint?: string; title: string; help: string }) {
  const [sent, send] = useActionState<PhoneState, FormData>(async (previous, form) => {
    const next = await sendPhoneCode(target, previous, form);
    // A refused resend must not hide the box for the code that is still valid.
    return next.error ? { ...previous, ok: undefined, error: next.error } : next;
  }, {});
  const [checked, check] = useActionState<PhoneState, FormData>(checkPhoneCode.bind(null, target), {});
  const [typed, setTyped] = useState("");
  const fixed = target.kind === "job";
  const hasCode = sent.phone !== undefined;

  return (
    <section className="card border-brand-500" data-testid="phone-verify">
      <h2 className="h2">{title}</h2>
      <p className="muted mt-1">{help}</p>

      <form action={send} className="mt-4 space-y-3" data-testid="send-code">
        {!fixed && (
          <label className="block">
            <span className="label">Mobile number</span>
            <input
              className="input"
              type="tel"
              name="phone"
              required
              maxLength={20}
              autoComplete="tel"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
            />
          </label>
        )}
        <SubmitButton className={hasCode ? "btn-secondary w-full" : "btn w-full"}>
          {hasCode ? "Send a new code" : fixed ? `Send code to ${hint}` : "Send code"}
        </SubmitButton>
      </form>
      {sent.error && (
        <p role="alert" className="mt-3 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700">
          {sent.error}
        </p>
      )}

      {hasCode && (
        <form action={check} className="mt-4 space-y-3" data-testid="check-code">
          {sent.demoCode && (
            <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid="demo-code">
              Demo mode (no SMS gateway): your code is <strong>{sent.demoCode}</strong>
            </p>
          )}
          <input type="hidden" name="phone" value={sent.phone} />
          <label className="block">
            <span className="label">6 digit code</span>
            <input
              className="input text-center text-lg tracking-[0.4em]"
              name="code"
              required
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="\d{6}"
              maxLength={6}
            />
          </label>
          <SubmitButton className="btn w-full">Verify</SubmitButton>
          {checked.error && (
            <p role="alert" className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700">
              {checked.error}
            </p>
          )}
        </form>
      )}
    </section>
  );
}
