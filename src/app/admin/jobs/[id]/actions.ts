"use server";

import { revalidatePath } from "next/cache";
import { requireRole } from "@/lib/auth";
import { guard, UserError, type ActionState } from "@/lib/errors";
import * as flow from "@/lib/workflow";

/** Checks the admin, runs the change with their name as actor and refreshes the admin screens. */
async function asAdmin(fn: (actor: string) => Promise<string>): Promise<ActionState> {
  const admin = await requireRole("ADMIN");
  return guard(async () => {
    const message = await fn(admin.name);
    revalidatePath("/admin", "layout");
    return message;
  });
}

const text = (v: FormDataEntryValue | null) => String(v ?? "").trim();

/** Rupees typed by the admin to integer paise. Blank is invalid, not zero. */
const toPaise = (v: FormDataEntryValue | null) => (text(v) ? Math.round(Number(text(v)) * 100) : NaN);

export async function sendQuoteAction(jobId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return asAdmin(async (actor) => {
    const kinds = form.getAll("kind");
    const descriptions = form.getAll("description");
    const quantities = form.getAll("qty");
    const prices = form.getAll("price");
    const items = descriptions.map((d, i) => ({
      kind: text(kinds[i]),
      description: text(d),
      qty: Number(text(quantities[i])),
      unitPrice: toPaise(prices[i]),
    }));
    // Keeps the totals inside what the database can store (1 crore rupees).
    if (items.reduce((sum, i) => sum + i.qty * i.unitPrice, 0) > 1_000_000_000)
      throw new UserError("The total is too large. Check the quantities and prices.");

    await flow.sendQuote(
      jobId,
      {
        items,
        discount: toPaise(text(form.get("discount")) || "0"),
        taxPercent: Number(text(form.get("taxPercent")) || "0"),
        note: text(form.get("note")),
      },
      actor,
    );
    return "Quotation sent to the customer.";
  });
}

export async function assignAction(jobId: string, technicianId: string): Promise<ActionState> {
  return asAdmin(async (actor) => {
    await flow.assignTechnician(jobId, technicianId, actor);
    return "Technician assigned.";
  });
}

export async function declineWarrantyAction(jobId: string): Promise<ActionState> {
  return asAdmin(async (actor) => {
    await flow.declineWarranty(jobId, actor);
    return "Marked as not covered. Send a quotation now.";
  });
}

export async function markPaidAction(jobId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return asAdmin(async (actor) => {
    await flow.markPaid(jobId, text(form.get("method")), actor);
    return "Payment recorded.";
  });
}

export async function resetCodesAction(jobId: string): Promise<ActionState> {
  return asAdmin(async (actor) => {
    await flow.resetCodes(jobId, actor);
    return "New codes created. The customer sees them on the tracking page.";
  });
}

export async function abortVisitAction(jobId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return asAdmin(async (actor) => {
    await flow.abortVisit(jobId, actor, text(form.get("reason")));
    return "Visit stopped. Assign a technician again or cancel the request.";
  });
}

export async function correctPhoneAction(jobId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return asAdmin(async (actor) => {
    await flow.correctCustomerPhone(jobId, text(form.get("phone")), actor);
    return "Phone number updated.";
  });
}

export async function correctEmailAction(jobId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return asAdmin(async (actor) => {
    await flow.correctCustomerEmail(jobId, text(form.get("email")), actor);
    return "Email address updated.";
  });
}

export async function cancelAction(jobId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return asAdmin(async (actor) => {
    await flow.cancelJob(jobId, actor, text(form.get("reason")));
    return "Request cancelled.";
  });
}
