// Creates the real owner account: npm run create-admin
import { createInterface } from "node:readline/promises";
import { db } from "../src/lib/db";
import { hashPassword } from "../src/lib/auth-password";

const rl = createInterface({ input: process.stdin, output: process.stdout });
try {
  const name = (await rl.question("Your name: ")).trim();
  const email = (await rl.question("Email: ")).trim().toLowerCase();
  const phone = (await rl.question("Phone: ")).trim();
  const password = await rl.question("Password (min 8 characters, shown as you type): ");
  if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Enter a name and a valid email.");
  if (password.length < 8) throw new Error("The password is too short.");
  if (await db.user.findFirst({ where: { email, passwordHash: { not: null } } }))
    throw new Error("An account with this email already exists.");
  await db.user.create({
    data: { name, email, phone, role: "ADMIN", passwordHash: await hashPassword(password) },
  });
  console.log("Admin account created. Sign in at /login.");
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  rl.close();
  await db.$disconnect();
}
