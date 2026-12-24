"use server";

import bcrypt from "bcryptjs";
import { redirect } from "next/navigation";
import { createSession, currentUser, endAllSessions, hashPassword } from "@/lib/auth";
import { db } from "@/lib/db";
import { guard, UserError, type ActionState } from "@/lib/errors";
import { rateLimit } from "@/lib/rate-limit";
import { checkNewPassword } from "./password-rules";

export async function changePassword(_: ActionState, form: FormData): Promise<ActionState> {
  const user = await currentUser();
  if (!user) redirect("/login");
  return guard(async () => {
    await rateLimit(`password:${user.id}`, 5, 15 * 60_000);
    const current = String(form.get("currentPassword") ?? "");
    const next = String(form.get("newPassword") ?? "");
    checkNewPassword(next);
    if (next !== String(form.get("confirmPassword") ?? "")) throw new UserError("The new passwords do not match.");

    const record = await db.user.findUnique({ where: { id: user.id }, select: { passwordHash: true } });
    if (!record?.passwordHash || !(await bcrypt.compare(current, record.passwordHash)))
      throw new UserError("The current password is wrong.");
    if (next === current) throw new UserError("Choose a password different from the current one.");

    await db.user.update({ where: { id: user.id }, data: { passwordHash: await hashPassword(next) } });
    // Every other device is signed out; this one gets a fresh session.
    await endAllSessions(user.id);
    await createSession({ id: user.id, role: user.role });
    return "Password changed. Other devices have been signed out.";
  });
}
