// One-time phone codes. No Next.js imports, so tests can use it directly.
import { createHmac, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { db } from "./db";
import { UserError } from "./errors";
import { normalizePhone, samePhone } from "./phone";
import { sendSms, smsConfigured, smsDemoMode } from "./sms";

export const CODE_MINUTES = 5;
export const MAX_TRIES = 5;
export const RESEND_SECONDS = 30;
export const MAX_PER_HOUR = 5;
// Hourly caps on the SMS bill. Numbers that are already customers have their own budget,
// so someone cycling through random numbers cannot lock real customers out.
export const MAX_NEW_PER_HOUR = 300;
export const MAX_KNOWN_PER_HOUR = 600;

/** "link": asked from a private tracking page. It has its own per-number budget. */
export type CodeSource = "public" | "link";

function hash(phone: string, code: string) {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("SESSION_SECRET is not set.");
  return createHmac("sha256", secret).update(`otp:${phone}:${code}`).digest("hex");
}

const allowedCountry = (phone: string) =>
  (process.env.SMS_COUNTRY_CODES || "+91").split(",").some((c) => c.trim() && phone.startsWith(c.trim()));

async function isCustomer(phone: string) {
  const rows = await db.user.findMany({
    where: { role: "CUSTOMER", phone: { endsWith: phone.slice(-4) } },
    select: { phone: true },
  });
  return rows.some((u) => samePhone(u.phone, phone));
}

// Requests are handled one at a time so parallel calls cannot slip past the limits.
let queue: Promise<unknown> = Promise.resolve();
function inTurn<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

/**
 * Sends a fresh code. `replaces` is the id of the code this same visitor asked for before; codes
 * asked by other people stay valid, so a stranger cannot cancel a customer's code.
 * `demoCode` is returned only in explicit demo mode.
 */
export async function requestCode(
  rawPhone: string,
  { source = "public", replaces }: { source?: CodeSource; replaces?: string } = {},
): Promise<{ id: string; phone: string; demoCode?: string }> {
  const phone = normalizePhone(rawPhone);
  if (!phone) throw new UserError("Enter a valid mobile number.");
  if (!allowedCountry(phone)) throw new UserError("We cannot send codes to numbers from that country.");
  if (!smsConfigured() && !smsDemoMode())
    throw new UserError("Phone verification is not set up yet. Please call the shop.");
  const known = await isCustomer(phone);

  const { id, code } = await inTurn(async () => {
    const hourAgo = new Date(Date.now() - 3_600_000);
    const recent = await db.phoneCode.findMany({
      where: { phone, source, createdAt: { gt: hourAgo } },
      orderBy: { createdAt: "desc" },
    });
    if (recent[0] && Date.now() - recent[0].createdAt.getTime() < RESEND_SECONDS * 1000)
      throw new UserError(`A code was just sent. Wait ${RESEND_SECONDS} seconds before asking again.`);
    if (recent.length >= MAX_PER_HOUR) throw new UserError("Too many codes for this number. Try again in an hour.");
    const total = await db.phoneCode.count({ where: { known, createdAt: { gt: hourAgo } } });
    if (total >= (known ? MAX_KNOWN_PER_HOUR : MAX_NEW_PER_HOUR))
      throw new UserError("Verification is busy. Please try again later.");

    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    if (replaces)
      await db.phoneCode.updateMany({ where: { id: replaces, phone, consumedAt: null }, data: { consumedAt: new Date() } });
    const row = await db.phoneCode.create({
      data: {
        id: randomUUID(), // held in a cookie, so it must not be guessable
        phone,
        source,
        known,
        codeHash: hash(phone, code),
        expiresAt: new Date(Date.now() + CODE_MINUTES * 60_000),
      },
    });
    return { id: row.id, code };
  });

  const sent = await sendSms(phone, `${code} is your FixFlow code. It is valid for ${CODE_MINUTES} minutes. Do not share it.`);
  if (!sent) {
    await db.phoneCode.update({ where: { id }, data: { consumedAt: new Date() } });
    throw new UserError("We could not send the SMS. Please try again shortly.");
  }
  return { id, phone, demoCode: smsDemoMode() ? code : undefined };
}

/**
 * Returns the verified phone, or throws. A code works once and allows MAX_TRIES guesses.
 * Pass the `id` from requestCode so only the person who asked can use up its tries.
 */
export async function confirmCode(rawPhone: string, code: string, id?: string): Promise<string> {
  const phone = normalizePhone(rawPhone);
  if (!phone) throw new UserError("Enter a valid mobile number.");
  const expired = "That code has expired. Ask for a new one.";
  const row = await db.phoneCode.findFirst({
    where: { phone, consumedAt: null, expiresAt: { gt: new Date() }, ...(id === undefined ? {} : { id }) },
    orderBy: { createdAt: "desc" },
  });
  if (!row) throw new UserError(expired);

  // Count the try first, atomically, so parallel requests get no extra guesses.
  const counted = await db.phoneCode.updateMany({
    where: { id: row.id, attempts: { lt: MAX_TRIES }, consumedAt: null },
    data: { attempts: { increment: 1 } },
  });
  if (!counted.count) throw new UserError("Too many wrong tries. Ask for a new code.");
  if (!timingSafeEqual(Buffer.from(row.codeHash), Buffer.from(hash(phone, code.trim()))))
    throw new UserError("Wrong code. Check the SMS and try again.");

  const used = await db.phoneCode.updateMany({ where: { id: row.id, consumedAt: null }, data: { consumedAt: new Date() } });
  if (!used.count) throw new UserError(expired);
  return phone;
}
