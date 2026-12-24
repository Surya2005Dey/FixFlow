// Tests of the phone verification core (src/lib/otp.ts, sms.ts, phone.ts).  Run: npm run test:otp
// Uses its own throwaway database (prisma/otp-test.db) and a local stand-in SMS gateway, so no
// real message is ever sent. The Prisma client must already be generated (npm run setup).
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const removeTestDb = () => {
  for (const suffix of ["", "-journal", "-wal", "-shm"]) {
    rmSync(path.join(root, "prisma", `otp-test.db${suffix}`), { force: true });
  }
};

// Set these BEFORE Prisma or the lib modules load. Variables are emptied rather than deleted
// because Prisma reads .env on import and would fill in a missing variable again.
process.env.DATABASE_URL = "file:./otp-test.db";
process.env.SESSION_SECRET = "otp-test-secret-not-used-anywhere-else";
process.env.TWILIO_ACCOUNT_SID = "";
process.env.SMS_WEBHOOK_URL = "";
process.env.SMS_WEBHOOK_TOKEN = "";
process.env.SMS_DEMO = "1";

// Stand-in SMS gateway. Every message it receives is kept in `inbox`.
const inbox: { to: string; text: string; authorization?: string }[] = [];
let gatewayStatus = 200;
const gateway = createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    if (gatewayStatus === 200) inbox.push({ ...JSON.parse(body), authorization: req.headers.authorization });
    res.writeHead(gatewayStatus).end();
  });
});
await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
const gatewayUrl = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}/sms`;

removeTestDb();
execSync("npx prisma db push --skip-generate", { cwd: root, env: process.env, stdio: "pipe" });

const { db } = await import("../src/lib/db");
const otp = await import("../src/lib/otp");
const { normalizePhone, samePhone, maskPhone } = await import("../src/lib/phone");
const { UserError } = await import("../src/lib/errors");

type Mode = { production?: boolean; gateway?: boolean };
/** sms.ts reads the environment on every call, so each test can choose its own setup. */
function mode({ production = false, gateway: withGateway = true }: Mode = {}) {
  (process.env as Record<string, string>).NODE_ENV = production ? "production" : "development";
  process.env.SMS_WEBHOOK_URL = withGateway ? gatewayUrl : "";
}

/** The call must fail with a message meant for the user, not with a crash. */
async function refuses(call: () => Promise<unknown>, message: RegExp) {
  await assert.rejects(call, (error: unknown) => {
    assert.ok(error instanceof UserError, `expected a UserError, got: ${String(error)}`);
    assert.match(error.message, message);
    return true;
  });
}

let counter = 0;
const newPhone = () => `+9198000${String(++counter).padStart(5, "0")}`;
const codeIn = (text: string) => /^(\d{6}) /.exec(text)![1];
const lastCode = (phone: string) => codeIn(inbox.filter((m) => m.to === phone).at(-1)!.text);
const wrong = (code: string) => (code === "000000" ? "111111" : "000000");
const issuedCodes: string[] = [];

async function send(phone: string) {
  await otp.requestCode(phone);
  const code = lastCode(normalizePhone(phone)!);
  issuedCodes.push(code);
  return code;
}

/** Moves every code of a number back in time, as if it had been requested earlier. */
async function age(phone: string, seconds: number) {
  for (const row of await db.phoneCode.findMany({ where: { phone } })) {
    await db.phoneCode.update({
      where: { id: row.id },
      data: {
        createdAt: new Date(row.createdAt.getTime() - seconds * 1000),
        expiresAt: new Date(row.expiresAt.getTime() - seconds * 1000),
      },
    });
  }
}

const reasons = (results: PromiseSettledResult<unknown>[]) =>
  results.flatMap((r) => (r.status === "rejected" ? [String((r.reason as Error).message)] : []));

let passed = 0;
const failures: string[] = [];
async function test(name: string, body: () => Promise<void>) {
  mode();
  gatewayStatus = 200;
  try {
    await body();
    passed++;
    console.log(`ok   ${name}`);
  } catch (error) {
    failures.push(name);
    console.error(`FAIL ${name}\n${(error as Error).stack ?? error}`);
  }
}

try {
  await test("normalizePhone accepts the usual ways of writing a number", async () => {
    for (const input of [
      "9830012345",
      "09830012345",
      "919830012345",
      "+919830012345",
      "+91 98300 12345",
      "98300-12345",
      "(98300) 12345",
      "98300.12345",
      "  9830012345  ",
    ]) {
      assert.equal(normalizePhone(input), "+919830012345", `input: "${input}"`);
    }
    assert.equal(normalizePhone("+44 20 7946 0958"), "+442079460958");
    assert.equal(normalizePhone("+12025550123"), "+12025550123");
  });

  await test("normalizePhone rejects what is not a phone number", async () => {
    for (const input of [
      "",
      "   ",
      "12345",
      "983001234", // 9 digits
      "98300123456", // 11 digits not starting with 0
      "449830012345", // 12 digits, not India, no "+"
      "+1234567", // too short
      "+1234567890123456", // too long
      "98300abcde",
      "9830012345;DROP",
      "98+30012345",
      "９８３００１２３４５", // full width digits
    ]) {
      assert.equal(normalizePhone(input), null, `input: "${input}"`);
    }
  });

  await test("samePhone and maskPhone", async () => {
    assert.equal(samePhone("098300 12345", "+919830012345"), true);
    assert.equal(samePhone("9830012345", "9830012346"), false);
    assert.equal(samePhone("", ""), false);
    assert.equal(samePhone("junk", "junk"), false);
    assert.equal(maskPhone("+919830012345"), "••••••2345");
  });

  await test("a code is sent to the normalised number and works exactly once", async () => {
    const phone = newPhone();
    const result = await otp.requestCode(phone.slice(3)); // typed without +91
    assert.equal(result.phone, phone);
    assert.equal(result.demoCode, undefined);
    assert.equal(inbox.at(-1)!.to, phone);
    const code = lastCode(phone);
    issuedCodes.push(code);
    assert.equal(await otp.confirmCode(phone.slice(3), ` ${code} `), phone);
    await refuses(() => otp.confirmCode(phone, code), /expired/);
  });

  await test("a wrong code is refused and the right one still works", async () => {
    const phone = newPhone();
    const code = await send(phone);
    await refuses(() => otp.confirmCode(phone, wrong(code)), /Wrong code/);
    await refuses(() => otp.confirmCode(phone, ""), /Wrong code/);
    assert.equal(await otp.confirmCode(phone, code), phone);
  });

  await test("a code for one number does not prove another", async () => {
    const [a, b] = [newPhone(), newPhone()];
    const code = await send(a);
    await refuses(() => otp.confirmCode(b, code), /expired/);
    await refuses(() => otp.confirmCode("junk", code), /valid mobile number/);
    await refuses(() => otp.requestCode("junk"), /valid mobile number/);
  });

  await test("five wrong tries lock the code, even for the right one", async () => {
    const phone = newPhone();
    const code = await send(phone);
    for (let i = 0; i < otp.MAX_TRIES; i++) await refuses(() => otp.confirmCode(phone, wrong(code)), /Wrong code/);
    await refuses(() => otp.confirmCode(phone, code), /Too many wrong tries/);
    // A new code starts afresh.
    await age(phone, otp.RESEND_SECONDS + 1);
    const next = await send(phone);
    assert.equal(await otp.confirmCode(phone, next), phone);
  });

  await test("a code expires after five minutes", async () => {
    const phone = newPhone();
    const code = await send(phone);
    const row = await db.phoneCode.findFirstOrThrow({ where: { phone } });
    const life = row.expiresAt.getTime() - row.createdAt.getTime();
    assert.ok(Math.abs(life - otp.CODE_MINUTES * 60_000) < 2000, `code lives ${life} ms`);
    await age(phone, otp.CODE_MINUTES * 60 + 1);
    await refuses(() => otp.confirmCode(phone, code), /expired/);
  });

  await test("a second code within 30 seconds is refused", async () => {
    const phone = newPhone();
    const code = await send(phone);
    const sentBefore = inbox.length;
    await refuses(() => otp.requestCode(phone), /just sent/);
    await refuses(() => otp.requestCode(`0${phone.slice(3)}`), /just sent/);
    assert.equal(inbox.length, sentBefore, "no SMS may go out");
    await age(phone, otp.RESEND_SECONDS - 5);
    await refuses(() => otp.requestCode(phone), /just sent/);
    // The refused requests did not cancel the first code.
    assert.equal(await otp.confirmCode(phone, code), phone);
    await age(phone, 6);
    await send(phone);
  });

  await test("at most five codes per number per hour", async () => {
    const phone = newPhone();
    for (let i = 0; i < otp.MAX_PER_HOUR; i++) {
      await send(phone);
      await age(phone, otp.RESEND_SECONDS + 1);
    }
    const sentBefore = inbox.length;
    await refuses(() => otp.requestCode(phone), /Too many codes/);
    assert.equal(inbox.length, sentBefore);
    await age(phone, 3600);
    await send(phone);
  });

  await test("asking again replaces only your own earlier code", async () => {
    mode();
    const phone = newPhone();
    const mine = await otp.requestCode(phone);
    const myCode = inbox.at(-1)!.text.match(/\d{6}/)![0];
    issuedCodes.push(myCode);
    await age(phone, otp.RESEND_SECONDS + 1);
    await otp.requestCode(phone); // somebody else: no `replaces`
    assert.equal(await otp.confirmCode(phone, myCode, mine.id), phone);

    await age(phone, otp.RESEND_SECONDS + 1);
    const first = await otp.requestCode(phone);
    const firstCode = inbox.at(-1)!.text.match(/\d{6}/)![0];
    await age(phone, otp.RESEND_SECONDS + 1);
    await otp.requestCode(phone, { replaces: first.id });
    await refuses(() => otp.confirmCode(phone, firstCode, first.id), /expired/);
  });

  await test("a stranger cannot use up the tries of your code", async () => {
    mode();
    const phone = newPhone();
    const mine = await otp.requestCode(phone);
    const code = inbox.at(-1)!.text.match(/\d{6}/)![0];
    issuedCodes.push(code);
    for (let i = 0; i < otp.MAX_TRIES + 2; i++)
      await refuses(() => otp.confirmCode(phone, "000000", "none"), /expired/);
    assert.equal(await otp.confirmCode(phone, code, mine.id), phone);
  });

  await test("the tracking page has its own budget for a number", async () => {
    mode();
    const phone = newPhone();
    for (let i = 0; i < otp.MAX_PER_HOUR; i++) {
      await otp.requestCode(phone);
      await age(phone, otp.RESEND_SECONDS + 1);
    }
    await refuses(() => otp.requestCode(phone), /Too many codes/);
    await otp.requestCode(phone, { source: "link" });
  });

  await test("numbers from other countries get no SMS", async () => {
    mode();
    const before = inbox.length;
    await refuses(() => otp.requestCode("+447700900123"), /country/);
    assert.equal(inbox.length, before);
  });
  await test("parallel wrong guesses get no extra tries", async () => {
    const phone = newPhone();
    const code = await send(phone);
    const results = await Promise.allSettled(Array.from({ length: 25 }, () => otp.confirmCode(phone, wrong(code))));
    const checked = reasons(results).filter((m) => /Wrong code/.test(m)).length;
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 0);
    assert.equal(checked, otp.MAX_TRIES, `${checked} guesses were checked, the limit is ${otp.MAX_TRIES}`);
    assert.equal((await db.phoneCode.findFirstOrThrow({ where: { phone } })).attempts, otp.MAX_TRIES);
    await refuses(() => otp.confirmCode(phone, code), /Too many wrong tries/);
  });

  await test("parallel use of the right code succeeds once", async () => {
    const phone = newPhone();
    const code = await send(phone);
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => otp.confirmCode(phone, code)));
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  });

  await test("parallel requests send one SMS", async () => {
    const phone = newPhone();
    const sentBefore = inbox.length;
    const spellings = [phone, phone.slice(3), `0${phone.slice(3)}`, phone.slice(1)];
    const results = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => otp.requestCode(spellings[i % 4])));
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    assert.ok(reasons(results).every((m) => /just sent/.test(m)));
    assert.equal(inbox.length, sentBefore + 1);
    assert.equal(await db.phoneCode.count({ where: { phone } }), 1);
    issuedCodes.push(lastCode(phone));
  });

  await test("production without an SMS gateway refuses and creates no code", async () => {
    mode({ production: true, gateway: false });
    const phone = newPhone();
    const [sentBefore, logged] = [inbox.length, await db.emailLog.count()];
    await refuses(() => otp.requestCode(phone), /not set up/);
    assert.equal(await db.phoneCode.count({ where: { phone } }), 0);
    assert.equal(await db.emailLog.count(), logged);
    assert.equal(inbox.length, sentBefore);
  });

  await test("the code is returned to the screen only in development without a gateway", async () => {
    mode({ gateway: false });
    const demo = newPhone();
    const sentBefore = inbox.length;
    const shown = await otp.requestCode(demo);
    assert.match(shown.demoCode ?? "", /^\d{6}$/);
    issuedCodes.push(shown.demoCode!);
    assert.equal(inbox.length, sentBefore);
    assert.equal(await otp.confirmCode(demo, shown.demoCode!), demo);

    for (const production of [false, true]) {
      mode({ production, gateway: true });
      const result = await otp.requestCode(newPhone());
      assert.equal(result.demoCode, undefined, `production=${production}`);
      issuedCodes.push(lastCode(result.phone));
    }
  });

  await test("the gateway token is sent when one is set", async () => {
    process.env.SMS_WEBHOOK_TOKEN = "test-gateway-token";
    try {
      await send(newPhone());
      assert.equal(inbox.at(-1)!.authorization, "Bearer test-gateway-token");
    } finally {
      process.env.SMS_WEBHOOK_TOKEN = "";
process.env.SMS_DEMO = "1";
    }
  });

  await test("a failing gateway is reported and leaves no usable code", async () => {
    const phone = newPhone();
    gatewayStatus = 500;
    const silenced = console.error;
    console.error = () => {};
    try {
      await refuses(() => otp.requestCode(phone), /could not send/);
    } finally {
      console.error = silenced;
    }
    const row = await db.phoneCode.findFirstOrThrow({ where: { phone } });
    assert.ok(row.consumedAt, "the unsent code must be unusable");
    assert.equal((await db.emailLog.findFirstOrThrow({ where: { to: phone } })).status, "FAILED");
  });

  await test("neither the outbox nor the database holds code text", async () => {
    const log = await db.emailLog.findMany();
    const rows = await db.phoneCode.findMany();
    assert.ok(log.length > 10 && rows.length > 10 && issuedCodes.length > 10);
    const messages = log.map((e) => `${e.subject}\n${e.body}`).join("\n");
    assert.doesNotMatch(messages, /\d{6}/, "the outbox must not contain any six digit number");
    for (const row of rows) {
      assert.match(row.codeHash, /^[0-9a-f]{64}$/);
      assert.ok(!issuedCodes.includes(row.codeHash));
    }
  });

  await test("all numbers together are capped per hour", async () => {
    await db.phoneCode.deleteMany();
    await db.phoneCode.createMany({
      data: Array.from({ length: 300 }, (_, i) => ({
        phone: `+9170000${String(i).padStart(5, "0")}`,
        codeHash: "0".repeat(64),
        expiresAt: new Date(),
      })),
    });
    await refuses(() => otp.requestCode(newPhone()), /busy/);
  });
} finally {
  await db.$disconnect();
  gateway.close();
  removeTestDb();
}

if (failures.length) {
  console.error(`\n${failures.length} phone verification test(s) failed, ${passed} passed.`);
  process.exitCode = 1;
} else {
  console.log(`\nAll ${passed} phone verification tests passed.`);
}
