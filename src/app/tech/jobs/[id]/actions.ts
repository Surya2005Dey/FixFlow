"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireRole } from "@/lib/auth";
import { db } from "@/lib/db";
import { guard, UserError, type ActionState } from "@/lib/errors";
import { emitJobChanged } from "@/lib/notify";
import { readFiles, saveFiles } from "@/lib/uploads";
import * as flow from "@/lib/workflow";

// Only { error?, ok? } goes back to the browser: never return job records from here.

function refresh(jobId: string) {
  revalidatePath("/tech");
  revalidatePath(`/tech/jobs/${jobId}`);
}

export async function onTheWay(jobId: string): Promise<ActionState> {
  const user = await requireRole("TECHNICIAN");
  return guard(async () => {
    await flow.setEnRoute(jobId, user.id);
    refresh(jobId);
  });
}

export async function startJob(jobId: string, _: ActionState, form: FormData): Promise<ActionState> {
  const user = await requireRole("TECHNICIAN");
  return guard(async () => {
    await flow.startWork(jobId, user.id, String(form.get("code") ?? ""));
    refresh(jobId);
  });
}

/** Rows of the used-parts inputs. Checked here because the job closes before parts are stored. */
function readParts(form: FormData) {
  const qtys = form.getAll("partQty");
  const serials = form.getAll("partSerial");
  const parts = form
    .getAll("partName")
    .map((name, i) => ({
      name: String(name).trim(),
      qty: Number(qtys[i] ?? 1),
      serialNo: String(serials[i] ?? ""),
    }))
    .filter((p) => p.name);
  if (parts.length > 30) throw new UserError("List at most 30 parts.");
  if (parts.some((p) => !Number.isInteger(p.qty) || p.qty < 1 || p.qty > 1000))
    throw new UserError("Part quantity must be a whole number from 1 to 1000.");
  return parts;
}

export async function finishJob(jobId: string, _: ActionState, form: FormData): Promise<ActionState> {
  const user = await requireRole("TECHNICIAN");
  return guard(async () => {
    // Validate everything that can fail before the job is closed.
    const files = readFiles(form);
    const parts = readParts(form);

    await flow.completeWork(jobId, user.id, {
      code: String(form.get("code") ?? ""),
      workPerformed: String(form.get("workPerformed") ?? ""),
      technicianNotes: String(form.get("technicianNotes") ?? ""),
      warrantyDays: Number(form.get("warrantyDays") ?? 0),
      parts,
    });

    let photosFailed = false;
    if (files.length) {
      try {
        await saveFiles(jobId, files, "AFTER");
      } catch (e) {
        console.error("Saving after-repair files failed:", e);
        photosFailed = true;
      }
      // The token stays on the server: it only names the live-update room.
      const job = await db.job.findUnique({
        where: { id: jobId },
        select: { id: true, trackToken: true, technicianId: true },
      });
      if (job) emitJobChanged(job);
    }
    refresh(jobId);
    if (photosFailed) redirect(`/tech/jobs/${jobId}?photos=failed`);
  });
}
