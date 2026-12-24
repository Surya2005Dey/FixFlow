"use server";

import { redirect } from "next/navigation";
import { clientIp } from "@/lib/client-ip";
import { db } from "@/lib/db";
import { guard, UserError, type ActionState } from "@/lib/errors";
import { emitJobChanged } from "@/lib/notify";
import { verifiedPhones } from "@/lib/phone-session";
import { rateLimit } from "@/lib/rate-limit";
import { readFiles, saveFiles } from "@/lib/uploads";
import * as flow from "@/lib/workflow";
import { bookingIdentity } from "./booking-identity";

export async function bookRepair(_: ActionState, form: FormData): Promise<ActionState> {
  return guard(async () => {
    // The number comes from the proof held by the server, never from the form.
    const { customer, phone } = await bookingIdentity();
    if (!phone) throw new UserError("Verify your mobile number first.");
    // Limits follow the proven number and the address, and a last cap covers everyone together.
    rateLimit(`request:${phone}`, 5, 60 * 60_000);
    rateLimit(`request-ip:${await clientIp()}`, 20, 60 * 60_000);
    rateLimit("request:all", 100, 10 * 60_000);

    const text = (name: string) => String(form.get(name) ?? "");
    const files = readFiles(form);
    const job = await flow.createRequest({
      ...(customer
        ? { customerId: customer.id }
        : { name: text("name"), email: text("email"), phone }),
      phoneVerified: true,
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
    // Remember on the account that its number is proven, so later bookings are grouped with it.
    if (customer && (await verifiedPhones()).includes(phone))
      await db.user.update({ where: { id: customer.id }, data: { phoneVerifiedAt: new Date() } });
    if (files.length) {
      await saveFiles(job.id, files, "PROBLEM");
      emitJobChanged(job);
    }
    redirect(`/t/${job.trackToken}`);
  });
}
