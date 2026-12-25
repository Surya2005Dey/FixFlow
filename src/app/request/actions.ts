"use server";

import { redirect } from "next/navigation";
import { clientIp } from "@/lib/client-ip";
import { db } from "@/lib/db";
import { guard, UserError, type ActionState } from "@/lib/errors";
import { verifiedContacts } from "@/lib/phone-session";
import { rateLimit } from "@/lib/rate-limit";
import { readFiles, saveFiles } from "@/lib/uploads";
import * as flow from "@/lib/workflow";
import { bookingIdentity } from "./booking-identity";

export async function bookRepair(_: ActionState, form: FormData): Promise<ActionState> {
  return guard(async () => {
    // What was proven comes from the proof held by the server, never from the form.
    const { customer, contact, by } = await bookingIdentity();
    if (!contact)
      throw new UserError(by === "email" ? "Verify your email address first." : "Verify your mobile number first.");
    // Limits follow what was proven and the visitor's address, and a last cap covers everyone together.
    await rateLimit(`request:${contact}`, 5, 60 * 60_000);
    await rateLimit(`request-ip:${await clientIp()}`, 20, 60 * 60_000);
    await rateLimit("request:all", 100, 10 * 60_000);

    const text = (name: string) => String(form.get(name) ?? "");
    const files = await readFiles(form);
    const job = await flow.createRequest({
      ...(customer
        ? { customerId: customer.id }
        : by === "email"
          ? { name: text("name"), email: contact, phone: text("phone") }
          : { name: text("name"), email: text("email"), phone: contact }),
      phoneVerified: by === "phone",
      emailVerified: by === "email",
      category: text("category"),
      brand: text("brand"),
      model: text("model"),
      title: text("title"),
      description: text("description"),
      address: text("address"),
      area: text("area"),
      preferredTime: text("preferredTime"),
      priority: text("priority"),
    });
    // Remember on the account what is proven, so later bookings are grouped with it.
    if (customer && (await verifiedContacts()).includes(contact))
      await db.user.update({
        where: { id: customer.id },
        data: by === "email" ? { emailVerifiedAt: new Date() } : { phoneVerifiedAt: new Date() },
      });
    if (files.length) {
      await saveFiles(job.id, files, "PROBLEM");
    }
    redirect(`/t/${job.trackToken}`);
  });
}
