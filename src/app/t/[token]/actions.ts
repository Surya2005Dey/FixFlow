"use server";

// The private tracking link only lets someone look. Every action here also needs the job's
// phone or email to be proven (requireJobContact), checked on the server.
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createSession, endAllSessions, hashPassword } from "@/lib/auth";
import { verifyBy } from "@/lib/contact";
import { db } from "@/lib/db";
import { guard, UserError, type ActionState } from "@/lib/errors";
import { requireJobContact } from "@/lib/phone-session";
import { rateLimit } from "@/lib/rate-limit";
import * as flow from "@/lib/workflow";

const reload = (token: string) => revalidatePath(`/t/${token}`);

export async function approveQuote(token: string, quoteId: string): Promise<ActionState> {
  return guard(async () => {
    await requireJobContact(token);
    await flow.decideQuote(token, quoteId, true);
    reload(token);
    return "Quotation approved. Thank you.";
  });
}

export async function declineQuote(token: string, quoteId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return guard(async () => {
    await requireJobContact(token);
    await flow.decideQuote(token, quoteId, false, String(form.get("reason") ?? ""));
    reload(token);
    return "Quotation declined.";
  });
}

export async function cancelRequest(token: string, _: ActionState, form: FormData): Promise<ActionState> {
  return guard(async () => {
    await requireJobContact(token);
    const job = await db.job.findUnique({ where: { trackToken: token }, select: { id: true } });
    if (!job) throw new UserError("This request was not found.");
    await flow.cancelJob(job.id, "Customer", String(form.get("reason") ?? ""));
    reload(token);
    return "Your request was cancelled.";
  });
}

export async function sendFeedback(token: string, _: ActionState, form: FormData): Promise<ActionState> {
  return guard(async () => {
    await requireJobContact(token);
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

/** For a customer who forgot their password: the job link plus a code proves who they are. */
export async function resetPassword(token: string, _: ActionState, form: FormData): Promise<ActionState> {
  return guard(async () => {
    await requireJobContact(token);
    await rateLimit(`account:${token}`, 5, 10 * 60_000);
    const password = newPassword(form);
    const job = await db.job.findUnique({ where: { trackToken: token }, include: { customer: true } });
    if (!job) throw new UserError("This request was not found.");
    const { customer } = job;
    if (customer.role !== "CUSTOMER" || !customer.passwordHash) throw new UserError("There is no account to reset.");
    // An account proven one way only was perhaps given the other detail by mistake, or by someone
    // else. That untested detail must not be enough to take the account over.
    const by = verifyBy();
    const [mine, other] =
      by === "email"
        ? [customer.emailVerifiedAt, customer.phoneVerifiedAt]
        : [customer.phoneVerifiedAt, customer.emailVerifiedAt];
    if (!mine && other)
      throw new UserError(
        `This account was never confirmed by ${by}. Sign in with your password, or call the shop for help.`,
      );
    const proven = by === "email" ? { emailVerifiedAt: mine ?? new Date() } : { phoneVerifiedAt: mine ?? new Date() };
    await db.user.update({ where: { id: customer.id }, data: { passwordHash: await hashPassword(password), ...proven } });
    await endAllSessions(customer.id);
    await createSession(customer);
    redirect("/my");
  });
}

export async function createAccount(token: string, _: ActionState, form: FormData): Promise<ActionState> {
  return guard(async () => {
    await requireJobContact(token);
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

    // Only what was actually proven is marked as proven.
    const proven = verifyBy() === "email" ? { emailVerifiedAt: new Date() } : { phoneVerifiedAt: new Date() };
    const res = await db.user.updateMany({
      where: { id: customer.id, passwordHash: null },
      data: { passwordHash: await hashPassword(password), ...proven },
    });
    if (!res.count) throw new UserError(exists);
    await createSession(customer);
    redirect("/my");
  });
}
