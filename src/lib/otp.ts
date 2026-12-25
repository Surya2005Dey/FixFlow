// One-time codes for a phone or an email. No Next.js imports, so tests can use it directly.
import { createHmac, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { normalizeContact, verifyBy, type Channel } from "./contact";
import { db } from "./db";
import { UserError } from "./errors";
import { sendCodeEmail } from "./notify";
import { samePhone } from "./phone";
import { sessionSecret } from "./secret";
import { sendSms, smsConfigured } from "./sms";

export const CODE_MINUTES = 5;
export const MAX_TRIES = 5;
export const RESEND_SECONDS = 30;
export const MAX_PER_HOUR = 5;
// Hourly caps for everyone together. Existing customers have their own budget,
// so someone cycling through made-up numbers cannot lock real customers out.
export const MAX_NEW_PER_HOUR = 300;
export const MAX_KNOWN_PER_HOUR = 600;
// Ordinary mail accounts allow about 500 messages a day. Codes stay well below that,
// so the owner's alerts and customers' updates still go out.
export const MAX_NEW_MAILS_PER_HOUR = 60;
export const MAX_KNOWN_MAILS_PER_HOUR = 120;
export const MAX_NEW_MAILS_PER_DAY = 100;
export const MAX_KNOWN_MAILS_PER_DAY = 200;

/** "link": asked from a private tracking page. It has its own per-contact budget. */
export type CodeSource = "public" | "link";

const hash = (contact: string, code: string) =>
  createHmac("sha256", sessionSecret()).update(`otp:${contact}:${code}`).digest("hex");

const allowedCountry = (phone: string) =>
  (process.env.SMS_COUNTRY_CODES || "+91").split(",").some((c) => c.trim() && phone.startsWith(c.trim()));

const invalid = (by: Channel) =>
  new UserError(by === "email" ? "Enter a valid email address." : "Enter a valid mobile number.");

async function isCustomer(contact: string, by: Channel) {
  if (by === "email")
    return !!(await db.user.findFirst({ where: { role: "CUSTOMER", email: contact }, select: { id: true } }));
  const rows = await db.user.findMany({
    where: { role: "CUSTOMER", phone: { endsWith: contact.slice(-4) } },
    select: { phone: true },
  });
  return rows.some((u) => samePhone(u.phone, contact));
}

/**
 * Sends a fresh code. `replaces` is the id of the code this same visitor asked for before; codes
 * asked by other people stay valid, so a stranger cannot cancel a customer's code.
 * `demoCode` is returned only in explicit demo mode.
 */
export async function requestCode(
  raw: string,
  { source = "public", replaces }: { source?: CodeSource; replaces?: string } = {},
): Promise<{ id: string; contact: string; demoCode?: string }> {
  const by = verifyBy();
  const contact = normalizeContact(raw, by);
  if (!contact) throw invalid(by);
  if (by === "phone" && !allowedCountry(contact))
    throw new UserError("We cannot send codes to numbers from that country.");
  const gateway = by === "email" ? !!process.env.SMTP_HOST : smsConfigured();
  // Codes are shown on screen only when asked for, with nothing to send them, and never in production.
  const demo = !gateway && process.env.SMS_DEMO === "1" && process.env.NODE_ENV !== "production";
  if (!gateway && !demo)
    throw new UserError(`${by === "email" ? "Email" : "Phone"} verification is not set up yet. Please call the shop.`);
  const known = await isCustomer(contact, by);
  const [newCap, knownCap] =
    by === "email"
      ? [MAX_NEW_MAILS_PER_HOUR, MAX_KNOWN_MAILS_PER_HOUR]
      : [MAX_NEW_PER_HOUR, MAX_KNOWN_PER_HOUR];

  // Requests are handled one at a time, across all servers, so parallel calls cannot pass the limits.
  const { id, code } = await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('phone-code'))`;
    const hourAgo = new Date(Date.now() - 3_600_000);
    // The `phone` column holds whatever is being proven: a number or an email address.
    const recent = await tx.phoneCode.findMany({
      where: { phone: contact, source, createdAt: { gt: hourAgo } },
      orderBy: { createdAt: "desc" },
    });
    if (recent[0] && Date.now() - recent[0].createdAt.getTime() < RESEND_SECONDS * 1000)
      throw new UserError(`A code was just sent. Wait ${RESEND_SECONDS} seconds before asking again.`);
    if (recent.length >= MAX_PER_HOUR)
      throw new UserError(`Too many codes for this ${by === "email" ? "address" : "number"}. Try again in an hour.`);
    const total = await tx.phoneCode.count({ where: { known, createdAt: { gt: hourAgo } } });
    const busy = "Verification is busy. Please try again later.";
    if (total >= (known ? knownCap : newCap)) throw new UserError(busy);
    if (by === "email") {
      const today = await tx.phoneCode.count({
        where: { known, phone: { contains: "@" }, createdAt: { gt: new Date(Date.now() - 86_400_000) } },
      });
      if (today >= (known ? MAX_KNOWN_MAILS_PER_DAY : MAX_NEW_MAILS_PER_DAY)) throw new UserError(busy);
    }

    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    if (replaces)
      await tx.phoneCode.updateMany({
        where: { id: replaces, phone: contact, consumedAt: null },
        data: { consumedAt: new Date() },
      });
    const row = await tx.phoneCode.create({
      data: {
        id: randomUUID(), // held in a cookie, so it must not be guessable
        phone: contact,
        source,
        known,
        codeHash: hash(contact, code),
        expiresAt: new Date(Date.now() + CODE_MINUTES * 60_000),
      },
    });
    return { id: row.id, code };
  });

  const message = `${code} is your FixFlow code. It is valid for ${CODE_MINUTES} minutes. Do not share it.`;
  const sent = by === "email" ? await sendCodeEmail(contact, message) : await sendSms(contact, message);
  if (!sent) {
    await db.phoneCode.update({ where: { id }, data: { consumedAt: new Date() } });
    throw new UserError(`We could not send the ${by === "email" ? "email" : "SMS"}. Please try again shortly.`);
  }
  return { id, contact, demoCode: demo ? code : undefined };
}

/**
 * Returns the verified phone or email, or throws. A code works once and allows MAX_TRIES guesses.
 * Pass the `id` from requestCode so only the person who asked can use up its tries.
 */
export async function confirmCode(raw: string, code: string, id?: string): Promise<string> {
  const by = verifyBy();
  const contact = normalizeContact(raw, by);
  if (!contact) throw invalid(by);
  const expired = "That code has expired. Ask for a new one.";
  const row = await db.phoneCode.findFirst({
    where: { phone: contact, consumedAt: null, expiresAt: { gt: new Date() }, ...(id === undefined ? {} : { id }) },
    orderBy: { createdAt: "desc" },
  });
  if (!row) throw new UserError(expired);

  // Count the try first, atomically, so parallel requests get no extra guesses.
  const counted = await db.phoneCode.updateMany({
    where: { id: row.id, attempts: { lt: MAX_TRIES }, consumedAt: null },
    data: { attempts: { increment: 1 } },
  });
  if (!counted.count) throw new UserError("Too many wrong tries. Ask for a new code.");
  if (!timingSafeEqual(Buffer.from(row.codeHash), Buffer.from(hash(contact, code.trim()))))
    throw new UserError(`Wrong code. Check the ${by === "email" ? "email" : "SMS"} and try again.`);

  const used = await db.phoneCode.updateMany({ where: { id: row.id, consumedAt: null }, data: { consumedAt: new Date() } });
  if (!used.count) throw new UserError(expired);
  return contact;
}
