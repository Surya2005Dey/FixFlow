"use server";

import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { guard, UserError, type ActionState } from "@/lib/errors";
import { emitJobChanged } from "@/lib/notify";
import { hasProven } from "@/lib/phone-session";
import { rateLimit } from "@/lib/rate-limit";
import { readFiles, saveFiles } from "@/lib/uploads";
import * as flow from "@/lib/workflow";

/** Anyone can scan the sticker, so reporting needs proof of the registered phone. */
export async function reportProblem(code: string, _: ActionState, form: FormData): Promise<ActionState> {
  return guard(async () => {
    const device = await db.device.findUnique({
      where: { code },
      select: {
        id: true,
        code: true,
        customer: { select: { phone: true } },
        jobs: { orderBy: { number: "desc" }, take: 1, select: { address: true, area: true } },
      },
    });
    if (!device) throw new UserError("That appliance was not found.");

    if (!(await hasProven(device.customer.phone)))
      throw new UserError("Verify the phone number registered for this appliance first.");
    const text = (name: string) => String(form.get(name) ?? "");
    rateLimit(`request:${device.customer.phone}`, 5, 60 * 60_000);

    const previous = device.jobs[0];
    if (!previous) throw new UserError("We have no address for this appliance. Please use “Book a repair” instead.");

    const files = readFiles(form);
    const job = await flow.createRequest({
      deviceId: device.id,
      title: text("title"),
      description: text("description"),
      address: previous.address,
      area: previous.area,
      preferredTime: text("preferredTime"),
      phoneVerified: true,
    });
    if (files.length) {
      await saveFiles(job.id, files, "PROBLEM");
      emitJobChanged(job);
    }
    redirect(`/t/${job.trackToken}`);
  });
}
