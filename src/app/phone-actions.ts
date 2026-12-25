"use server";

// A code only proves "this browser holds number or address X". Every resource check then compares
// X with its own owner, so a tampered `target` gains nothing.
import { cookies } from "next/headers";
import { currentUser } from "@/lib/auth";
import { clientIp } from "@/lib/client-ip";
import { contactOf, sameContact, verifyBy, WORDS } from "@/lib/contact";
import { db } from "@/lib/db";
import { guard, UserError } from "@/lib/errors";
import { appUrl } from "@/lib/notify";
import { confirmCode, requestCode } from "@/lib/otp";
import { forgetContacts, rememberContact } from "@/lib/phone-session";
import { rateLimit } from "@/lib/rate-limit";

export type PhoneTarget =
  | { kind: "own" } // the number or address typed in the box
  | { kind: "job"; token: string } // the one on that request
  | { kind: "device"; code: string }; // what is typed must match the appliance owner

export type PhoneState = { error?: string; ok?: string; contact?: string; demoCode?: string };

// Ties a code to the browser that asked for it.
const CODE_COOKIE = "ff_otp";

async function contactFor(target: PhoneTarget, typed: string): Promise<string> {
  if (target.kind === "job") {
    const job = await db.job.findUnique({
      where: { trackToken: target.token },
      select: { customer: { select: { phone: true, email: true } } },
    });
    if (!job) throw new UserError("This request was not found.");
    const contact = contactOf(job.customer);
    if (!contact) throw new UserError("This request has no email address yet. Please call the shop to add one.");
    return contact;
  }
  if (target.kind === "device") {
    if (!/^FX-[A-Z0-9]{8}$/.test(target.code)) throw new UserError("That appliance was not found.");
    await rateLimit(`passport:${target.code}:${await clientIp()}`, 12, 15 * 60_000);
    const device = await db.device.findUnique({
      where: { code: target.code },
      select: { customer: { select: { phone: true, email: true } } },
    });
    if (!device || !sameContact(typed, contactOf(device.customer)))
      throw new UserError(
        `That ${WORDS[verifyBy()].name} does not match this appliance. If the shop does not have yours, please call them.`,
      );
  }
  return typed;
}

export async function sendPhoneCode(target: PhoneTarget, _: PhoneState, form: FormData): Promise<PhoneState> {
  let result: { id: string; contact: string; demoCode?: string } | undefined;
  const state = await guard(async () => {
    await rateLimit(`otp:${await clientIp()}`, 15, 10 * 60_000);
    await rateLimit(`otp-day:${await clientIp()}`, 40, 24 * 60 * 60_000);
    const jar = await cookies();
    result = await requestCode(await contactFor(target, String(form.get(verifyBy()) ?? "")), {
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
  // For a fixed request the browser never needs the full number or address back.
  return { ok: "Code sent.", contact: target.kind === "job" ? "" : result.contact, demoCode: result.demoCode };
}

export async function checkPhoneCode(target: PhoneTarget, _: PhoneState, form: FormData): Promise<PhoneState> {
  return guard(async () => {
    await rateLimit(`otp-check:${await clientIp()}`, 30, 10 * 60_000);
    const by = verifyBy();
    const contact = await confirmCode(
      await contactFor(target, String(form.get(by) ?? "")),
      String(form.get("code") ?? ""),
      (await cookies()).get(CODE_COOKIE)?.value ?? "none",
    );
    await rememberContact(contact);
    // Record it on the customer this verification was for.
    if (target.kind !== "own") {
      const where =
        target.kind === "job"
          ? { customerJobs: { some: { trackToken: target.token } } }
          : { devices: { some: { code: target.code } } };
      const owner = await db.user.findFirst({ where, select: { id: true, phone: true, email: true } });
      if (owner && sameContact(contactOf(owner), contact)) {
        const data = by === "email" ? { emailVerifiedAt: new Date() } : { phoneVerifiedAt: new Date() };
        // A code for a job shows who holds the contact, not who chose an account's password. So an
        // account is only marked for its own signed-in user (or when the password is set again).
        const own = (await currentUser())?.id === owner.id;
        await db.user.updateMany({ where: { id: owner.id, ...(own ? {} : { passwordHash: null }) }, data });
      }
    }
    return by === "email" ? "Email verified." : "Phone verified.";
  });
}

export async function changePhone() {
  await forgetContacts();
}
