"use server";

import { redirect } from "next/navigation";
import { clientIp } from "@/lib/client-ip";
import { createSession, destroySession, homeFor, verifyLogin } from "@/lib/auth";
import { guard, UserError, type ActionState } from "@/lib/errors";
import { rateLimit } from "@/lib/rate-limit";

export async function login(_: ActionState, form: FormData): Promise<ActionState> {
  return guard(async () => {
    const email = String(form.get("email") ?? "").trim().toLowerCase();
    if (email.length > 200) throw new UserError("Wrong email or password.");
    const ip = await clientIp();
    await rateLimit(`login-ip:${ip}`, 30, 5 * 60_000);
    await rateLimit(`login:${ip}:${email}`, 8, 5 * 60_000);
    await rateLimit(`login-all:${email}`, 60, 15 * 60_000);
    const user = await verifyLogin(email, String(form.get("password") ?? ""));
    if (!user) throw new UserError("Wrong email or password.");
    await createSession(user);
    redirect(homeFor(user.role));
  });
}

export async function logout() {
  await destroySession();
  redirect("/");
}
