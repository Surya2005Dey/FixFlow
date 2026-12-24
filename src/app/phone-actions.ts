"use server";

// Proving a phone only says "this browser holds number X". Every resource check then compares X
// with its own owner, so a tampered `target` gains nothing.
import { cookies } from "next/headers";
import { clientIp } from "@/lib/client-ip";
import { db } from "@/lib/db";
import { guard, UserError } from "@/lib/errors";
import { appUrl } from "@/lib/notify";
import { confirmCode, requestCode } from "@/lib/otp";
import { normalizePhone, samePhone } from "@/lib/phone";
import { forgetPhones, rememberPhone } from "@/lib/phone-session";
import { rateLimit } from "@/lib/rate-limit";

export type PhoneTarget =
  | { kind: "own" } // the number typed in the box
  | { kind: "job"; token: string } // the number on that request
  | { kind: "device"; code: string }; // typed number must match the appliance owner

export type PhoneState = { error?: string; ok?: string; phone?: string; demoCode?: string };

// Ties a code to the browser that asked for it.
const CODE_COOKIE = "ff_otp";

async function phoneFor(target: PhoneTarget, typed: string): Promise<string> {
  if (target.kind === "job") {
    const job = await db.job.findUnique({
      where: { trackToken: target.token },
      select: { customer: { select: { phone: true } } },
    });
    if (!job) throw new UserError("This request was not found.");
    return job.customer.phone;
  }
  if (target.kind === "device") {
    if (!/^FX-[A-Z0-9]{8}$/.test(target.code)) throw new UserError("That appliance was not found.");
    await rateLimit(`passport:${target.code}:${await clientIp()}`, 12, 15 * 60_000);
    const device = await db.device.findUnique({
      where: { code: target.code },
      select: { customer: { select: { phone: true } } },
    });
    if (!device || !samePhone(typed, device.customer.phone))
      throw new UserError("That phone number does not match this appliance.");
  }
  return typed;
}

export async function sendPhoneCode(target: PhoneTarget, _: PhoneState, form: FormData): Promise<PhoneState> {
  let result: { id: string; phone: string; demoCode?: string } | undefined;
  const state = await guard(async () => {
    await rateLimit(`otp:${await clientIp()}`, 15, 10 * 60_000);
    const jar = await cookies();
    result = await requestCode(await phoneFor(target, String(form.get("phone") ?? "")), {
      source: target.kind === "job" ? "link" : "public",
      replaces: jar.get(CODE_COOKIE)?.value,
    });
    jar.set(CODE_COOKIE, result.id, {
      httpOnly: true,
      sameSite: "lax",
      secure: appUrl().startsWith("https://"),
      path: "/",
      maxAge: 600,
    });
  });
  if (!result) return state;
  // For a fixed number the browser never needs the full phone back.
  return { ok: "Code sent.", phone: target.kind === "job" ? "" : result.phone, demoCode: result.demoCode };
}

export async function checkPhoneCode(target: PhoneTarget, _: PhoneState, form: FormData): Promise<PhoneState> {
  return guard(async () => {
    await rateLimit(`otp-check:${await clientIp()}`, 30, 10 * 60_000);
    const phone = await confirmCode(
      await phoneFor(target, String(form.get("phone") ?? "")),
      String(form.get("code") ?? ""),
      (await cookies()).get(CODE_COOKIE)?.value ?? "none",
    );
    await rememberPhone(phone);
    // Record it on the customer this verification was for.
    if (target.kind !== "own") {
      const where =
        target.kind === "job"
          ? { customerJobs: { some: { trackToken: target.token } } }
          : { devices: { some: { code: target.code } } };
      const owner = await db.user.findFirst({ where, select: { id: true, phone: true } });
      if (owner && normalizePhone(owner.phone) === phone) {
        await db.user.update({ where: { id: owner.id }, data: { phoneVerifiedAt: new Date() } });
      }
    }
    return "Phone verified.";
  });
}

export async function changePhone() {
  await forgetPhones();
}
