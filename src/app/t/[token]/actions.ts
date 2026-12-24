"use server";

// The private tracking link only lets someone look. Every action here also needs the job's
// phone to be proven (requireJobPhone), checked on the server.
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createSession, endAllSessions, hashPassword } from "@/lib/auth";
import { db } from "@/lib/db";
import { guard, UserError, type ActionState } from "@/lib/errors";
import { requireJobPhone } from "@/lib/phone-session";
import { rateLimit } from "@/lib/rate-limit";
import * as flow from "@/lib/workflow";

const reload = (token: string) => revalidatePath(`/t/${token}`);

export async function approveQuote(token: string, quoteId: string): Promise<ActionState> {
  return guard(async () => {
    await requireJobPhone(token);
    await flow.decideQuote(token, quoteId, true);
    reload(token);
    return "Quotation approved. Thank you.";
  });
}

export async function declineQuote(token: string, quoteId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return guard(async () => {
    await requireJobPhone(token);
    await flow.decideQuote(token, quoteId, false, String(form.get("reason") ?? ""));
    reload(token);
    return "Quotation declined.";
  });
}

export async function cancelRequest(token: string, _: ActionState, form: FormData): Promise<ActionState> {
  return guard(async () => {
    await requireJobPhone(token);
    const job = await db.job.findUnique({ where: { trackToken: token }, select: { id: true } });
    if (!job) throw new UserError("This request was not found.");
    await flow.cancelJob(job.id, "Customer", String(form.get("reason") ?? ""));
    reload(token);
    return "Your request was cancelled.";
  });
}

export async function sendFeedback(token: string, _: ActionState, form: FormData): Promise<ActionState> {
  return guard(async () => {
    await requireJobPhone(token);
    await flow.submitFeedback(token, Number(form.get("rating")), String(form.get("comment") ?? ""));
    reload(token);
    return "Thank you for your feedback.";
  });
}

function newPassword(form: FormData) {
  const password = String(form.get("password") ?? "");
  // bcrypt ignores everything after 72 bytes.
  if (password.length < 8 || Buffer.byteLength(password) > 72)
    throw new UserError("Use a password of 8 to 72 characters.");
  return password;
}

/** For a customer who forgot their password: the job link plus their phone proves who they are. */
export async function resetPassword(token: string, _: ActionState, form: FormData): Promise<ActionState> {
  return guard(async () => {
    await requireJobPhone(token);
    await rateLimit(`account:${token}`, 5, 10 * 60_000);
    const password = newPassword(form);
    const job = await db.job.findUnique({ where: { trackToken: token }, include: { customer: true } });
    if (!job) throw new UserError("This request was not found.");
    const { customer } = job;
    if (customer.role !== "CUSTOMER" || !customer.passwordHash) throw new UserError("There is no account to reset.");
    await db.user.update({ where: { id: customer.id }, data: { passwordHash: await hashPassword(password) } });
    await endAllSessions(customer.id);
    await createSession(customer);
    redirect("/my");
  });
}

export async function createAccount(token: string, _: ActionState, form: FormData): Promise<ActionState> {
  return guard(async () => {
    await requireJobPhone(token);
    await rateLimit(`account:${token}`, 5, 10 * 60_000);
    const password = newPassword(form);

    const job = await db.job.findUnique({ where: { trackToken: token }, include: { customer: true } });
    if (!job) throw new UserError("This request was not found.");
    const { customer } = job;
    const exists = "An account already uses this email. Please sign in instead.";
    if (customer.role !== "CUSTOMER" || customer.passwordHash) throw new UserError(exists);
    if (!customer.email) throw new UserError("Ask the shop to add your email before creating an account.");
    const taken = await db.user.findFirst({ where: { email: customer.email, passwordHash: { not: null } } });
    if (taken) throw new UserError(exists);

    const res = await db.user.updateMany({
      where: { id: customer.id, passwordHash: null },
      data: { passwordHash: await hashPassword(password), phoneVerifiedAt: new Date() },
    });
    if (!res.count) throw new UserError(exists);
    await createSession(customer);
    redirect("/my");
  });
}
