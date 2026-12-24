import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import bcrypt from "bcryptjs";
import { db } from "./db";

export type Role = "ADMIN" | "TECHNICIAN" | "CUSTOMER";
const COOKIE = "ff_session";

function key() {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("SESSION_SECRET is not set. Copy .env.example to .env.");
  return new TextEncoder().encode(secret);
}

export const homeFor = (role: string) => (role === "ADMIN" ? "/admin" : role === "TECHNICIAN" ? "/tech" : "/my");

export async function createSession(user: { id: string; role: string }) {
  const record = await db.user.findUniqueOrThrow({ where: { id: user.id }, select: { sessionVersion: true } });
  const token = await new SignJWT({ uid: user.id, role: user.role, v: record.sessionVersion })
    .setProtectedHeader({ alg: "HS256" })
    .setExpirationTime("7d")
    .sign(key());
  (await cookies()).set(COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    // Set APP_URL to https://… in production to mark the cookie secure.
    secure: (process.env.APP_URL ?? "").startsWith("https://"),
    path: "/",
    maxAge: 60 * 60 * 24 * 7,
  });
}

/** Signs the user out on every device. Call createSession again to keep the current one. */
export async function endAllSessions(userId: string) {
  await db.user.update({ where: { id: userId }, data: { sessionVersion: { increment: 1 } } });
}

export async function destroySession() {
  (await cookies()).delete(COOKIE);
  (await cookies()).delete("ff_phone"); // see phone-session.ts
}

/** The signed-in user, or null. Reads the database so deactivated users lose access. */
export async function currentUser() {
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, key());
    const user = await db.user.findUnique({ where: { id: String(payload.uid) } });
    if (!user || !user.active || (payload.v ?? 0) !== user.sessionVersion) return null;
    return { id: user.id, name: user.name, email: user.email, phone: user.phone, role: user.role as Role };
  } catch {
    return null;
  }
}

/** Call at the top of every protected page AND every protected server action. */
export async function requireRole(role: Role) {
  const user = await currentUser();
  if (!user) redirect("/login");
  if (user.role !== role) redirect(homeFor(user.role));
  return user;
}

export { hashPassword } from "./auth-password";

export async function verifyLogin(email: string, password: string) {
  const user = await db.user.findFirst({
    where: { email: email.trim().toLowerCase(), passwordHash: { not: null }, active: true },
  });
  if (!user?.passwordHash) return null;
  return (await bcrypt.compare(password, user.passwordHash)) ? user : null;
}
