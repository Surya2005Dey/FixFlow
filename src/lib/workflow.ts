// Every state change of a job goes through this file. Screens and server actions
// only call these functions, so the business rules live in one place.
import type { Job } from "@prisma/client";
import { randomBytes, randomInt } from "node:crypto";
import { db } from "./db";
import { UserError } from "./errors";
import { CANCELLABLE, CATEGORIES, OPEN_STATUSES, PAYMENT_METHODS, jobRef, money } from "./constants";
import { appUrl, sendEmail } from "./notify";
import { normalizeEmail } from "./contact";
import { normalizePhone, samePhone } from "./phone";

const MAX_CODE_ATTEMPTS = 5;
const MAX_FAILED_CODES = 25; // over the life of a job, so resets cannot be used to guess
const MAX_OPEN_PER_CUSTOMER = 10;
const newCode = () => String(randomInt(0, 10000)).padStart(4, "0");
const newToken = () => randomBytes(18).toString("base64url");

function newDeviceCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return "FX-" + Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]).join("");
}

export const trackUrl = (token: string) => `${appUrl()}/t/${token}`;

async function loadJob(where: { id: string } | { trackToken: string }) {
  const job = await db.job.findUnique({
    where,
    // Visit codes are read only inside checkCode, so they never travel with a job object.
    omit: { startCode: true, finishCode: true },
    include: { customer: true, technician: true, quotes: { orderBy: { version: "desc" } } },
  });
  if (!job) throw new UserError("This request was not found.");
  return job;
}
type LoadedJob = Awaited<ReturnType<typeof loadJob>>;

const pendingQuote = (job: LoadedJob) => job.quotes.find((q) => q.status === "SENT");
const approvedQuote = (job: LoadedJob) => job.quotes.find((q) => q.status === "APPROVED");

/** Records the timeline entry (open pages notice it) and optionally emails the customer. */
async function record(jobId: string, actor: string, message: string, mail?: string) {
  await db.jobEvent.create({ data: { jobId, actor, message } });
  const job = await loadJob({ id: jobId });
  if (mail) {
    await sendEmail(
      job.customer.email,
      `${jobRef(job.number)}: ${mail}`,
      `Hello ${job.customer.name},\n\n${mail}\n\nTrack your request:\n${trackUrl(job.trackToken)}\n`,
    );
  }
}

/** Moves a job only if it is still in the expected status (protects against double clicks). */
async function transition(job: LoadedJob, data: Record<string, unknown>) {
  const res = await db.job.updateMany({ where: { id: job.id, status: job.status }, data });
  if (!res.count) throw new UserError("This request changed in the meantime. Please reload.");
}

export type RequestInput = {
  /** Existing appliance (from its passport or the customer's account). */
  deviceId?: string;
  /** Existing customer account; otherwise name, email and phone create a new record. */
  customerId?: string;
  name?: string;
  email?: string;
  /** For requests the shop enters for a caller who has no email. */
  emailOptional?: boolean;
  phone?: string;
  category?: string;
  brand?: string;
  model?: string;
  title: string;
  description: string;
  address: string;
  area?: string;
  preferredTime?: string;
  priority?: string;
  /** Set only by the server after a one-time code. */
  phoneVerified?: boolean;
  emailVerified?: boolean;
  /** Who raised it, for the timeline. Defaults to "Customer". */
  actor?: string;
};

export async function createRequest(input: RequestInput) {
  const clean = (v: string | undefined, max = 200) => (v ?? "").trim().slice(0, max);
  const title = clean(input.title, 120);
  const description = clean(input.description, 2000);
  const address = clean(input.address, 300);
  if (!title || !description || !address) throw new UserError("Please fill in the problem, details and address.");

  let device = input.deviceId ? await db.device.findUnique({ where: { id: input.deviceId } }) : null;
  if (input.deviceId && !device) throw new UserError("That appliance was not found.");

  let customerId = device?.customerId ?? input.customerId;
  const category = device?.category ?? clean(input.category);
  if (!(CATEGORIES as readonly string[]).includes(category)) throw new UserError("Please choose a service type.");

  if (device) {
    const open = await db.job.findFirst({ where: { deviceId: device.id, status: { in: OPEN_STATUSES } } });
    if (open) throw new UserError(`There is already an open request (${jobRef(open.number)}) for this appliance.`);
  }

  let contact: { name: string; email: string; phone: string } | null = null;
  const proven = input.phoneVerified || input.emailVerified;
  if (!customerId) {
    const name = clean(input.name, 80);
    const typed = clean(input.email);
    const email = normalizeEmail(typed) ?? "";
    const phone = clean(input.phone, 20);
    if (!name) throw new UserError("Please enter your name.");
    if (!email && (typed || !input.emailOptional)) throw new UserError("Please enter a valid email address.");
    const e164 = normalizePhone(phone);
    if (!e164) throw new UserError("Please enter a valid phone number.");
    contact = { name, email, phone: e164 };
    // A number or address that was proven before belongs to the same person: keep their history
    // together. Only what was proven counts; the rest of a form is just what somebody typed, so a
    // booking proven by email is never matched by its phone number, and the other way round.
    // The shop's own entries match by phone only, so a caller's new number is never dropped.
    // Older records may hold the number without the country code.
    const byPhone = input.emailVerified
      ? []
      : (
          await db.user.findMany({
            where: { role: "CUSTOMER", phone: { endsWith: e164.slice(-4) }, phoneVerifiedAt: { not: null } },
            orderBy: { createdAt: "asc" },
          })
        ).filter((u) => samePhone(u.phone, e164));
    const byEmail = input.emailVerified
      ? await db.user.findMany({
          where: { role: "CUSTOMER", email, emailVerifiedAt: { not: null } },
          orderBy: { createdAt: "asc" },
        })
      : [];
    const matches = [...byPhone, ...byEmail];
    const known = matches.find((u) => u.passwordHash) ?? matches[0]; // prefer their account
    if (known) {
      customerId = known.id;
      // An account keeps its own details; a passwordless record takes the newest ones, but only
      // when the person proved themselves for this booking. A changed detail is unproven again.
      if (!known.passwordHash && proven)
        await db.user.update({
          where: { id: known.id },
          data: input.emailVerified
            ? { name, phone: e164, phoneVerifiedAt: samePhone(known.phone, e164) ? known.phoneVerifiedAt : null }
            : {
                name,
                email: email || known.email,
                emailVerifiedAt: !email || email === known.email ? known.emailVerifiedAt : null,
              },
        });
    }
  }

  if (customerId && proven) {
    const open = await db.job.count({ where: { customerId, status: { in: OPEN_STATUSES } } });
    if (open >= MAX_OPEN_PER_CUSTOMER) throw new UserError("You have many open requests already. Please call the shop.");
  }

  // Customer, appliance and job are saved together. Two bookings at the same moment can pick
  // the same job number, so the whole step is retried.
  const save = () =>
    db.$transaction(async (tx) => {
      // One booking at a time picks the next job number (released when the transaction ends).
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('job-number'))`;
      const ownerId =
        customerId ??
        (
          await tx.user.create({
            data: {
              ...contact!,
              role: "CUSTOMER",
              phoneVerifiedAt: input.phoneVerified ? new Date() : null,
              emailVerifiedAt: input.emailVerified ? new Date() : null,
            },
          })
        ).id;
      const target =
        device ??
        (await tx.device.create({
          data: {
            code: newDeviceCode(),
            customerId: ownerId,
            category,
            brand: clean(input.brand, 60),
            model: clean(input.model, 60),
          },
        }));
      const underWarranty = await tx.job.findFirst({
        where: { deviceId: target.id, status: "COMPLETED", warrantyUntil: { gt: new Date() } },
        orderBy: { completedAt: "desc" },
      });
      const last = await tx.job.aggregate({ _max: { number: true } });
      const job = await tx.job.create({
        data: {
          number: (last._max.number ?? 1000) + 1,
          trackToken: newToken(),
          customerId: ownerId,
          deviceId: target.id,
          category,
          title,
          description,
          address,
          area: clean(input.area, 60),
          preferredTime: clean(input.preferredTime, 80),
          priority: input.priority === "URGENT" ? "URGENT" : "NORMAL",
          startCode: newCode(),
          finishCode: newCode(),
          isWarrantyClaim: !!underWarranty,
          parentJobId: underWarranty?.id,
        },
      });
      return { job, underWarranty };
    });

  let saved: Awaited<ReturnType<typeof save>> | undefined;
  for (let attempt = 1; !saved; attempt++) {
    try {
      saved = await save();
    } catch (e) {
      const code = (e as { code?: string }).code;
      // P2002: number already taken. P2028: waited too long for the database.
      if (attempt >= 8 || (code !== "P2002" && code !== "P2028")) throw e;
      await new Promise((r) => setTimeout(r, attempt * 40));
    }
  }
  const { job, underWarranty } = saved;
  await record(
    job.id,
    input.actor ?? "Customer",
    underWarranty ? `Request raised (warranty claim for ${jobRef(underWarranty.number)})` : "Request raised",
    "We received your service request.",
  );
  // Staff pass their name as `actor`; the owner needs no alert about a job they typed in themselves.
  if (!input.actor) await alertOwners(job);
  return job;
}

/** Emails every active owner about a request that came from a customer. */
async function alertOwners(job: Job) {
  const [owners, customer] = await Promise.all([
    db.user.findMany({ where: { role: "ADMIN", active: true }, select: { email: true } }),
    db.user.findUniqueOrThrow({ where: { id: job.customerId }, select: { name: true, phone: true } }),
  ]);
  const kind = job.isWarrantyClaim ? "warranty claim" : job.priority === "URGENT" ? "urgent request" : "request";
  const body = [
    `A new ${kind} has come in.`,
    "",
    `Customer: ${customer.name}, ${customer.phone}`,
    `Service: ${job.category}`,
    `Problem: ${job.title}`,
    job.description,
    `Address: ${[job.address, job.area].filter(Boolean).join(", ")}`,
    `Preferred time: ${job.preferredTime || "Any time"}`,
    "",
    `Open it: ${appUrl()}/admin/jobs/${job.id}`,
  ].join("\n");
  await Promise.all(owners.map((o) => sendEmail(o.email, `New ${kind} ${jobRef(job.number)}: ${job.title}`, body)));
}

export type QuoteInput = {
  items: { kind: string; description: string; qty: number; unitPrice: number }[];
  discount: number;
  taxPercent: number;
  note: string;
};

export function quoteTotals(input: Pick<QuoteInput, "items" | "discount" | "taxPercent">) {
  const subtotal = input.items.reduce((s, i) => s + i.qty * i.unitPrice, 0);
  const tax = Math.round(((subtotal - input.discount) * input.taxPercent) / 100);
  return { subtotal, tax, total: subtotal - input.discount + tax };
}

export async function sendQuote(jobId: string, input: QuoteInput, actor: string) {
  const job = await loadJob({ id: jobId });
  if (!OPEN_STATUSES.includes(job.status)) throw new UserError("This job is closed.");
  if (job.isWarrantyClaim) throw new UserError("This is a warranty claim. Mark it 'not covered' before quoting.");

  const items = input.items
    .map((i) => ({
      kind: i.kind === "PART" ? "PART" : "LABOUR",
      description: i.description.trim().slice(0, 120),
      qty: Math.round(i.qty),
      unitPrice: Math.round(i.unitPrice),
    }))
    .filter((i) => i.description);
  if (!items.length) throw new UserError("Add at least one item.");
  if (items.length > 100) throw new UserError("A quotation can have at most 100 lines.");
  if (items.some((i) => !(i.qty >= 1 && i.qty <= 1000 && i.unitPrice >= 0 && i.unitPrice <= 100_000_000)))
    throw new UserError("Check the quantities and prices.");
  const discount = Math.round(input.discount) || 0;
  const taxPercent = Math.round(input.taxPercent) || 0;
  const totals = quoteTotals({ items, discount, taxPercent });
  if (discount < 0 || discount > totals.subtotal) throw new UserError("Discount cannot be more than the subtotal.");
  if (taxPercent < 0 || taxPercent > 50) throw new UserError("Tax must be between 0 and 50%.");

  const version = (job.quotes[0]?.version ?? 0) + 1;
  try {
    await db.$transaction(async (tx) => {
      // Fails if the job moved (for example, was completed) since it was loaded.
      const moved = await tx.job.updateMany({
        where: { id: jobId, status: job.status },
        data: { status: ["NEW", "REJECTED"].includes(job.status) ? "QUOTED" : job.status },
      });
      if (!moved.count) throw new UserError("This request changed in the meantime. Please reload.");
      await tx.quote.updateMany({ where: { jobId, status: "SENT" }, data: { status: "SUPERSEDED" } });
      await tx.quote.create({
        data: {
          jobId,
          version,
          discount,
          taxPercent,
          ...totals,
          note: input.note.trim().slice(0, 500),
          items: { create: items },
        },
      });
    });
  } catch (e) {
    if ((e as { code?: string }).code === "P2002") throw new UserError("That quotation was already sent. Please reload.");
    throw e;
  }
  await record(
    jobId,
    actor,
    `Quotation v${version} sent: ${money(totals.total)}`,
    `Your quotation of ${money(totals.total)} is ready. Please approve or decline it.`,
  );
}

export async function decideQuote(token: string, quoteId: string, approve: boolean, reason = "") {
  const job = await loadJob({ trackToken: token });
  const quote = job.quotes.find((q) => q.id === quoteId);
  if (!quote || quote.status !== "SENT" || !OPEN_STATUSES.includes(job.status))
    throw new UserError("This quotation is no longer open. Please reload.");
  await db.$transaction(async (tx) => {
    // Only a quotation that is still waiting can be decided, even if a new one arrived just now.
    const decided = await tx.quote.updateMany({
      where: { id: quote.id, status: "SENT" },
      data: {
        status: approve ? "APPROVED" : "REJECTED",
        decidedAt: new Date(),
        rejectReason: approve ? "" : reason.trim().slice(0, 300),
      },
    });
    if (!decided.count) throw new UserError("This quotation is no longer open. Please reload.");
    // For an extra-work revision the job keeps its current status.
    if (job.status === "QUOTED") {
      const status = !approve ? "REJECTED" : job.technicianId ? "ASSIGNED" : "APPROVED";
      const moved = await tx.job.updateMany({ where: { id: job.id, status: "QUOTED" }, data: { status } });
      if (!moved.count) throw new UserError("This request changed in the meantime. Please reload.");
    }
  });
  await record(
    job.id,
    "Customer",
    approve ? `Approved quotation v${quote.version}` : `Declined quotation v${quote.version}${reason ? `: ${reason.trim().slice(0, 300)}` : ""}`,
  );
}

export async function assignTechnician(jobId: string, technicianId: string, actor: string) {
  const job = await loadJob({ id: jobId });
  const ready =
    ["APPROVED", "ASSIGNED", "EN_ROUTE"].includes(job.status) || (job.isWarrantyClaim && job.status === "NEW");
  if (!ready) throw new UserError("A technician can be assigned after the customer approves the quotation.");
  const tech = await db.user.findFirst({ where: { id: technicianId, role: "TECHNICIAN", active: true } });
  if (!tech) throw new UserError("Choose an active technician.");
  if (job.technicianId === tech.id && job.status !== "APPROVED" && job.status !== "NEW")
    throw new UserError(`${tech.name} is already assigned to this job.`);
  await transition(job, {
    technicianId: tech.id,
    status: "ASSIGNED",
    ...(job.codeAttempts ? { codeAttempts: 0, startCode: newCode(), finishCode: newCode() } : {}),
  });
  await record(jobId, actor, `Assigned to ${tech.name}`, `${tech.name} (${tech.phone}) is assigned to your request.`);
  await sendEmail(
    tech.email,
    `New job ${jobRef(job.number)}: ${job.title}`,
    `Hello ${tech.name},\n\nYou have a new job: ${job.title}\nAddress: ${job.address}\n\n${appUrl()}/tech/jobs/${job.id}\n`,
  );
}

export async function declineWarranty(jobId: string, actor: string) {
  const job = await loadJob({ id: jobId });
  if (!job.isWarrantyClaim || !["NEW", "ASSIGNED"].includes(job.status))
    throw new UserError("Warranty cannot be changed now.");
  // Unassign: the job goes back to quoting and is assigned again after approval.
  await transition(job, { isWarrantyClaim: false, status: "NEW", technicianId: null });
  await record(
    jobId,
    actor,
    "Marked as not covered by warranty",
    "This problem is not covered by warranty. We will send you a quotation.",
  );
}

async function ownJob(jobId: string, technicianId: string) {
  const job = await loadJob({ id: jobId });
  if (job.technicianId !== technicianId) throw new UserError("This job is not assigned to you.");
  return job;
}

export async function setEnRoute(jobId: string, technicianId: string) {
  const job = await ownJob(jobId, technicianId);
  if (job.status !== "ASSIGNED") throw new UserError("This job is not waiting for a visit.");
  await transition(job, { status: "EN_ROUTE" });
  await record(jobId, job.technician!.name, "Technician is on the way", "Your technician is on the way.");
}

async function checkCode(job: LoadedJob, kind: "startCode" | "finishCode", given: string) {
  // Count the attempt first, in one atomic step, so parallel requests cannot get extra guesses.
  const counted = await db.job.updateMany({
    where: { id: job.id, codeAttempts: { lt: MAX_CODE_ATTEMPTS }, failedCodes: { lt: MAX_FAILED_CODES } },
    data: { codeAttempts: { increment: 1 } },
  });
  if (!counted.count)
    throw new UserError(
      job.failedCodes >= MAX_FAILED_CODES
        ? "This job is locked after too many wrong codes. The office must cancel it (after stopping the visit) and create a new one."
        : "Too many wrong codes. Ask the office to reset the codes.",
    );
  const codes = await db.job.findUniqueOrThrow({ where: { id: job.id }, select: { startCode: true, finishCode: true } });
  if (given.trim() !== codes[kind]) {
    await db.job.update({ where: { id: job.id }, data: { failedCodes: { increment: 1 } } });
    throw new UserError("Wrong code. Ask the customer for the code shown on their tracking page.");
  }
}

function assertNoPendingQuote(job: LoadedJob) {
  if (pendingQuote(job)) throw new UserError("Waiting for the customer to approve the latest quotation.");
  if (!job.isWarrantyClaim && !approvedQuote(job)) throw new UserError("There is no approved quotation yet.");
}

export async function startWork(jobId: string, technicianId: string, code: string) {
  const job = await ownJob(jobId, technicianId);
  if (!["ASSIGNED", "EN_ROUTE"].includes(job.status)) throw new UserError("Work cannot be started now.");
  assertNoPendingQuote(job);
  await checkCode(job, "startCode", code);
  await transition(job, { status: "IN_PROGRESS", startedAt: new Date(), codeAttempts: 0 });
  await record(jobId, job.technician!.name, "Work started (start code verified)", "Work has started.");
}

export type CompletionInput = {
  code: string;
  workPerformed: string;
  technicianNotes: string;
  warrantyDays: number;
  parts: { name: string; qty: number; serialNo: string }[];
};

export async function completeWork(jobId: string, technicianId: string, input: CompletionInput) {
  const job = await ownJob(jobId, technicianId);
  if (job.status !== "IN_PROGRESS") throw new UserError("This job is not in progress.");
  assertNoPendingQuote(job);
  const workPerformed = input.workPerformed.trim().slice(0, 2000);
  if (!workPerformed) throw new UserError("Describe the work you performed.");
  const warrantyDays = Math.round(input.warrantyDays) || 0;
  if (warrantyDays < 0 || warrantyDays > 1825) throw new UserError("Warranty must be between 0 and 1825 days.");
  await checkCode(job, "finishCode", input.code);

  const completedAt = new Date();
  const parent = job.isWarrantyClaim && job.parentJobId ? await db.job.findUnique({ where: { id: job.parentJobId } }) : null;
  // A warranty repair keeps the original warranty end date instead of extending it.
  const warrantyUntil = parent
    ? parent.warrantyUntil
    : warrantyDays
      ? new Date(completedAt.getTime() + warrantyDays * 86_400_000)
      : null;

  const parts = input.parts
    .map((p) => ({
      jobId,
      name: p.name.trim().slice(0, 100),
      qty: Math.max(1, Math.round(p.qty) || 1),
      serialNo: p.serialNo.trim().slice(0, 60),
    }))
    .filter((p) => p.name);
  let total = 0;

  // Completion, parts and invoice are saved together or not at all.
  await db.$transaction(async (tx) => {
    const moved = await tx.job.updateMany({
      where: { id: job.id, status: "IN_PROGRESS" },
      data: {
        status: "COMPLETED",
        completedAt,
        workPerformed,
        technicianNotes: input.technicianNotes.trim().slice(0, 2000),
        warrantyDays: parent ? 0 : warrantyDays,
        warrantyUntil,
        codeAttempts: 0,
      },
    });
    if (!moved.count) throw new UserError("This request changed in the meantime. Please reload.");
    // Checked again here: an extra-work quotation may have arrived while the code was being typed.
    if (await tx.quote.count({ where: { jobId, status: "SENT" } }))
      throw new UserError("Waiting for the customer to approve the latest quotation.");
    const quote = job.isWarrantyClaim
      ? null
      : await tx.quote.findFirst({ where: { jobId, status: "APPROVED" }, orderBy: { version: "desc" } });
    total = quote?.total ?? 0;
    if (parts.length) await tx.partUsed.createMany({ data: parts });
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('invoice-number'))`;
    const last = await tx.invoice.aggregate({ _max: { number: true } });
    await tx.invoice.create({
      data: {
        number: (last._max.number ?? 5000) + 1,
        jobId,
        quoteId: quote?.id,
        total,
        ...(total === 0 ? { status: "PAID", method: job.isWarrantyClaim ? "WARRANTY" : "CASH", paidAt: completedAt } : {}),
      },
    });
  });
  await record(
    jobId,
    job.technician!.name,
    "Work completed (finish code verified)",
    total ? `Your job is complete. Amount due: ${money(total)}. Please rate our service.` : "Your job is complete. Nothing to pay. Please rate our service.",
  );
}

/** Stops a visit that cannot finish (technician left, customer refused the code, and so on). */
export async function abortVisit(jobId: string, actor: string, reason: string) {
  const job = await loadJob({ id: jobId });
  if (!["EN_ROUTE", "IN_PROGRESS"].includes(job.status)) throw new UserError("There is no visit to stop.");
  const why = reason.trim().slice(0, 300);
  if (!why) throw new UserError("Say why the visit is being stopped.");
  await transition(job, {
    status: job.isWarrantyClaim ? "NEW" : "APPROVED",
    technicianId: null,
    startedAt: null,
    codeAttempts: 0,
    startCode: newCode(),
    finishCode: newCode(),
  });
  await record(jobId, actor, `Visit stopped: ${why}`, "The visit was stopped. We will arrange another technician.");
}

/** Fixes a typing mistake. Never for a proven number, or the shop could take over a customer. */
export async function correctCustomerPhone(jobId: string, phone: string, actor: string) {
  const job = await loadJob({ id: jobId });
  const e164 = normalizePhone(phone);
  if (!e164) throw new UserError("Enter a valid mobile number.");
  const changed = await db.user.updateMany({
    where: { id: job.customerId, role: "CUSTOMER", phoneVerifiedAt: null, passwordHash: null },
    data: { phone: e164 },
  });
  if (!changed.count) throw new UserError("This customer has a verified number or an account. It cannot be changed here.");
  await record(jobId, actor, "Customer phone number corrected");
}

/** Adds or fixes an email address, so the customer can get codes. Never for a proven one. */
export async function correctCustomerEmail(jobId: string, email: string, actor: string) {
  const job = await loadJob({ id: jobId });
  const clean = normalizeEmail(email);
  if (!clean) throw new UserError("Enter a valid email address.");
  const changed = await db.user.updateMany({
    where: { id: job.customerId, role: "CUSTOMER", emailVerifiedAt: null, passwordHash: null },
    data: { email: clean },
  });
  if (!changed.count) throw new UserError("This customer has a verified email or an account. It cannot be changed here.");
  await record(jobId, actor, "Customer email address corrected");
}

export async function markPaid(jobId: string, method: string, actor: string) {
  if (!(PAYMENT_METHODS as readonly string[]).includes(method)) throw new UserError("Choose a payment method.");
  const res = await db.invoice.updateMany({
    where: { jobId, status: "UNPAID" },
    data: { status: "PAID", method, paidAt: new Date() },
  });
  if (!res.count) throw new UserError("There is no unpaid invoice for this job.");
  const invoice = await db.invoice.findUniqueOrThrow({ where: { jobId } });
  await record(jobId, actor, `Payment received: ${money(invoice.total)} (${method})`, `We received your payment of ${money(invoice.total)}. Thank you.`);
}

export async function cancelJob(jobId: string, actor: string, reason = "") {
  const job = await loadJob({ id: jobId });
  if (!CANCELLABLE.includes(job.status)) throw new UserError("This request can no longer be cancelled.");
  await transition(job, { status: "CANCELLED" });
  await db.quote.updateMany({ where: { jobId, status: "SENT" }, data: { status: "SUPERSEDED" } });
  await record(jobId, actor, `Request cancelled${reason ? `: ${reason.trim().slice(0, 300)}` : ""}`, "Your request was cancelled.");
}

export async function submitFeedback(token: string, rating: number, comment: string) {
  const job = await db.job.findUnique({ where: { trackToken: token }, include: { feedback: true } });
  if (!job || job.status !== "COMPLETED") throw new UserError("You can rate after the job is completed.");
  if (job.feedback) throw new UserError("You already rated this job.");
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new UserError("Choose a rating from 1 to 5.");
  await db.feedback.create({ data: { jobId: job.id, rating, comment: comment.trim().slice(0, 500) } });
  await record(job.id, "Customer", `Rated ${rating}/5`);
}

export async function resetCodes(jobId: string, actor: string) {
  const job = await loadJob({ id: jobId });
  await db.job.update({ where: { id: job.id }, data: { startCode: newCode(), finishCode: newCode(), codeAttempts: 0 } });
  await record(jobId, actor, "Verification codes were reset", "Your verification codes changed. See your tracking page.");
}

export type Suggestion = {
  id: string;
  name: string;
  phone: string;
  score: number;
  activeJobs: number;
  rating: number | null;
  reasons: string[];
};

/** Ranks active technicians by skill, area, workload and rating, with the reasons. */
export async function suggestTechnicians(jobId: string): Promise<Suggestion[]> {
  const job = await loadJob({ id: jobId });
  const techs = await db.user.findMany({
    where: { role: "TECHNICIAN", active: true },
    include: { techJobs: { select: { id: true, status: true, feedback: { select: { rating: true } } } } },
  });
  return techs
    .map((t) => {
      const skilled = t.skills.split(",").includes(job.category);
      const nearby = !!job.area && t.area.toLowerCase() === job.area.toLowerCase();
      const activeJobs = t.techJobs.filter((j) => j.id !== job.id && ["ASSIGNED", "EN_ROUTE", "IN_PROGRESS"].includes(j.status)).length;
      const ratings = t.techJobs.flatMap((j) => (j.feedback ? [j.feedback.rating] : []));
      const rating = ratings.length ? ratings.reduce((a, b) => a + b, 0) / ratings.length : null;
      const score = (skilled ? 50 : 0) + (nearby ? 20 : 0) + Math.round((rating ?? 3.5) * 6) - activeJobs * 10;
      const reasons = [
        skilled ? `${job.category} skill` : `no ${job.category} skill`,
        nearby ? `same area (${t.area})` : t.area ? `based in ${t.area}` : "no area set",
        activeJobs ? `${activeJobs} active job${activeJobs > 1 ? "s" : ""}` : "free now",
        rating ? `${rating.toFixed(1)}★` : "not rated yet",
      ];
      return { id: t.id, name: t.name, phone: t.phone, score, activeJobs, rating, reasons };
    })
    .sort((a, b) => b.score - a.score);
}
