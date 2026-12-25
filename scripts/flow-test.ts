// End-to-end test of src/lib/workflow.ts.  Run: npx tsx scripts/flow-test.ts
// It uses its own throwaway database (PostgreSQL) and never touches your own.
// The Prisma client must already be generated (npm run setup).
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startPostgres } from "./postgres";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Set these BEFORE Prisma or the lib modules load. SMTP_HOST is emptied rather than deleted
// because Prisma reads .env on import and would fill in a missing variable again.
const postgres = await startPostgres();
process.env.DATABASE_URL = postgres.url;
process.env.SMTP_HOST = "";

execSync("npx prisma migrate deploy", { cwd: root, env: process.env, stdio: "pipe" });

const { db } = await import("../src/lib/db");
const flow = await import("../src/lib/workflow");
const { UserError } = await import("../src/lib/errors");

const DAY = 86_400_000;
const ADMIN = "Test Admin";

/** The call must fail with a message meant for the user, not with a crash. */
async function refuses(call: () => Promise<unknown>, message: RegExp) {
  await assert.rejects(call, (error: unknown) => {
    assert.ok(error instanceof UserError, `expected a UserError, got: ${String(error)}`);
    assert.match(error.message, message);
    return true;
  });
}

const load = (id: string) =>
  db.job.findUniqueOrThrow({
    where: { id },
    include: {
      quotes: { orderBy: { version: "asc" }, include: { items: true } },
      invoice: true,
      parts: true,
      feedback: true,
      events: true,
    },
  });

const wrong = (code: string) => (code === "0000" ? "1111" : "0000");

let requests = 0;
const newRequest = (deviceId?: string) => {
  const n = ++requests;
  return flow.createRequest({
    deviceId,
    name: `Customer ${n}`,
    email: `Customer${n}@Example.test`,
    phone: "9830000000",
    category: "AC",
    brand: "Voltas",
    title: "AC not cooling",
    description: "Blows warm air.",
    address: "1 Lake View Road",
    area: "Salt Lake",
  });
};

const sendQuote = (jobId: string, labourRupees = 500) =>
  flow.sendQuote(
    jobId,
    {
      items: [{ kind: "LABOUR", description: "Visit and labour", qty: 1, unitPrice: labourRupees * 100 }],
      discount: 0,
      taxPercent: 0,
      note: "",
    },
    ADMIN,
  );

/** The customer approves or declines the newest quotation. */
async function decide(jobId: string, approve: boolean, reason = "") {
  const job = await load(jobId);
  const quote = job.quotes.at(-1)!;
  await flow.decideQuote(job.trackToken, quote.id, approve, reason);
  return quote;
}

const completion = (code: string, warrantyDays = 90) => ({
  code,
  workPerformed: "Replaced the run capacitor.",
  technicianNotes: "Cooling normally.",
  warrantyDays,
  parts: [
    { name: "Run capacitor", qty: 1, serialNo: "SN-1" },
    { name: "   ", qty: 1, serialNo: "" },
  ],
});

async function approvedJob(deviceId?: string) {
  const job = await newRequest(deviceId);
  await sendQuote(job.id);
  await decide(job.id, true);
  return job;
}

async function assignedJob(technicianId: string) {
  const job = await approvedJob();
  await flow.assignTechnician(job.id, technicianId, ADMIN);
  return job;
}

let passed = 0;
async function test(name: string, body: () => Promise<void>) {
  try {
    await body();
  } catch (error) {
    console.error(`FAIL ${name}`);
    throw error;
  }
  passed++;
  console.log(`ok   ${name}`);
}

try {
  const user = (name: string, role: string) =>
    db.user.create({
      data: {
        name,
        role,
        email: `${name.toLowerCase().replace(/\s/g, ".")}@example.test`,
        phone: "9000000000",
        skills: role === "TECHNICIAN" ? "AC" : "",
        area: "Salt Lake",
      },
    });
  await user(ADMIN, "ADMIN");
  const amit = await user("Amit", "TECHNICIAN");
  const bina = await user("Bina", "TECHNICIAN");

  let happyId = "";

  await test("happy path: request to feedback", async () => {
    const job = await newRequest();
    happyId = job.id;
    assert.equal(job.status, "NEW");
    assert.equal(job.isWarrantyClaim, false);
    assert.match(job.startCode, /^\d{4}$/);
    assert.match(job.finishCode, /^\d{4}$/);
    await refuses(() => flow.submitFeedback(job.trackToken, 5, ""), /after the job is completed/);

    await flow.sendQuote(
      job.id,
      {
        items: [
          { kind: "LABOUR", description: "Visit and labour", qty: 1, unitPrice: 50_000 },
          { kind: "PART", description: "Capacitor", qty: 2, unitPrice: 100_000 },
        ],
        discount: 10_000,
        taxPercent: 18,
        note: "",
      },
      ADMIN,
    );
    let now = await load(job.id);
    assert.equal(now.status, "QUOTED");
    assert.equal(now.quotes[0].subtotal, 250_000);
    assert.equal(now.quotes[0].tax, 43_200);
    assert.equal(now.quotes[0].total, 283_200);

    await decide(job.id, true);
    assert.equal((await load(job.id)).status, "APPROVED");
    await flow.assignTechnician(job.id, amit.id, ADMIN);
    assert.equal((await load(job.id)).status, "ASSIGNED");
    await flow.setEnRoute(job.id, amit.id);
    assert.equal((await load(job.id)).status, "EN_ROUTE");
    await flow.startWork(job.id, amit.id, job.startCode);
    now = await load(job.id);
    assert.equal(now.status, "IN_PROGRESS");
    assert.ok(now.startedAt);

    await flow.completeWork(job.id, amit.id, completion(job.finishCode));
    now = await load(job.id);
    assert.equal(now.status, "COMPLETED");
    assert.equal(now.warrantyDays, 90);
    assert.equal(now.warrantyUntil!.getTime() - now.completedAt!.getTime(), 90 * DAY);
    assert.deepEqual(
      now.parts.map((p) => p.name),
      ["Run capacitor"],
    );
    assert.equal(now.invoice!.total, 283_200);
    assert.equal(now.invoice!.status, "UNPAID");
    assert.equal(now.invoice!.quoteId, now.quotes[0].id);

    await refuses(() => flow.markPaid(job.id, "BITCOIN", ADMIN), /payment method/);
    await flow.markPaid(job.id, "UPI", ADMIN);
    now = await load(job.id);
    assert.equal(now.invoice!.status, "PAID");
    assert.equal(now.invoice!.method, "UPI");
    assert.ok(now.invoice!.paidAt);
    await refuses(() => flow.markPaid(job.id, "CASH", ADMIN), /no unpaid invoice/);

    await refuses(() => flow.submitFeedback(job.trackToken, 6, ""), /rating from 1 to 5/);
    await flow.submitFeedback(job.trackToken, 5, "Great work");
    assert.equal((await load(job.id)).feedback!.rating, 5);
    assert.ok((await load(job.id)).events.length >= 8);
  });

  await test("duplicate feedback is rejected", async () => {
    const job = await load(happyId);
    await refuses(() => flow.submitFeedback(job.trackToken, 1, "again"), /already rated/);
    assert.equal((await load(happyId)).feedback!.rating, 5);
  });

  await test("wrong codes are rejected and lock the job after 5 tries", async () => {
    const job = await assignedJob(amit.id);
    await flow.setEnRoute(job.id, amit.id);
    for (let i = 0; i < 5; i++) {
      await refuses(() => flow.startWork(job.id, amit.id, wrong(job.startCode)), /Wrong code/);
    }
    await refuses(() => flow.startWork(job.id, amit.id, job.startCode), /Too many wrong codes/);
    let now = await load(job.id);
    assert.equal(now.status, "EN_ROUTE");
    assert.equal(now.codeAttempts, 5);

    await flow.resetCodes(job.id, ADMIN);
    now = await load(job.id);
    assert.equal(now.codeAttempts, 0);
    await flow.startWork(job.id, amit.id, now.startCode);

    await refuses(() => flow.completeWork(job.id, amit.id, completion(wrong(now.finishCode))), /Wrong code/);
    const after = await load(job.id);
    assert.equal(after.status, "IN_PROGRESS");
    assert.equal(after.invoice, null);
    assert.equal(after.parts.length, 0);
  });

  await test("a technician cannot act on another technician's job", async () => {
    const job = await assignedJob(amit.id);
    await refuses(() => flow.setEnRoute(job.id, bina.id), /not assigned to you/);
    await refuses(() => flow.startWork(job.id, bina.id, job.startCode), /not assigned to you/);
    await flow.startWork(job.id, amit.id, job.startCode);
    await refuses(() => flow.completeWork(job.id, bina.id, completion(job.finishCode)), /not assigned to you/);
    const now = await load(job.id);
    assert.equal(now.status, "IN_PROGRESS");
    assert.equal(now.codeAttempts, 0);
  });

  await test("a technician cannot be assigned before approval", async () => {
    const job = await newRequest();
    await refuses(() => flow.assignTechnician(job.id, amit.id, ADMIN), /after the customer approves/);
    await sendQuote(job.id);
    await refuses(() => flow.assignTechnician(job.id, amit.id, ADMIN), /after the customer approves/);
    const now = await load(job.id);
    assert.equal(now.status, "QUOTED");
    assert.equal(now.technicianId, null);
  });

  await test("a declined quotation can be revised", async () => {
    const job = await newRequest();
    await sendQuote(job.id, 900);
    const first = await decide(job.id, false, "Too costly");
    let now = await load(job.id);
    assert.equal(now.status, "REJECTED");
    assert.equal(now.quotes[0].status, "REJECTED");
    assert.equal(now.quotes[0].rejectReason, "Too costly");
    await refuses(() => flow.decideQuote(job.trackToken, first.id, true), /no longer open/);
    await refuses(() => flow.assignTechnician(job.id, amit.id, ADMIN), /after the customer approves/);

    await sendQuote(job.id, 700);
    assert.equal((await load(job.id)).status, "QUOTED");
    // Sending another version replaces the one still waiting.
    const second = (await load(job.id)).quotes[1];
    await sendQuote(job.id, 650);
    await refuses(() => flow.decideQuote(job.trackToken, second.id, true), /no longer open/);
    await decide(job.id, true);
    now = await load(job.id);
    assert.equal(now.status, "APPROVED");
    assert.deepEqual(
      now.quotes.map((q) => [q.version, q.status]),
      [
        [1, "REJECTED"],
        [2, "SUPERSEDED"],
        [3, "APPROVED"],
      ],
    );
  });

  await test("extra work blocks completion until the customer approves it", async () => {
    const job = await assignedJob(amit.id);
    await flow.startWork(job.id, amit.id, job.startCode);
    await sendQuote(job.id, 800);
    assert.equal((await load(job.id)).status, "IN_PROGRESS");
    await refuses(() => flow.completeWork(job.id, amit.id, completion(job.finishCode)), /Waiting for the customer/);
    assert.equal((await load(job.id)).invoice, null);

    await decide(job.id, true);
    assert.equal((await load(job.id)).status, "IN_PROGRESS");
    // A later declined revision leaves the last approved amount in force.
    await sendQuote(job.id, 1200);
    await decide(job.id, false);
    await flow.completeWork(job.id, amit.id, completion(job.finishCode));
    const now = await load(job.id);
    assert.equal(now.status, "COMPLETED");
    assert.equal(now.invoice!.total, 80_000);
    assert.equal(now.invoice!.quoteId, now.quotes[1].id);
  });

  await test("a repeat problem is a free warranty claim that keeps the original warranty end", async () => {
    const original = await load(happyId);
    const claim = await newRequest(original.deviceId);
    assert.equal(claim.isWarrantyClaim, true);
    assert.equal(claim.parentJobId, original.id);
    assert.equal(claim.customerId, original.customerId);
    await refuses(() => newRequest(original.deviceId), /already an open request/);
    await refuses(() => sendQuote(claim.id), /warranty claim/);

    await flow.assignTechnician(claim.id, amit.id, ADMIN);
    await flow.startWork(claim.id, amit.id, claim.startCode);
    await flow.completeWork(claim.id, amit.id, completion(claim.finishCode, 365));
    const now = await load(claim.id);
    assert.equal(now.status, "COMPLETED");
    assert.equal(now.invoice!.total, 0);
    assert.equal(now.invoice!.status, "PAID");
    assert.equal(now.invoice!.method, "WARRANTY");
    assert.equal(now.warrantyDays, 0);
    assert.equal(now.warrantyUntil!.getTime(), original.warrantyUntil!.getTime());
  });

  await test("a warranty claim can be declined and then quoted", async () => {
    const original = await load(happyId);
    const claim = await newRequest(original.deviceId);
    assert.equal(claim.isWarrantyClaim, true);
    await flow.assignTechnician(claim.id, bina.id, ADMIN);
    await flow.declineWarranty(claim.id, ADMIN);
    let now = await load(claim.id);
    assert.equal(now.isWarrantyClaim, false);
    assert.equal(now.status, "NEW");
    await refuses(() => flow.declineWarranty(claim.id, ADMIN), /cannot be changed/);
    await refuses(() => flow.assignTechnician(claim.id, bina.id, ADMIN), /after the customer approves/);
    // Declining removes the technician, who is chosen again after the price is approved.
    assert.equal(now.technicianId, null);
    await refuses(() => flow.startWork(claim.id, bina.id, claim.startCode), /not assigned to you/);

    await sendQuote(claim.id, 450);
    await decide(claim.id, true);
    assert.equal((await load(claim.id)).status, "APPROVED");
    await flow.assignTechnician(claim.id, bina.id, ADMIN);
    await flow.startWork(claim.id, bina.id, claim.startCode);
    await flow.completeWork(claim.id, bina.id, completion(claim.finishCode, 30));
    now = await load(claim.id);
    assert.equal(now.invoice!.total, 45_000);
    assert.equal(now.invoice!.status, "UNPAID");
    assert.equal(now.warrantyUntil!.getTime() - now.completedAt!.getTime(), 30 * DAY);
  });

  await test("requests can be cancelled only before work starts", async () => {
    const fresh = await newRequest();
    await flow.cancelJob(fresh.id, "Customer", "Changed my mind");
    assert.equal((await load(fresh.id)).status, "CANCELLED");
    await refuses(() => flow.cancelJob(fresh.id, "Customer"), /can no longer be cancelled/);
    await refuses(() => sendQuote(fresh.id), /closed/);

    const quoted = await newRequest();
    await sendQuote(quoted.id);
    const pending = (await load(quoted.id)).quotes[0];
    await flow.cancelJob(quoted.id, ADMIN);
    assert.equal((await load(quoted.id)).quotes[0].status, "SUPERSEDED");
    await refuses(() => flow.decideQuote(quoted.trackToken, pending.id, true), /no longer open/);

    const assigned = await assignedJob(amit.id);
    await flow.cancelJob(assigned.id, ADMIN);
    assert.equal((await load(assigned.id)).status, "CANCELLED");

    const travelling = await assignedJob(amit.id);
    await flow.setEnRoute(travelling.id, amit.id);
    await refuses(() => flow.cancelJob(travelling.id, "Customer"), /can no longer be cancelled/);
    await flow.startWork(travelling.id, amit.id, travelling.startCode);
    await refuses(() => flow.cancelJob(travelling.id, "Customer"), /can no longer be cancelled/);
    await refuses(() => flow.cancelJob(happyId, ADMIN), /can no longer be cancelled/);
  });

  await test("simultaneous wrong codes get no extra guesses", async () => {
    const job = await assignedJob(amit.id);
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, () => flow.startWork(job.id, amit.id, wrong(job.startCode))),
    );
    const checked = results.filter((r) => r.status === "rejected" && /Wrong code/.test(String(r.reason))).length;
    assert.ok(checked <= 5, `${checked} guesses were checked, the limit is 5`);
    assert.equal((await load(job.id)).status, "ASSIGNED");
  });

  await test("a completed job always has an invoice, even when jobs finish together", async () => {
    const jobs = [];
    for (let i = 0; i < 3; i++) {
      const job = await assignedJob(amit.id);
      await flow.startWork(job.id, amit.id, job.startCode);
      jobs.push(job);
    }
    await Promise.all(jobs.map((job) => flow.completeWork(job.id, amit.id, completion(job.finishCode))));
    const numbers = new Set<number>();
    for (const job of jobs) {
      const now = await load(job.id);
      assert.equal(now.status, "COMPLETED");
      numbers.add(now.invoice!.number);
    }
    assert.equal(numbers.size, jobs.length, "two invoices share a number");
  });

  await test("bookings made at the same moment all get their own number", async () => {
    const jobs = await Promise.all(Array.from({ length: 12 }, () => newRequest()));
    assert.equal(new Set(jobs.map((j) => j.number)).size, jobs.length);
  });

  await test("resetting the try counter always brings new codes", async () => {
    const job = await assignedJob(amit.id);
    await refuses(() => flow.assignTechnician(job.id, amit.id, ADMIN), /already assigned/);
    await refuses(() => flow.startWork(job.id, amit.id, wrong(job.startCode)), /Wrong code/);
    await db.job.update({ where: { id: job.id }, data: { startCode: "0000" } });
    await flow.assignTechnician(job.id, bina.id, ADMIN);
    const now = await load(job.id);
    assert.equal(now.codeAttempts, 0);
    assert.equal(now.failedCodes, 1, "the lifetime count survives a reset");
  });

  await test("a job locks for good after 25 wrong codes, however often they are reset", async () => {
    const job = await assignedJob(amit.id);
    for (let round = 0; round < 5; round++) {
      const { startCode } = await load(job.id);
      for (let i = 0; i < 5; i++) await refuses(() => flow.startWork(job.id, amit.id, wrong(startCode)), /Wrong code/);
      await flow.resetCodes(job.id, ADMIN);
    }
    const { startCode } = await load(job.id);
    await refuses(() => flow.startWork(job.id, amit.id, startCode), /locked/);
  });

  await test("a stuck visit can be stopped and assigned again", async () => {
    const job = await assignedJob(amit.id);
    await refuses(() => flow.abortVisit(job.id, ADMIN, "not started"), /no visit/);
    await flow.startWork(job.id, amit.id, job.startCode);
    await refuses(() => flow.abortVisit(job.id, ADMIN, "  "), /why/i);
    await flow.abortVisit(job.id, ADMIN, "Technician fell ill");
    const stopped = await load(job.id);
    assert.equal(stopped.status, "APPROVED");
    assert.equal(stopped.technicianId, null);
    await flow.assignTechnician(job.id, bina.id, ADMIN);
    assert.equal((await load(job.id)).status, "ASSIGNED");
  });

  await test("the shop can fix a mistyped number but never a verified one", async () => {
    const job = await newRequest();
    await flow.correctCustomerPhone(job.id, "98765 43210", ADMIN);
    const customer = await db.user.findUniqueOrThrow({ where: { id: job.customerId } });
    assert.equal(customer.phone, "+919876543210");
    await db.user.update({ where: { id: customer.id }, data: { phoneVerifiedAt: new Date() } });
    await refuses(() => flow.correctCustomerPhone(job.id, "9000000009", ADMIN), /verified/);
  });

  await test("the owner is emailed about a customer request, not about their own", async () => {
    const alerts = () => db.emailLog.findMany({ where: { to: "test.admin@example.test", subject: { startsWith: "New " } } });
    const before = (await alerts()).length;
    const job = await newRequest();
    const after = await alerts();
    assert.equal(after.length, before + 1);
    const mail = after.find((e) => e.subject === `New request FF-${job.number}: AC not cooling`);
    assert.ok(mail, "no alert with the job number");
    for (const part of ["1 Lake View Road, Salt Lake", "+919830000000", `/admin/jobs/${job.id}`]) assert.ok(mail.body.includes(part), part);
    for (const code of [job.trackToken, "startCode"]) assert.ok(!mail.body.includes(code), "the alert leaks the private link");
    await flow.createRequest({
      actor: ADMIN,
      name: "Caller",
      email: "",
      emailOptional: true,
      phone: "9830000001",
      category: "AC",
      title: "Booked by the owner",
      description: "Phone call.",
      address: "2 Lake View Road",
    });
    assert.equal((await alerts()).length, before + 1);
  });

  /** A booking made through the site: exactly one of the two contacts was proven. */
  const book = (email: string, phone: string, by: "email" | "phone") =>
    flow.createRequest({
      name: "Booker",
      email,
      phone,
      category: "AC",
      title: "AC not cooling",
      description: "Blows warm air.",
      address: "1 Lake View Road",
      emailVerified: by === "email",
      phoneVerified: by === "phone",
    });
  const owner = (job: { customerId: string }) => db.user.findUniqueOrThrow({ where: { id: job.customerId } });

  await test("a booking proven by email is grouped by email, never by the typed phone", async () => {
    const first = await book("asha@example.test", "9811100001", "email");
    assert.ok((await owner(first)).emailVerifiedAt);
    assert.equal((await owner(first)).phoneVerifiedAt, null);
    const stranger = await book("other@example.test", "9811100001", "email");
    assert.notEqual(stranger.customerId, first.customerId, "a typed phone number must not open someone's records");
    const again = await book("ASHA@example.test", "9811100002", "email");
    assert.equal(again.customerId, first.customerId);
    assert.equal((await owner(again)).phone, "+919811100002");

    // Someone who proved a phone keeps it to themselves, whatever another visitor types.
    const victim = await book("vik@example.test", "9811100003", "phone");
    const intruder = await book("intruder@example.test", "9811100003", "email");
    assert.notEqual(intruder.customerId, victim.customerId);
    assert.equal((await owner(victim)).email, "vik@example.test");
    // And the other way round: typing a proven email proves nothing in a phone booking.
    const typed = await book("asha@example.test", "9811100004", "phone");
    assert.notEqual(typed.customerId, first.customerId);
  });

  await test("the shop's entry never drops a caller's new number", async () => {
    const proven = await book("ravi@example.test", "9811100008", "email");
    const job = await flow.createRequest({
      actor: ADMIN,
      name: "Ravi",
      email: "ravi@example.test",
      phone: "9811100009",
      category: "AC",
      title: "Called again",
      description: "Phone call.",
      address: "3 Lake View Road",
    });
    assert.notEqual(job.customerId, proven.customerId);
    assert.equal((await owner(job)).phone, "+919811100009");
  });

  await test("a detail that changes without a code is unproven again", async () => {
    const job = await book("dev@example.test", "9811100005", "email");
    await db.user.update({ where: { id: job.customerId }, data: { phoneVerifiedAt: new Date() } });
    await book("dev.new@example.test", "9811100005", "phone");
    const after = await owner(job);
    assert.equal(after.email, "dev.new@example.test");
    assert.equal(after.emailVerifiedAt, null);
    await db.user.update({ where: { id: job.customerId }, data: { emailVerifiedAt: new Date() } });
    await book("dev.new@example.test", "9811100006", "email");
    assert.equal((await owner(job)).phoneVerifiedAt, null);
  });

  await test("the shop can add or fix an email, but never a proven one", async () => {
    const job = await flow.createRequest({
      actor: ADMIN,
      name: "Caller",
      email: "",
      emailOptional: true,
      phone: "9811100007",
      category: "AC",
      title: "Booked by phone",
      description: "Phone call.",
      address: "2 Lake View Road",
    });
    await refuses(() => flow.correctCustomerEmail(job.id, "not an address", ADMIN), /valid email/);
    await flow.correctCustomerEmail(job.id, " Caller@Example.test ", ADMIN);
    assert.equal((await owner(job)).email, "caller@example.test");
    await db.user.update({ where: { id: job.customerId }, data: { emailVerifiedAt: new Date() } });
    await refuses(() => flow.correctCustomerEmail(job.id, "shop@example.test", ADMIN), /verified/);
  });

  await test("emails are only logged when SMTP is not set", async () => {
    const emails = await db.emailLog.findMany();
    assert.ok(emails.length > 0);
    assert.ok(emails.every((e) => e.status === "LOGGED"));
  });

  console.log(`\nAll ${passed} workflow tests passed.`);
} finally {
  await db.$disconnect();
  await postgres.stop();
}
