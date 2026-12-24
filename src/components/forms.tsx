"use client";

import { useActionState, useRef } from "react";
import { useFormStatus } from "react-dom";
import type { ActionState } from "@/lib/errors";
import { CLOUD_PREFIX, TYPES } from "@/lib/upload-rules";

/**
 * Sends the chosen files straight to storage, then puts their names in the form instead.
 * `done` remembers finished uploads, so correcting a form mistake does not upload them again.
 */
async function uploadFirst(form: FormData, done: Map<string, string>) {
  const files = form.getAll("files").filter((f): f is File => f instanceof File && f.size > 0);
  form.delete("files");
  if (!files.length) return;
  const { upload } = await import("@vercel/blob/client");
  for (const file of files) {
    const key = `${file.name}|${file.size}|${file.lastModified}`;
    let entry = done.get(key);
    if (!entry) {
      const blob = await upload(`${CLOUD_PREFIX}${crypto.randomUUID()}${TYPES[file.type] ?? ""}`, file, {
        access: "private",
        handleUploadUrl: "/api/uploads",
        contentType: file.type,
      });
      entry = JSON.stringify({ pathname: blob.pathname, name: file.name });
      done.set(key, entry);
    }
    form.append("uploaded", entry);
  }
}

/** A form wired to a server action that returns { error?, ok? }. */
export function ActionForm({
  action,
  children,
  className,
  directUpload,
}: {
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  children: React.ReactNode;
  className?: string;
  /** True where files must go straight to cloud storage before the form is sent. */
  directUpload?: boolean;
}) {
  const done = useRef(new Map<string, string>());
  const [state, formAction] = useActionState(
    directUpload
      ? async (previous: ActionState, form: FormData): Promise<ActionState> => {
          try {
            await uploadFirst(form, done.current);
          } catch (e) {
            console.error(e);
            return { error: "The files could not be uploaded. Check your connection and file types, then try again." };
          }
          // A redirect leaves nothing to return.
          return (await action(previous, form)) ?? {};
        }
      : action,
    {},
  );
  return (
    <form
      action={formAction}
      className={className}
      // React resets forms after an action; keep what the user typed when there is an error.
      onReset={(e) => state.error && e.preventDefault()}
    >
      {children}
      {state.error && (
        <p role="alert" className="mt-3 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700">
          {state.error}
        </p>
      )}
      {state.ok && (
        <p role="status" className="mt-3 rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-700">
          {state.ok}
        </p>
      )}
    </form>
  );
}

export function SubmitButton({
  children,
  className = "btn",
  name,
  value,
}: {
  children: React.ReactNode;
  className?: string;
  name?: string;
  value?: string;
}) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" className={className} disabled={pending} name={name} value={value}>
      {pending ? "Please wait…" : children}
    </button>
  );
}
