"use server";

import { redirect } from "next/navigation";
import { contactOf, verifyBy, WORDS } from "@/lib/contact";
import { db } from "@/lib/db";
import { guard, UserError, type ActionState } from "@/lib/errors";
import { hasProven } from "@/lib/phone-session";
import { rateLimit } from "@/lib/rate-limit";
import { readFiles, saveFiles } from "@/lib/uploads";
import * as flow from "@/lib/workflow";

/** Anyone can scan the sticker, so reporting needs proof of the registered phone or email. */
export async function reportProblem(code: string, _: ActionState, form: FormData): Promise<ActionState> {
  return guard(async () => {
    const device = await db.device.findUnique({
      where: { code },
      select: {
        id: true,
        code: true,
        customer: { select: { phone: true, email: true } },
        jobs: { orderBy: { number: "desc" }, take: 1, select: { address: true, area: true } },
      },
    });
    if (!device) throw new UserError("That appliance was not found.");

    const by = verifyBy();
    if (!(await hasProven(contactOf(device.customer))))
      throw new UserError(`Verify the ${WORDS[by].name} registered for this appliance first.`);
    const text = (name: string) => String(form.get(name) ?? "");
    await rateLimit(`request:${device.customer.phone}`, 5, 60 * 60_000);

    const previous = device.jobs[0];
    if (!previous) throw new UserError("We have no address for this appliance. Please use “Book a repair” instead.");

    const files = await readFiles(form);
    const job = await flow.createRequest({
      deviceId: device.id,
      title: text("title"),
      description: text("description"),
      address: previous.address,
      area: previous.area,
      preferredTime: text("preferredTime"),
      phoneVerified: by === "phone",
      emailVerified: by === "email",
    });
    if (files.length) {
      await saveFiles(job.id, files, "PROBLEM");
    }
    redirect(`/t/${job.trackToken}`);
  });
}
