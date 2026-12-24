// Remembers, in a signed cookie, which phone numbers this browser has proven.
import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { currentUser } from "./auth";
import { db } from "./db";
import { UserError } from "./errors";
import { normalizePhone } from "./phone";

export const PHONE_COOKIE = "ff_phone";
const DAYS = 7;

function key() {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("SESSION_SECRET is not set. Copy .env.example to .env.");
  return new TextEncoder().encode(secret);
}

/** Proven numbers, newest last. */
export async function verifiedPhones(): Promise<string[]> {
  const token = (await cookies()).get(PHONE_COOKIE)?.value;
  if (!token) return [];
  try {
    const { payload } = await jwtVerify(token, key(), { audience: "phone" });
    return Array.isArray(payload.phones) ? payload.phones.filter((p) => typeof p === "string") : [];
  } catch {
    return [];
  }
}

export async function rememberPhone(phone: string) {
  const phones = [...(await verifiedPhones()).filter((p) => p !== phone), phone].slice(-5);
  const token = await new SignJWT({ phones })
    .setProtectedHeader({ alg: "HS256" })
    .setAudience("phone")
    .setExpirationTime(`${DAYS}d`)
    .sign(key());
  (await cookies()).set(PHONE_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: (process.env.APP_URL ?? "").startsWith("https://"),
    path: "/",
    maxAge: 60 * 60 * 24 * DAYS,
  });
}

export async function forgetPhones() {
  (await cookies()).delete(PHONE_COOKIE);
}

/** True when this browser proved the number, or the signed-in customer proved it earlier. */
export async function hasProven(rawPhone: string) {
  const phone = normalizePhone(rawPhone);
  if (!phone) return false;
  if ((await verifiedPhones()).includes(phone)) return true;
  const user = await currentUser();
  if (user?.role !== "CUSTOMER" || normalizePhone(user.phone) !== phone) return false;
  const record = await db.user.findUnique({ where: { id: user.id }, select: { phoneVerifiedAt: true } });
  return !!record?.phoneVerifiedAt;
}

/** Call in every customer action on a job: the link alone is not enough to act. */
export async function requireJobPhone(token: string) {
  const job = await db.job.findUnique({
    where: { trackToken: token },
    select: { customer: { select: { phone: true } } },
  });
  if (!job) throw new UserError("This request was not found.");
  if (!(await hasProven(job.customer.phone))) throw new UserError("Verify your phone number first.");
}
