"use server";

import { revalidatePath } from "next/cache";
import { checkNewPassword } from "@/app/account/password-rules";
import { endAllSessions, hashPassword, requireRole } from "@/lib/auth";
import { CATEGORIES, jobRef } from "@/lib/constants";
import { db } from "@/lib/db";
import { guard, UserError, type ActionState } from "@/lib/errors";
import { ACTIVE_JOB_STATUSES } from "./active-statuses";

export async function addTechnician(_: ActionState, form: FormData): Promise<ActionState> {
  await requireRole("ADMIN");
  return guard(async () => {
    const field = (name: string) => String(form.get(name) ?? "").trim();
    const name = field("name").slice(0, 80);
    const email = field("email").toLowerCase().slice(0, 200);
    const phone = field("phone").slice(0, 20);
    const area = field("area").slice(0, 60);
    const password = String(form.get("password") ?? "");
    const chosen = form.getAll("skills").map(String);
    const skills = CATEGORIES.filter((c) => chosen.includes(c));

    if (!name) throw new UserError("Enter the technician's name.");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new UserError("Enter a valid email address.");
    if (phone.replace(/\D/g, "").length < 10) throw new UserError("Enter a valid phone number.");
    checkNewPassword(password);
    if (!skills.length) throw new UserError("Choose at least one skill.");
    if (await db.user.findFirst({ where: { email, passwordHash: { not: null } } }))
      throw new UserError("An account with this email already exists.");

    await db.user.create({
      data: {
        name,
        email,
        phone,
        area,
        skills: skills.join(","),
        role: "TECHNICIAN",
        passwordHash: await hashPassword(password),
      },
    });
    revalidatePath("/admin", "layout");
    return `${name} was added and can now sign in.`;
  });
}

/** For a technician who forgot the password or lost a phone. Signs them out everywhere. */
export async function resetTechnicianPassword(
  technicianId: string,
  _: ActionState,
  form: FormData,
): Promise<ActionState> {
  await requireRole("ADMIN");
  return guard(async () => {
    const password = String(form.get("password") ?? "");
    checkNewPassword(password);
    const tech = await db.user.findFirst({ where: { id: technicianId, role: "TECHNICIAN" } });
    if (!tech) throw new UserError("Technician not found.");
    await db.user.update({ where: { id: tech.id }, data: { passwordHash: await hashPassword(password) } });
    await endAllSessions(tech.id);
    return `New password set for ${tech.name}. They are signed out everywhere.`;
  });
}

export async function setTechnicianActive(technicianId: string, active: boolean): Promise<ActionState> {
  await requireRole("ADMIN");
  return guard(async () => {
    const tech = await db.user.findFirst({ where: { id: technicianId, role: "TECHNICIAN" } });
    if (!tech) throw new UserError("Technician not found.");
    if (!active) {
      const busy = await db.job.findMany({
        where: { technicianId: tech.id, status: { in: ACTIVE_JOB_STATUSES } },
        select: { number: true },
      });
      if (busy.length)
        throw new UserError(
          `${tech.name} still has active jobs (${busy.map((j) => jobRef(j.number)).join(", ")}). Finish or reassign them first.`,
        );
    }
    await db.user.update({ where: { id: tech.id }, data: { active } });
    // So an old sign-in does not come back to life if they are activated again.
    if (!active) await endAllSessions(tech.id);
    revalidatePath("/admin", "layout");
    return active ? `${tech.name} is active again.` : `${tech.name} is deactivated.`;
  });
}
