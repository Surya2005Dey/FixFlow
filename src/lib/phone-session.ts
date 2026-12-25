// Remembers, in a signed cookie, which phone numbers or email addresses this browser has proven.
import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { currentUser } from "./auth";
import { contactOf, normalizeContact, normalizeEmail, verifyBy } from "./contact";
import { db } from "./db";
import { UserError } from "./errors";
import { appUrl } from "./notify";
import { normalizePhone } from "./phone";
import { sessionSecret } from "./secret";

export const PHONE_COOKIE = "ff_phone";
const DAYS = 7;

function key() {
  return new TextEncoder().encode(sessionSecret());
}

/** Proven numbers and addresses, newest last. */
export async function verifiedContacts(): Promise<string[]> {
  const token = (await cookies()).get(PHONE_COOKIE)?.value;
  if (!token) return [];
  try {
    const { payload } = await jwtVerify(token, key(), { audience: "phone" });
    return Array.isArray(payload.phones) ? payload.phones.filter((p) => typeof p === "string") : [];
  } catch {
    return [];
  }
}

export async function rememberContact(contact: string) {
  const phones = [...(await verifiedContacts()).filter((p) => p !== contact), contact].slice(-5);
  const token = await new SignJWT({ phones })
    .setProtectedHeader({ alg: "HS256" })
    .setAudience("phone")
    .setExpirationTime(`${DAYS}d`)
    .sign(key());
  (await cookies()).set(PHONE_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: appUrl().startsWith("https://"),
    path: "/",
    maxAge: 60 * 60 * 24 * DAYS,
  });
}

export async function forgetContacts() {
  (await cookies()).delete(PHONE_COOKIE);
}

/** True when this browser proved the number or address, or the signed-in customer proved it earlier. */
export async function hasProven(raw: string) {
  const by = verifyBy();
  const contact = normalizeContact(raw, by);
  if (!contact) return false;
  if ((await verifiedContacts()).includes(contact)) return true;
  const user = await currentUser();
  if (user?.role !== "CUSTOMER") return false;
  const record = await db.user.findUnique({
    where: { id: user.id },
    select: { phone: true, email: true, phoneVerifiedAt: true, emailVerifiedAt: true },
  });
  if (!record) return false;
  return by === "email"
    ? !!record.emailVerifiedAt && normalizeEmail(record.email) === contact
    : !!record.phoneVerifiedAt && normalizePhone(record.phone) === contact;
}

/** Call in every customer action on a job: the link alone is not enough to act. */
export async function requireJobContact(token: string) {
  const job = await db.job.findUnique({
    where: { trackToken: token },
    select: { customer: { select: { phone: true, email: true } } },
  });
  if (!job) throw new UserError("This request was not found.");
  if (!(await hasProven(contactOf(job.customer))))
    throw new UserError(`Verify your ${verifyBy() === "email" ? "email address" : "phone number"} first.`);
}
