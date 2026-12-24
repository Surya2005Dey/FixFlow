"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireRole } from "@/lib/auth";
import { guard, type ActionState } from "@/lib/errors";
import { emitJobChanged } from "@/lib/notify";
import { readFiles, saveFiles } from "@/lib/uploads";
import * as flow from "@/lib/workflow";

/** A booking the office takes over the phone. */
export async function createJobForCaller(_: ActionState, form: FormData): Promise<ActionState> {
  const admin = await requireRole("ADMIN");
  return guard(async () => {
    const text = (name: string) => String(form.get(name) ?? "");
    const files = readFiles(form);
    // No phoneVerified: the caller verifies the number from the tracking link before approving.
    const job = await flow.createRequest({
      name: text("name"),
      email: text("email"),
      emailOptional: true,
      phone: text("phone"),
      category: text("category"),
      brand: text("brand"),
      model: text("model"),
      title: text("title"),
      description: text("description"),
      address: text("address"),
      area: text("area"),
      preferredTime: text("preferredTime"),
      priority: text("priority"),
      actor: admin.name,
    });
    if (files.length) {
      await saveFiles(job.id, files, "PROBLEM");
      emitJobChanged(job);
    }
    revalidatePath("/admin", "layout");
    redirect(`/admin/jobs/${job.id}?new=1`);
  });
}
