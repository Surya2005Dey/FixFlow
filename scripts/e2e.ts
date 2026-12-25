// Browser end-to-end tests.  Run: npm run test:e2e
//
// Builds the app, starts it in PRODUCTION mode on port 3013 with its own throwaway PostgreSQL
// and drives the installed Microsoft Edge. SMS codes are read from a local stand-in gateway. The
// database and the files uploaded by the run are deleted at the end; dev.db is never touched.
// The last scenario restarts the server with other settings (no SMS gateway, TRUST_PROXY=1).
//
// E2E_SKIP_BUILD=1 reuses the last production build.
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { createServer as createTcpServer, type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import type { PrismaClient } from "@prisma/client";
import { chromium, type Browser, type BrowserContext, type BrowserContextOptions, type Page } from "playwright-core";
import { startFakeSmtp } from "./fake-smtp";
import { startPostgres } from "./postgres";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 3013;
const BASE = `http://localhost:${PORT}`;
let postgres: Awaited<ReturnType<typeof startPostgres>> | undefined;
const artifacts = path.join(os.tmpdir(), `fixflow-e2e-${process.pid}`);

// The demo password of prisma/seed.ts, and a replacement set by the password test.
const PASSWORD = "demo1234";
const NEW_PASSWORD = "e2e-changed-pass-1";

const CUSTOMER = {
  name: "Kavya Nair",
  email: "kavya.e2e@example.test",
  typed: "91234 56780",
  phone: "+919123456780",
  address: "42 Test Lane",
};
const CALLER = { name: "Ravi Caller", typed: "9123456791", phone: "+919123456791" };
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const photo = (name: string) => ({ name, mimeType: "image/png", buffer: PNG });
// Far above the 200 KB limit of ordinary requests. Bytes after the end of a PNG are ignored.
const BIG = 5 * 1024 * 1024;
const bigPhoto = (name: string) => ({ name, mimeType: "image/png", buffer: Buffer.concat([PNG, Buffer.alloc(BIG - PNG.length)]) });
const SMALL_BODY = 200 * 1024; // the same number as in server.mjs

// ---------- results ----------

let passed = 0;
const failures: string[] = [];
const problems: string[] = []; // page errors and 5xx responses, from anywhere in the run
const consoleErrors = new Set<string>();
const openPages = new Map<Page, string>();
const ignoredPages = new WeakSet<Page>();
let current = "setup";

class Reported extends Error {}

async function shoot(label: string) {
  mkdirSync(artifacts, { recursive: true });
  for (const [page, who] of openPages) {
    if (page.isClosed()) continue;
    const file = `${label}-${who}`.replace(/[^\w-]+/g, "_").slice(0, 120);
    await page.screenshot({ path: path.join(artifacts, `${file}.png`), fullPage: true }).catch(() => {});
  }
}

/** A step the following steps depend on: a failure ends the scenario. */
async function step(name: string, body: () => Promise<void>) {
  current = name;
  try {
    await body();
    passed++;
    console.log(`ok   ${name}`);
  } catch (error) {
    const message = (error as Error).message.split("\n").slice(0, 12).join("\n     ");
    console.error(`FAIL ${name}\n     ${message}`);
    failures.push(`${name}: ${message.split("\n")[0]}`);
    await shoot(name);
    throw new Reported(name);
  }
}

/** A check nothing else depends on: a failure is recorded and the scenario goes on. */
async function check(name: string, body: () => Promise<void>) {
  await step(name, body).catch((e) => {
    if (!(e instanceof Reported)) throw e;
  });
}

async function scenario(title: string, needs: unknown, body: () => Promise<void>) {
  console.log(`\n# ${title}`);
  if (!needs) {
    console.log("skip (an earlier scenario did not get far enough)");
    failures.push(`${title}: skipped because an earlier scenario failed`);
    return;
  }
  try {
    await body();
  } catch (error) {
    if (error instanceof Reported) return;
    failures.push(`${title}: ${(error as Error).message}`);
    console.error(error);
  }
}

// ---------- waiting ----------

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(condition: () => unknown, what: string, timeout = 15_000) {
  const end = Date.now() + timeout;
  let last = "";
  for (;;) {
    try {
      if (await condition()) return;
    } catch (e) {
      last = ` (last error: ${(e as Error).message.split("\n")[0]})`;
    }
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}${last}`);
    await sleep(100);
  }
}

// ---------- the stand-in SMS gateway ----------

const sms: { to: string; code: string; at: number }[] = [];
const gateway = createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    const { to, text } = JSON.parse(body) as { to: string; text: string };
    sms.push({ to, code: /^(\d{6}) /.exec(text)?.[1] ?? "", at: Date.now() });
    res.writeHead(200).end();
  });
});

async function codeSentTo(phone: string, from: number) {
  await until(() => sms.slice(from).some((m) => m.to === phone), `an SMS to ${phone}`);
  return sms.slice(from).find((m) => m.to === phone)!.code;
}

/** The server refuses a second code for a number within 30 seconds. */
async function cooledDown(phone: string) {
  const last = sms.findLast((m) => m.to === phone);
  const wait = last ? last.at + 31_000 - Date.now() : 0;
  if (wait <= 0) return;
  console.log(`     (waiting ${Math.ceil(wait / 1000)} s for the SMS resend cooldown)`);
  await sleep(wait);
}

// ---------- browser helpers ----------

type Actor = {
  context: BrowserContext;
  page: Page;
  /** Live update handshakes seen: "watch" on customer pages, "ready" on staff pages. */
  signals: { watch: number; ready: number };
};

let browser: Browser;

async function actor(who: string, options: BrowserContextOptions = {}): Promise<Actor> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, ...options });
  context.setDefaultTimeout(15_000);
  context.setDefaultNavigationTimeout(30_000);
  const signals = { watch: 0, ready: 0 };
  context.on("page", (page) => {
    openPages.set(page, who);
    const note = (text: string) => {
      if (!ignoredPages.has(page)) problems.push(`[${current}] ${who} ${text}`);
    };
    page.on("pageerror", (e) => note(`uncaught error on ${page.url()}: ${e.message}`));
    page.on("response", (r) => {
      if (r.status() >= 500) note(`got ${r.status()} from ${r.request().method()} ${r.url()}`);
    });
    page.on("console", (m) => {
      if (m.type() === "error" && !ignoredPages.has(page)) consoleErrors.add(`${who}: ${m.text().slice(0, 200)} ${m.location().url}`);
    });
    // Live updates: each look at the fingerprint. "watch" is a customer page, "ready" is any page.
    page.on("response", (r) => {
      const url = new URL(r.url());
      if (url.pathname !== "/api/live" || !r.ok()) return;
      signals.ready++;
      if (url.searchParams.has("t")) signals.watch++;
    });
  });
  return { context, page: await context.newPage(), signals };
}

/** Waits until React has taken over the forms, so typed values and clicks are not lost. */
async function hydrated(page: Page) {
  await page.waitForFunction(() =>
    [...document.querySelectorAll('main, main form, main input:not([type="hidden"]), main button')].every((el) =>
      Object.keys(el).some((k) => k.startsWith("__reactFiber")),
    ),
  );
}

async function visit(page: Page, url: string) {
  const res = await page.goto(url.startsWith("http") ? url : BASE + url);
  await hydrated(page);
  return res;
}

/** Opens a page and waits until it is listening for live updates. */
async function visitLive(who: Actor, url: string, kind: "watch" | "ready") {
  const before = who.signals[kind];
  await visit(who.page, url);
  await until(() => who.signals[kind] > before, `the live update connection on ${url}`);
}

const pathOf = (page: Page) => new URL(page.url()).pathname;
const bodyText = (page: Page) => page.locator("main").innerText();

async function sees(page: Page, text: string | RegExp) {
  await page.locator("main").getByText(text).first().waitFor();
}

async function alertSays(page: Page, text: RegExp) {
  await page.locator('main [role="alert"]', { hasText: text }).first().waitFor();
}

/** The first badge in the page body is the job status. */
async function statusIs(page: Page, label: string) {
  const badge = page.locator("main .badge").first();
  await until(async () => (await badge.textContent()) === label, `status "${label}" on ${page.url()}`);
}

const gone = async (page: Page, testId: string) =>
  assert.equal(await page.getByTestId(testId).count(), 0, `${testId} must not be on the page`);

/** Set before a change made elsewhere; if it survives, the page updated without a reload. */
const mark = (page: Page) => page.evaluate(() => void ((window as { e2eMark?: boolean }).e2eMark = true));
const notReloaded = async (page: Page) =>
  assert.equal(
    await page.evaluate(() => !!(window as { e2eMark?: boolean }).e2eMark),
    true,
    "the page was reloaded instead of updating live",
  );

/** Everything the server sends for a page: the HTML and the data payload used by client navigation. */
async function served(who: Actor, url: string) {
  const out: string[] = [];
  for (const headers of [undefined, { RSC: "1" }]) {
    const res = await who.context.request.get(url.startsWith("http") ? url : BASE + url, { headers });
    assert.ok(res.status() < 500, `${res.status()} from ${url}`);
    out.push(await res.text());
  }
  return out.join("\n");
}

const hasValue = (source: string, value: string) => new RegExp(`[>"]${value}[<"]`).test(source);

async function noOverflow(page: Page) {
  const found = await page.evaluate(() => {
    document.querySelectorAll("details").forEach((d) => (d.open = true));
    const width = window.screen.width < window.innerWidth ? window.screen.width : window.innerWidth;
    const scroll = document.documentElement.scrollWidth;
    const culprits = [...document.querySelectorAll("body *")]
      .filter((el) => el.getBoundingClientRect().right > width + 1 && !el.closest(".overflow-x-auto"))
      .slice(0, 4)
      .map((el) => `<${el.tagName.toLowerCase()} class="${el.getAttribute("class")}"> ${el.textContent?.slice(0, 40)}`);
    return { width, scroll, culprits };
  });
  assert.ok(
    found.scroll <= found.width + 1,
    `horizontal overflow on ${pathOf(page)}: ${found.scroll}px wide on a ${found.width}px screen\n${found.culprits.join("\n")}`,
  );
}

async function signIn(who: Actor, email: string, password = PASSWORD) {
  await visit(who.page, "/login");
  await who.page.locator('main input[name="email"]').fill(email);
  await who.page.locator('main input[name="password"]').fill(password);
  await who.page.locator("main").getByRole("button", { name: "Sign in" }).click();
}

/** Sends a code from the verification box, reads it from the gateway and confirms it. */
async function verifyPhone(page: Page, phone: string, typed?: string) {
  const box = page.getByTestId("phone-verify");
  if (typed) await box.locator('input[type="tel"]').fill(typed);
  const from = sms.length;
  await box.getByTestId("send-code").getByRole("button").click();
  const code = await codeSentTo(phone, from);
  await box.locator('input[name="code"]').fill(code);
  await box.getByRole("button", { name: "Verify" }).click();
}

/** The text drawn in a PDF made by pdf-lib with the standard fonts. */
function pdfText(pdf: Buffer) {
  const lines: string[] = [];
  for (const [, stream] of pdf.toString("latin1").matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    let content: string;
    try {
      content = inflateSync(Buffer.from(stream, "latin1")).toString("latin1");
    } catch {
      continue;
    }
    for (const [, hex] of content.matchAll(/<([0-9A-Fa-f]+)>\s*Tj/g)) lines.push(Buffer.from(hex, "hex").toString("latin1"));
  }
  return lines.join(" ").replace(/\s+/g, " ");
}

async function pdf(who: Actor, url: string) {
  const res = await who.context.request.get(new URL(url, BASE).href);
  assert.equal(res.status(), 200, `GET ${url}`);
  assert.match(res.headers()["content-type"], /application\/pdf/);
  const bytes = await res.body();
  assert.equal(bytes.subarray(0, 4).toString(), "%PDF");
  return pdfText(bytes);
}

const statusOf = async (who: Actor, url: string) => (await who.context.request.get(new URL(url, BASE).href)).status();

// ---------- server actions, raw requests, the database ----------

type Action = { url: string; headers: Record<string, string>; body: Buffer };

const isAction = (r: { method(): string; headers(): Record<string, string> }) =>
  r.method() === "POST" && !!r.headers()["next-action"];

/** The headers worth sending again; cookies come from whoever replays it. */
const replayable = (headers: Record<string, string>) =>
  Object.fromEntries(Object.entries(headers).filter(([k]) => !/^(:|cookie$|content-length$|host$)/.test(k)));

/** Fills a form in a second tab and keeps the request its button would send, without sending it. */
async function capture(who: Actor, url: string, act: (page: Page) => Promise<void>): Promise<Action> {
  const copy = await who.context.newPage();
  ignoredPages.add(copy); // its request is cut off on purpose
  let captured: Action | undefined;
  await copy.route(`${BASE}/**`, async (route) => {
    const request = route.request();
    if (!isAction(request)) return route.continue();
    captured = { url: request.url(), headers: replayable(request.headers()), body: request.postDataBuffer()! };
    await route.abort();
  });
  await visit(copy, url);
  await act(copy);
  await until(() => captured, `the form request from ${url}`);
  await copy.close();
  return captured!;
}

async function replay(who: Actor, action: Action, headers: Record<string, string> = {}) {
  const res = await who.context.request.post(action.url, {
    headers: { ...action.headers, origin: BASE, ...headers },
    data: action.body,
    maxRedirects: 0,
  });
  assert.ok(res.status() < 500, `${res.status()} from a replayed form`);
  return res.text();
}

/**
 * POSTs straight to the server and returns the status. With `declared` only the headers are sent,
 * claiming a body of that size: a refusal has to come before any of it arrives.
 */
function post(
  url: string,
  { size = 0, declared, chunked = false, cookie = "" }: { size?: number; declared?: number; chunked?: boolean; cookie?: string },
) {
  return new Promise<number>((resolve, reject) => {
    const req = httpRequest(BASE + url, {
      method: "POST",
      headers: {
        "content-type": "text/plain",
        ...(cookie ? { cookie } : {}),
        ...(chunked ? { "transfer-encoding": "chunked" } : { "content-length": String(declared ?? size) }),
      },
    });
    const timer = setTimeout(() => req.destroy(new Error(`no answer to POST ${url}`)), 15_000);
    let answered = false;
    req.on("response", (res) => {
      answered = true;
      clearTimeout(timer);
      res.resume();
      resolve(res.statusCode!);
      if (declared !== undefined) req.destroy();
    });
    // A refused body may be cut off while it is still being written.
    req.on("error", (e) => {
      if (!answered) reject(e);
    });
    if (declared !== undefined) return req.flushHeaders();
    if (chunked) req.write("a".repeat(size));
    req.end(chunked ? undefined : "a".repeat(size));
  });
}

let database: PrismaClient | undefined;

/** The run's own database, for facts that no page shows (the visit codes, record counts). */
async function db() {
  if (!database) {
    process.env.DATABASE_URL = env.DATABASE_URL;
    const { PrismaClient } = await import("@prisma/client");
    database = new PrismaClient();
  }
  return database;
}

/** The upload arrived complete: the server must serve back every byte. */
async function servedWhole(who: Actor, name: string) {
  const image = who.page.locator(`main img[alt="${name}"]`);
  await until(() => image.evaluate((el) => (el as HTMLImageElement).naturalWidth > 0), `${name} to load`);
  const res = await who.context.request.get(new URL((await image.getAttribute("src"))!, BASE).href);
  assert.equal(res.status(), 200);
  assert.equal((await res.body()).length, BIG, `${name} was not stored whole`);
}

// ---------- setup and cleanup ----------

const env: NodeJS.ProcessEnv = {
  ...process.env,
  DATABASE_URL: "", // set once the throwaway database is running
  SESSION_SECRET: "fixflow-e2e-only-session-secret-0123456789",
  PORT: String(PORT),
  APP_URL: BASE,
  SHOP_NAME: "E2E Repair Shop",
  UPI_ID: "e2e-shop@upi",
  // Emptied, not removed: values in .env only fill variables that are missing. Nothing real is sent.
  SMTP_HOST: "",
  SMTP_USER: "",
  VERIFY_BY: "",
  TWILIO_ACCOUNT_SID: "",
  TWILIO_AUTH_TOKEN: "",
  TWILIO_FROM: "",
  SMS_WEBHOOK_TOKEN: "",
  SMS_DEMO: "",
  SMS_COUNTRY_CODES: "",
  TRUST_PROXY: "",
  HOST: "",
  BLOB_READ_WRITE_TOKEN: "",
  UPLOADS: "",
  VERCEL: "",
};
delete env.NODE_ENV;

const node = (args: string[]) => {
  try {
    execFileSync(process.execPath, args, { cwd: root, env, stdio: "pipe" });
  } catch (e) {
    const { stdout, stderr } = e as { stdout?: Buffer; stderr?: Buffer };
    throw new Error(`node ${args.join(" ")} failed:\n${stdout?.toString().slice(-3000)}\n${stderr?.toString().slice(-3000)}`);
  }
};

const portFree = () =>
  new Promise<boolean>((resolve) => {
    const probe = createTcpServer();
    probe.once("error", () => resolve(false));
    probe.listen(PORT, () => probe.close(() => resolve(true)));
  });

let server: ChildProcess | undefined;
const serverLog: string[] = [];

async function startServer(changes: NodeJS.ProcessEnv = {}) {
  const from = serverLog.length;
  server = spawn(process.execPath, ["server.mjs", "--prod"], {
    cwd: root,
    env: { ...env, ...changes },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const stream of [server.stdout!, server.stderr!]) stream.on("data", (d) => serverLog.push(String(d)));
  await until(
    () => {
      if (server!.exitCode !== null) throw new Error(serverLog.join(""));
      return serverLog.slice(from).join("").includes("FixFlow ready");
    },
    "the server to start",
    90_000,
  ).catch((e) => {
    throw new Error(`${(e as Error).message}\n${serverLog.join("")}`);
  });
}

async function stopServer() {
  if (!server || server.exitCode !== null) return;
  const exited = new Promise((r) => server!.once("exit", r));
  server.kill();
  await exited;
}

/** Starts a production server that must give up. PORT=0 so that a regression cannot take a real port. */
async function refusesToStart(secret: string) {
  const child = spawn(process.execPath, ["server.mjs", "--prod"], {
    cwd: root,
    env: { ...env, SESSION_SECRET: secret, PORT: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  for (const stream of [child.stdout!, child.stderr!]) stream.on("data", (d) => (output += d));
  const code = await new Promise<number | null>((resolve) => {
    const timer = setTimeout(() => child.kill(), 30_000);
    child.once("exit", (c) => {
      clearTimeout(timer);
      resolve(c);
    });
  });
  assert.ok(code !== null && code !== 0, `the server kept running with SESSION_SECRET "${secret}"`);
  assert.match(output, /Set SESSION_SECRET/);
  assert.ok(!output.includes("FixFlow ready"));
}

/** Deletes the files this run uploaded (listed in its own database), then the database. */
async function removeRunData() {
  if (!postgres) return;
  process.env.DATABASE_URL = env.DATABASE_URL;
  const { PrismaClient } = await import("@prisma/client");
  const client = new PrismaClient();
  try {
    for (const { fileName } of await client.attachment.findMany({ select: { fileName: true } })) {
      rmSync(path.join(root, "uploads", path.basename(fileName)), { force: true });
    }
  } catch (e) {
    console.error("Could not list the uploaded files:", (e as Error).message);
  } finally {
    await client.$disconnect();
  }
  await postgres.stop();
}

// ---------- the tests ----------

async function run() {
  const admin = await actor("admin");
  const customer = await actor("customer");
  const stranger = await actor("stranger"); // has the tracking link, not the phone
  const tech = await actor("technician", { viewport: { width: 375, height: 740 }, hasTouch: true });

  // What later scenarios need from the main journey.
  const made: { completed?: boolean; trackUrl?: string; adminJob?: string; techJob?: string; passport?: string; callerUrl?: string; callerJob?: string } = {};
  const title = "AC leaking and not cooling";

  await scenario("Main journey: booking to payment", true, async () => {
    await step("staff sign in (a wrong password is refused first)", async () => {
      await signIn(admin, "admin@fixflow.test", "not-the-password");
      await alertSays(admin.page, /Wrong email or password/);
      await signIn(admin, "admin@fixflow.test");
      await admin.page.waitForURL(`${BASE}/admin`);
      await signIn(tech, "amit@fixflow.test");
      await tech.page.waitForURL(`${BASE}/tech`);
      await visitLive(admin, "/admin", "ready");
      await mark(admin.page);
    });

    await step("booking needs a phone code; wrong code and early resend are refused", async () => {
      await visit(customer.page, "/request");
      await gone(customer.page, "booking-form");
      const box = customer.page.getByTestId("phone-verify");
      await box.locator('input[type="tel"]').fill(CUSTOMER.typed);
      const from = sms.length;
      await box.getByRole("button", { name: "Send code" }).click();
      const code = await codeSentTo(CUSTOMER.phone, from);
      await box.getByTestId("check-code").waitFor();
      await gone(customer.page, "demo-code");
      assert.ok(!(await customer.page.content()).includes(code), "production must never show the code");

      await box.locator('input[type="tel"]').fill(CUSTOMER.typed);
      await box.getByRole("button", { name: "Send a new code" }).click();
      await alertSays(customer.page, /just sent/);
      assert.equal(sms.length, from + 1, "no second SMS");

      await box.locator('input[name="code"]').fill(code === "000000" ? "111111" : "000000");
      await box.getByRole("button", { name: "Verify" }).click();
      await alertSays(customer.page, /Wrong code/);
      await box.locator('input[name="code"]').fill(code);
      await box.getByRole("button", { name: "Verify" }).click();
      await customer.page.getByTestId("booking-form").waitFor();
      await customer.page.getByTestId("verified-phone").getByText(CUSTOMER.phone).waitFor();
    });

    await step("customer books a repair with a photo", async () => {
      const form = customer.page.getByTestId("booking-form");
      await hydrated(customer.page);
      await form.locator('select[name="category"]').selectOption("AC");
      await form.locator('input[name="brand"]').fill("Voltas");
      await form.locator('input[name="model"]').fill("E2E-18");
      await form.locator('input[name="title"]').fill(title);
      await form.locator('textarea[name="description"]').fill("Water drips from the indoor unit and the air is warm.");
      await form.locator('input[type="file"]').setInputFiles(photo("problem.png"));
      await form.locator('textarea[name="address"]').fill(CUSTOMER.address);
      await form.locator('input[name="area"]').fill("Salt Lake");
      await form.locator('input[name="preferredTime"]').fill("Tomorrow after 4 pm");
      await form.locator('input[name="name"]').fill(CUSTOMER.name);
      await form.locator('input[name="email"]').fill(CUSTOMER.email);
      const before = customer.signals.watch;
      await form.getByRole("button", { name: "Send request" }).click();
      await customer.page.waitForURL(/\/t\/[\w-]{20,}$/);
      await statusIs(customer.page, "New request");
      await until(() => customer.signals.watch > before, "the customer page to listen for updates");
      made.trackUrl = customer.page.url();
      const image = customer.page.locator('main img[alt="problem.png"]');
      await until(() => image.evaluate((el) => (el as HTMLImageElement).naturalWidth > 0), "the uploaded photo to load");
      assert.equal(await customer.page.getByTestId("customer-phone").textContent(), CUSTOMER.phone);
      made.passport = (await customer.page.locator('main a[href^="/d/"]').getAttribute("href"))!;
    });

    await step("the new job appears on the owner's list without a reload", async () => {
      await sees(admin.page, title);
      await notReloaded(admin.page);
    });

    await step("with only the link: phone masked and no way to cancel", async () => {
      await visit(stranger.page, made.trackUrl!);
      await sees(stranger.page, title);
      await gone(stranger.page, "cancel-request");
      await gone(stranger.page, "create-account");
      assert.equal(await stranger.page.getByTestId("customer-phone").textContent(), "••••••6780");
      assert.ok(!(await served(stranger, made.trackUrl!)).includes(CUSTOMER.phone.slice(3)), "full phone sent to a stranger");
    });

    await step("owner quotes; the customer page shows it without a reload", async () => {
      await mark(customer.page);
      await admin.page.locator("main").getByRole("link", { name: title }).click();
      await admin.page.waitForURL(/\/admin\/jobs\/\w+$/);
      await hydrated(admin.page);
      made.adminJob = pathOf(admin.page);
      await gone(admin.page, "share-banner");
      await admin.page.getByTestId("phone-verification").getByText("Phone verified").waitFor();
      await admin.page.locator('input[name="description"]').nth(0).fill("Visit and labour");
      await admin.page.locator('input[name="price"]').nth(0).fill("600");
      await admin.page.getByRole("button", { name: "+ Part" }).click();
      await admin.page.locator('input[name="description"]').nth(1).fill("Run capacitor");
      await admin.page.locator('input[name="price"]').nth(1).fill("1800");
      await admin.page.locator('input[name="taxPercent"]').fill("18");
      await admin.page.getByRole("button", { name: "Send quotation" }).click();
      await statusIs(admin.page, "Quotation sent");
      await customer.page.getByTestId("approve-quote").getByRole("button", { name: "Approve ₹2,832" }).waitFor();
      await statusIs(customer.page, "Quotation sent");
      await notReloaded(customer.page);
    });

    await step("without verification there is no approve button, also not in the page source", async () => {
      await visit(stranger.page, made.trackUrl!);
      await sees(stranger.page, "Quotation v1");
      await gone(stranger.page, "approve-quote");
      await gone(stranger.page, "decline-quote");
      await stranger.page.getByRole("button", { name: "Send code to ••••••6780" }).waitFor();
      const source = await served(stranger, made.trackUrl!);
      assert.ok(source.includes(title), "the source check must be looking at the real page");
      assert.ok(!source.includes("approve-quote") && !source.includes("decline-quote"));
      assert.ok((await served(customer, made.trackUrl!)).includes("approve-quote"), "control: the owner of the phone gets the button");
      assert.ok(!source.includes(CUSTOMER.phone.slice(3)));
    });

    await step("replaying the approve request without verification is refused by the server", async () => {
      const copy = await customer.context.newPage();
      ignoredPages.add(copy); // its request is cut off on purpose
      let captured: { headers: Record<string, string>; body: Buffer } | undefined;
      await copy.route(`${BASE}/t/**`, async (route) => {
        const request = route.request();
        if (request.method() !== "POST" || !request.headers()["next-action"]) return route.continue();
        captured = { headers: request.headers(), body: request.postDataBuffer()! };
        await route.abort();
      });
      await visit(copy, made.trackUrl!);
      await copy.getByTestId("approve-quote").getByRole("button").click();
      await until(() => captured, "the approve request");
      await copy.close();
      const headers = Object.fromEntries(
        Object.entries(captured!.headers).filter(([k]) => !/^(:|cookie$|content-length$|host$)/.test(k)),
      );
      const res = await stranger.context.request.post(made.trackUrl!, { headers: { ...headers, origin: BASE }, data: captured!.body });
      assert.ok(res.status() < 500, `${res.status()}`);
      assert.match(await res.text(), /Verify your phone number first/);
      await statusIs(customer.page, "Quotation sent");
      await visit(admin.page, made.adminJob!);
      await statusIs(admin.page, "Quotation sent");
    });

    await step("customer approves; the owner sees it without a reload", async () => {
      await visitLive(admin, made.adminJob!, "ready");
      await mark(admin.page);
      await customer.page.getByTestId("approve-quote").getByRole("button").click();
      await statusIs(customer.page, "Approved");
      await statusIs(admin.page, "Approved");
      await notReloaded(admin.page);
    });

    await step("owner assigns Amit; the start code appears for the customer", async () => {
      await mark(customer.page);
      await admin.page.getByRole("button", { name: "Assign Amit Das" }).click();
      await statusIs(admin.page, "Technician assigned");
      await statusIs(customer.page, "Technician assigned");
      await customer.page.getByTestId("start-code").waitFor();
      await notReloaded(customer.page);
    });

    const startCode = await customer.page.getByTestId("start-code").locator("p").first().innerText();

    await step("the start code is not sent to a stranger, the owner or the technician", async () => {
      assert.match(startCode, /^\d{4}$/);
      assert.ok(hasValue(await served(customer, made.trackUrl!), startCode), "control: the search finds the code when it is sent");
      await visit(stranger.page, made.trackUrl!);
      await gone(stranger.page, "start-code");
      const source = await served(stranger, made.trackUrl!);
      assert.ok(!source.includes("start-code") && !hasValue(source, startCode), "start code sent to a stranger");
      assert.ok(!hasValue(await served(admin, made.adminJob!), startCode), "start code sent to the owner");
    });

    await step("technician opens the job and is on the way; customer sees it live", async () => {
      await mark(customer.page);
      await visitLive(tech, "/tech", "ready");
      await tech.page.locator("main").getByRole("link", { name: title }).click();
      await tech.page.waitForURL(/\/tech\/jobs\/\w+$/);
      await hydrated(tech.page);
      made.techJob = pathOf(tech.page);
      const source = await served(tech, made.techJob);
      assert.ok(!hasValue(source, startCode), "start code sent to the technician");
      assert.ok(!source.includes(made.trackUrl!.split("/t/")[1]), "tracking token sent to the technician");
      await tech.page.getByRole("button", { name: "I'm on the way" }).click();
      await statusIs(tech.page, "On the way");
      await statusIs(customer.page, "On the way");
      await notReloaded(customer.page);
    });

    await step("a wrong start code is refused, the right one starts the work", async () => {
      const wrong = String((Number(startCode) + 1) % 10_000).padStart(4, "0");
      await tech.page.locator("#start-code").fill(wrong);
      await tech.page.getByRole("button", { name: "Start work" }).click();
      await alertSays(tech.page, /Wrong code/);
      await statusIs(tech.page, "On the way");
      await tech.page.locator("#start-code").fill(startCode);
      await tech.page.getByRole("button", { name: "Start work" }).click();
      await statusIs(tech.page, "Work in progress");
      await statusIs(customer.page, "Work in progress");
      await customer.page.getByTestId("finish-code").waitFor();
      await gone(customer.page, "start-code");
      await notReloaded(customer.page);
    });

    const finishCode = await customer.page.getByTestId("finish-code").locator("p").first().innerText();
    const wrongFinish = String((Number(finishCode) + 1) % 10_000).padStart(4, "0");
    const work = "Replaced the run capacitor and cleared the drain pipe.";
    const notes = "Gas pressure is normal.";

    await step("the finish code is not sent to a stranger or the technician", async () => {
      assert.match(finishCode, /^\d{4}$/);
      assert.ok(hasValue(await served(customer, made.trackUrl!), finishCode), "control: the search finds the code when it is sent");
      await visit(stranger.page, made.trackUrl!);
      await gone(stranger.page, "finish-code");
      const source = await served(stranger, made.trackUrl!);
      assert.ok(!source.includes("finish-code") && !hasValue(source, finishCode), "finish code sent to a stranger");
      assert.ok(!hasValue(await served(tech, made.techJob!), finishCode), "finish code sent to the technician");
    });

    const fillReport = async () => {
      await tech.page.locator('textarea[name="workPerformed"]').fill(work);
      await tech.page.locator('textarea[name="technicianNotes"]').fill(notes);
      await tech.page.locator('input[name="warrantyDays"]').fill("180");
    };

    await check("the completion form and the customer's finish code fit a 375 px screen", async () => {
      await noOverflow(tech.page);
      await customer.page.setViewportSize({ width: 375, height: 740 });
      try {
        await noOverflow(customer.page);
      } finally {
        await customer.page.setViewportSize({ width: 1280, height: 900 });
      }
    });

    await step("technician enters a wrong finish code: the job stays open", async () => {
      await fillReport();
      await tech.page.getByRole("button", { name: "+ Add part" }).click();
      await tech.page.locator('input[name="partName"]').fill("Run capacitor 45uF");
      await tech.page.locator('input[name="partQty"]').fill("2");
      await tech.page.locator('input[name="partSerial"]').fill("SN-E2E-77");
      await tech.page.locator("input#files").setInputFiles(photo("after.png"));
      await tech.page.locator("#finish-code").fill(wrongFinish);
      await tech.page.getByRole("button", { name: "Complete job" }).click();
      await alertSays(tech.page, /Wrong code/);
      await statusIs(tech.page, "Work in progress");
      await noOverflow(tech.page); // with a part row open
    });

    await check("the typed completion report survives a refused finish code", async () => {
      assert.equal(await tech.page.locator('textarea[name="workPerformed"]').inputValue(), work, "work performed was cleared");
      assert.equal(await tech.page.locator('textarea[name="technicianNotes"]').inputValue(), notes, "notes were cleared");
      assert.equal(await tech.page.locator('input[name="warrantyDays"]').inputValue(), "180", "warranty days were reset");
      assert.equal(await tech.page.locator('input[name="partName"]').inputValue(), "Run capacitor 45uF", "part was cleared");
      const files = await tech.page.locator("input#files").evaluate((el) => (el as HTMLInputElement).files?.length);
      assert.equal(files, 1, "the chosen after-repair photo was dropped");
    });

    await step("finishing with part, notes, photo and the right code completes the job", async () => {
      await fillReport();
      await tech.page.locator("input#files").setInputFiles(photo("after.png"));
      await mark(customer.page);
      await tech.page.locator("#finish-code").fill(finishCode);
      await tech.page.getByRole("button", { name: "Complete job" }).click();
      await statusIs(tech.page, "Completed");
      await sees(tech.page, work);
      await statusIs(customer.page, "Completed");
      await sees(customer.page, /Run capacitor 45uF × 2/);
      await sees(customer.page, "Payment due");
      await customer.page.getByRole("img", { name: "UPI payment QR code" }).waitFor();
      await customer.page.locator('main img[alt="after.png"]').waitFor();
      await notReloaded(customer.page);
      made.completed = true;
    });

    const invoiceUrl = await customer.page.getByRole("link", { name: "Download invoice (PDF)" }).getAttribute("href");
    const reportUrl = await customer.page.getByRole("link", { name: "Download service report (PDF)" }).getAttribute("href");

    await check("invoice and report PDFs for the verified customer", async () => {
      const invoice = await pdf(customer, invoiceUrl!);
      for (const text of [CUSTOMER.name, CUSTOMER.phone, CUSTOMER.email, "Run capacitor", "Rs. 2,832.00", "UNPAID"])
        assert.ok(invoice.includes(text), `invoice lacks "${text}": ${invoice}`);
      const report = await pdf(customer, reportUrl!);
      for (const text of [CUSTOMER.phone, CUSTOMER.email, work, notes, "Run capacitor 45uF", "SN-E2E-77", "180 days", "Amit Das"])
        assert.ok(report.includes(text), `report lacks "${text}"`);
    });

    await check("PDF contact details are masked without verification", async () => {
      for (const url of [invoiceUrl!, reportUrl!]) {
        const text = await pdf(stranger, url);
        assert.ok(text.includes("xxxxxx6780"), `phone not masked: ${text}`);
        assert.ok(text.includes("Verify your phone to show"));
        assert.ok(!text.includes(CUSTOMER.phone.slice(3)), "full phone in the PDF");
        assert.ok(!text.includes(CUSTOMER.email), "email in the PDF");
        const bare = url.replace(/&t=[^&]+/, "");
        assert.equal(await statusOf(stranger, bare), 404, "without the link token there must be no PDF");
      }
      assert.equal(await statusOf(tech, reportUrl!), 200);
      assert.equal(await statusOf(tech, invoiceUrl!.replace(/&t=[^&]+/, "")), 404, "technicians do not get invoices");
    });

    await step("rating needs the phone; the owner sees it live", async () => {
      await visit(stranger.page, made.trackUrl!);
      await sees(stranger.page, "Verify your phone number above to rate this job.");
      assert.equal(await stranger.page.locator('main input[name="rating"]').count(), 0);
      await visitLive(admin, made.adminJob!, "ready");
      await mark(admin.page);
      const feedback = customer.page.getByTestId("feedback");
      await feedback.getByText("5★").click();
      await feedback.locator('textarea[name="comment"]').fill("Fast, polite and tidy.");
      await feedback.getByRole("button", { name: "Send feedback" }).click();
      await feedback.getByText("Fast, polite and tidy.").waitFor();
      await feedback.getByLabel("5 out of 5").waitFor();
      await sees(admin.page, "Customer feedback");
      await notReloaded(admin.page);
    });

    await step("owner marks the invoice paid; the customer sees it live", async () => {
      await mark(customer.page);
      await admin.page.locator('select[name="method"]').selectOption("CASH");
      await admin.page.getByRole("button", { name: "Mark paid" }).click();
      await admin.page.locator("main .badge", { hasText: /^Paid$/ }).waitFor();
      await customer.page.getByText(/Paid by cash/).waitFor();
      await notReloaded(customer.page);
      assert.ok((await pdf(customer, invoiceUrl!)).includes("PAID by CASH"));
    });
  });

  await scenario("Appliance passport: warranty claim", made.completed, async () => {
    const passerby = await actor("passerby", { viewport: { width: 390, height: 844 } });

    await step("a scan shows history and warranty but nothing private", async () => {
      await visit(passerby.page, made.passport!);
      await sees(passerby.page, /Under warranty until/);
      await sees(passerby.page, title);
      await gone(passerby.page, "report-form");
      const source = await served(passerby, made.passport!);
      assert.ok(source.includes(title));
      for (const secret of [CUSTOMER.name, CUSTOMER.email, CUSTOMER.phone.slice(3), CUSTOMER.address, "₹", made.trackUrl!.split("/t/")[1]])
        assert.ok(!source.includes(secret), `the passport reveals "${secret}"`);
    });

    await step("a wrong phone number gets no code", async () => {
      const from = sms.length;
      const box = passerby.page.getByTestId("phone-verify");
      await box.locator('input[type="tel"]').fill("9000012345");
      await box.getByRole("button", { name: "Send code" }).click();
      await alertSays(passerby.page, /does not match this appliance/);
      assert.equal(sms.length, from, "an SMS went to a wrong number");
      await gone(passerby.page, "check-code");
    });

    await step("the registered number can report: a free warranty claim", async () => {
      await cooledDown(CUSTOMER.phone);
      await verifyPhone(passerby.page, CUSTOMER.phone, CUSTOMER.typed);
      const form = passerby.page.getByTestId("report-form");
      await form.waitFor();
      await hydrated(passerby.page);
      await form.locator('input[name="title"]').fill("Cooling is weak again");
      await form.locator('textarea[name="description"]').fill("Same problem as last week.");
      await visitLive(admin, "/admin", "ready");
      await form.getByRole("button", { name: "Report problem" }).click();
      await passerby.page.waitForURL(/\/t\/[\w-]{20,}$/);
      await statusIs(passerby.page, "New request");
      await passerby.page.locator("main header .badge", { hasText: "Warranty claim" }).waitFor();
      const row = admin.page.locator("main").getByRole("link", { name: /Cooling is weak again/ });
      await row.getByText("Warranty claim").waitFor();
      await row.click();
      await sees(admin.page, "Free warranty claim");
    });
    await passerby.context.close();
  });

  await scenario("Phone booking: owner creates the job, customer verifies and approves", made.adminJob, async () => {
    const caller = await actor("caller", { viewport: { width: 390, height: 844 } });

    await step("owner creates a job for a caller without an email", async () => {
      await visit(admin.page, "/admin");
      await admin.page.getByTestId("new-job-button").click();
      await admin.page.getByTestId("new-job-name").waitFor();
      await hydrated(admin.page);
      await admin.page.getByTestId("new-job-name").fill(CALLER.name);
      await admin.page.getByTestId("new-job-phone").fill(CALLER.typed);
      await admin.page.getByTestId("new-job-category").selectOption("Plumbing");
      await admin.page.getByTestId("new-job-title").fill("Kitchen tap leaking");
      await admin.page.getByTestId("new-job-description").fill("Drips all night.");
      await admin.page.getByTestId("new-job-address").fill("7 Caller Street");
      await admin.page.getByRole("button", { name: "Create job" }).click();
      await admin.page.waitForURL(/\/admin\/jobs\/\w+\?new=1$/);
      made.callerJob = pathOf(admin.page);
      await admin.page.getByTestId("share-banner").waitFor();
      await admin.page.getByTestId("phone-verification").getByText("Phone not verified").waitFor();
      await hydrated(admin.page);
      await admin.page.locator('input[name="description"]').fill("Tap washer and labour");
      await admin.page.locator('input[name="price"]').fill("450");
      await admin.page.getByRole("button", { name: "Send quotation" }).click();
      await statusIs(admin.page, "Quotation sent");
      const share = new URL((await admin.page.getByTestId("share-whatsapp").getAttribute("href"))!);
      assert.equal(share.pathname, `/91${CALLER.typed}`);
      made.callerUrl = /http:\/\/localhost:3013\/t\/[\w-]+/.exec(share.searchParams.get("text")!)![0];
    });

    await step("the link alone cannot approve; a refused resend keeps the code box", async () => {
      await visitLive(caller, made.callerUrl!, "watch");
      await gone(caller.page, "approve-quote");
      const from = sms.length;
      const box = caller.page.getByTestId("phone-verify");
      await box.getByRole("button", { name: "Send code to ••••••6791" }).click();
      const code = await codeSentTo(CALLER.phone, from);
      await box.getByTestId("check-code").waitFor();
      await box.getByRole("button", { name: "Send a new code" }).click();
      await alertSays(caller.page, /just sent/);
      await box.getByTestId("check-code").waitFor();
      await visitLive(admin, made.callerJob!, "ready");
      await mark(admin.page);
      await box.locator('input[name="code"]').fill(code);
      await box.getByRole("button", { name: "Verify" }).click();
      await caller.page.getByTestId("approve-quote").waitFor();
    });

    await step("the verified caller approves; the owner sees verified and approved", async () => {
      await caller.page.getByTestId("approve-quote").getByRole("button", { name: "Approve ₹450" }).click();
      await statusIs(caller.page, "Approved");
      await gone(caller.page, "create-account"); // no email on file
      await statusIs(admin.page, "Approved");
      await admin.page.getByTestId("phone-verification").getByText("Phone verified").waitFor();
      await notReloaded(admin.page);
    });
    await caller.context.close();
  });

  await scenario("Customer account", made.completed, async () => {
    await step("the verified customer creates an account and sees the request", async () => {
      await visit(stranger.page, made.trackUrl!);
      await gone(stranger.page, "create-account");
      await visit(customer.page, made.trackUrl!);
      const box = customer.page.getByTestId("create-account");
      await box.locator('input[name="password"]').fill(NEW_PASSWORD);
      await box.getByRole("button", { name: "Create account" }).click();
      await customer.page.waitForURL(`${BASE}/my`);
      await sees(customer.page, title);
    });
  });

  const priya = await actor("priya");
  const priyaElsewhere = await actor("priya-second-device");

  await scenario("Password change signs out other sessions", true, async () => {
    await step("two sessions for the same technician", async () => {
      await signIn(priya, "priya@fixflow.test");
      await priya.page.waitForURL(`${BASE}/tech`);
      await signIn(priyaElsewhere, "priya@fixflow.test");
      await priyaElsewhere.page.waitForURL(`${BASE}/tech`);
    });

    await step("a wrong current password is refused, then the password changes", async () => {
      await priya.page.getByTestId("account-link").click();
      await priya.page.getByTestId("change-password").waitFor();
      await hydrated(priya.page);
      await priya.page.getByTestId("current-password").fill("not-the-password");
      await priya.page.getByTestId("new-password").fill(NEW_PASSWORD);
      await priya.page.getByTestId("confirm-password").fill(NEW_PASSWORD);
      await priya.page.getByRole("button", { name: "Change password" }).click();
      await alertSays(priya.page, /current password is wrong/);
      await priya.page.getByTestId("current-password").fill(PASSWORD);
      await priya.page.getByTestId("new-password").fill(NEW_PASSWORD);
      await priya.page.getByTestId("confirm-password").fill(NEW_PASSWORD);
      await priya.page.getByRole("button", { name: "Change password" }).click();
      await priya.page.locator('main [role="status"]', { hasText: "Password changed" }).waitFor();
    });

    await step("the other session is signed out and only the new password works", async () => {
      await visit(priyaElsewhere.page, "/tech");
      assert.equal(pathOf(priyaElsewhere.page), "/login", "the other session is still signed in");
      await visit(priya.page, "/tech");
      assert.equal(pathOf(priya.page), "/tech", "this session must stay signed in");
      await signIn(priyaElsewhere, "priya@fixflow.test", PASSWORD);
      await alertSays(priyaElsewhere.page, /Wrong email or password/);
      await signIn(priyaElsewhere, "priya@fixflow.test", NEW_PASSWORD);
      await priyaElsewhere.page.waitForURL(`${BASE}/tech`);
    });
  });

  await scenario("Access control", made.adminJob && made.techJob, async () => {
    const adminPages = [
      "/admin",
      "/admin/jobs/new",
      made.adminJob!,
      "/admin/technicians",
      "/admin/analytics",
      "/admin/outbox",
      `/admin/label/${made.passport!.slice(3)}`,
    ];
    const anonymous = await actor("anonymous");

    await check("technicians and visitors cannot open owner pages", async () => {
      for (const url of adminPages) {
        await visit(tech.page, url);
        assert.equal(pathOf(tech.page), "/tech", `technician reached ${url}`);
        await visit(anonymous.page, url);
        assert.equal(pathOf(anonymous.page), "/login", `visitor reached ${url}`);
      }
      assert.ok(!(await served(tech, made.adminJob!)).includes(CUSTOMER.email), "owner page data sent to a technician");
      await visit(customer.page, "/admin");
      assert.equal(pathOf(customer.page), "/my");
      for (const url of ["/tech", made.techJob!, "/my", "/account"]) {
        await visit(anonymous.page, url);
        assert.equal(pathOf(anonymous.page), "/login", `visitor reached ${url}`);
      }
    });

    await check("another technician cannot open the job or its files", async () => {
      await visit(admin.page, made.adminJob!);
      const file = (await admin.page.locator('main img[src^="/api/files/"]').first().getAttribute("src"))!;
      const res = await priya.page.goto(BASE + made.techJob!);
      assert.equal(res!.status(), 404);
      assert.ok(!(await priya.page.content()).includes(CUSTOMER.address));
      assert.equal(await statusOf(admin, file), 200);
      assert.equal(await statusOf(tech, file), 200);
      assert.equal(await statusOf(priya, file), 404);
      assert.equal(await statusOf(anonymous, file), 404);
      assert.equal(await statusOf(anonymous, `${made.adminJob!.replace("/admin", "/api")}/pdf?type=invoice`), 404);
    });
    await anonymous.context.close();
  });

  await scenario("Owner's other screens", made.adminJob, async () => {
    await check("technicians, analytics and outbox open; the outbox holds no SMS code", async () => {
      await visit(admin.page, "/admin/technicians");
      await sees(admin.page, "Amit Das");
      await visit(admin.page, "/admin/analytics");
      await sees(admin.page, "Revenue collected");
      // Technicians with nothing open are still active.
      const table = (await admin.page.locator("main table").last().textContent())!;
      assert.ok(table.includes("Priya") && !/inactive/.test(table), `an active technician is labelled inactive: ${table}`);
      await visit(admin.page, "/admin/outbox");
      await sees(admin.page, "SMS: verification code");
      await sees(admin.page, /New (request|warranty claim|urgent request) FF-\d+/);
      const text = (await admin.page.locator("main").textContent())!;
      for (const { code } of sms) assert.ok(!new RegExp(`(?<!\\d)${code}(?!\\d)`).test(text), "an SMS code is in the outbox");
      assert.ok((await bodyText(admin.page)).length > 0);
    });
  });

  await scenario("Mobile width: no sideways scrolling", made.adminJob && made.techJob && made.callerJob, async () => {
    const phone = async (who: string, from?: Actor) =>
      actor(who, {
        viewport: { width: 375, height: 740 },
        screen: { width: 375, height: 740 },
        hasTouch: true,
        isMobile: true,
        storageState: from ? await from.context.storageState() : undefined,
      });
    const visitor = await phone("mobile-visitor");
    const seeded = await seededTechJob(tech);
    const groups: [string, Actor, string[]][] = [
      ["visitor", visitor, ["/", "/request", "/login", made.passport!, made.trackUrl!, made.callerUrl!]],
      ["customer", await phone("mobile-customer", customer), [made.trackUrl!, "/request", "/my", "/account"]],
      [
        "owner",
        await phone("mobile-owner", admin),
        [
          "/admin",
          "/admin/jobs/new",
          made.adminJob!,
          made.callerJob!,
          "/admin/technicians",
          "/admin/analytics",
          "/admin/outbox",
          `/admin/label/${made.passport!.slice(3)}`,
        ],
      ],
      ["technician", await phone("mobile-technician", tech), ["/tech", made.techJob!, seeded]],
    ];
    for (const [who, visitorOrStaff, urls] of groups) {
      await check(`${who} pages fit a 375 px screen`, async () => {
        const wide: string[] = [];
        for (const url of urls) {
          await visit(visitorOrStaff.page, url);
          await noOverflow(visitorOrStaff.page).catch((e) => wide.push((e as Error).message));
        }
        assert.equal(wide.length, 0, wide.join("\n"));
      });
    }
  });

  // ---------- newer screens and server limits (these change accounts and jobs, so they run last) ----------

  // A caller whose number the office typed wrongly. The same job is then used for "Stop this visit".
  const MEERA = { name: "Meera Fix", wrong: "+919123456701", typed: "9123456702", phone: "+919123456702" };
  const meera = await actor("meera", { viewport: { width: 390, height: 844 } });
  const fix: { adminJob?: string; trackUrl?: string; token?: string; completed?: boolean } = {};
  const fixTitle = "Geyser not heating";

  await scenario("Fix a wrong number", true, async () => {
    let correction: Action;

    await step("owner books a caller under a wrong number, with a 5 MB photo", async () => {
      await visit(admin.page, "/admin/jobs/new");
      await admin.page.getByTestId("new-job-name").fill(MEERA.name);
      await admin.page.getByTestId("new-job-phone").fill(MEERA.wrong);
      await admin.page.getByTestId("new-job-category").selectOption("Electrical");
      await admin.page.getByTestId("new-job-title").fill(fixTitle);
      await admin.page.getByTestId("new-job-description").fill("No hot water since morning.");
      await admin.page.getByTestId("new-job-address").fill("9 Fix Lane");
      await admin.page.locator('main input[type="file"]').setInputFiles(bigPhoto("caller-big.png"));
      await admin.page.getByRole("button", { name: "Create job" }).click();
      await admin.page.waitForURL(/\/admin\/jobs\/\w+\?new=1$/);
      await hydrated(admin.page);
      fix.adminJob = pathOf(admin.page);
      await servedWhole(admin, "caller-big.png");
      fix.token = (await (await db()).job.findUniqueOrThrow({ where: { id: fix.adminJob.split("/").pop()! } })).trackToken;
      fix.trackUrl = `${BASE}/t/${fix.token}`;
    });

    await step("\"Fix a wrong number\": junk is refused, the right number is saved", async () => {
      const box = admin.page.getByTestId("correct-phone");
      await box.locator("summary").click();
      await box.locator('input[name="phone"]').fill("12345");
      await box.getByRole("button", { name: "Save number" }).click();
      await alertSays(admin.page, /valid mobile number/);
      await box.locator('input[name="phone"]').fill(MEERA.typed);
      const sent = admin.page.waitForRequest(isAction);
      await box.getByRole("button", { name: "Save number" }).click();
      const request = await sent;
      correction = { url: request.url(), headers: replayable(request.headers()), body: request.postDataBuffer()! };
      await admin.page.locator(`main a[href="tel:${MEERA.phone}"]`).waitFor();
      await sees(admin.page, "Customer phone number corrected");
      const share = new URL((await admin.page.getByTestId("share-whatsapp").getAttribute("href"))!);
      assert.equal(share.pathname, `/91${MEERA.typed}`);
    });

    await step("the code goes to the corrected number; the owner's open page updates and drops the fix", async () => {
      await visitLive(admin, fix.adminJob!, "ready");
      await mark(admin.page);
      await visitLive(meera, fix.trackUrl!, "watch");
      const from = sms.length;
      await verifyPhone(meera.page, MEERA.phone);
      await meera.page.getByTestId("cancel-request").waitFor();
      assert.ok(!sms.slice(from).some((m) => m.to === MEERA.wrong), "a code went to the wrong number");
      await admin.page.getByTestId("phone-verification").getByText("Phone verified").waitFor();
      await gone(admin.page, "correct-phone");
      await notReloaded(admin.page);
      assert.ok(!(await served(admin, fix.adminJob!)).includes("correct-phone"));
    });

    await step("the server also refuses to change a verified number", async () => {
      assert.match(await replay(admin, correction!), /has a verified number or an account/);
      await replay(tech, correction!); // a technician is sent away before anything happens
      const job = await (await db()).job.findUniqueOrThrow({ where: { trackToken: fix.token }, include: { customer: true } });
      assert.equal(job.customer.phone, MEERA.phone);
    });

    await check("nor the number of an account holder whose phone was never verified", async () => {
      const client = await db();
      const account = await client.user.findFirstOrThrow({ where: { email: CUSTOMER.email, passwordHash: { not: null } } });
      const page = made.adminJob!;
      try {
        // The form is only offered without an account, so it is filled in before the account "exists".
        await client.user.update({ where: { id: account.id }, data: { phoneVerifiedAt: null, passwordHash: null } });
        const change = await capture(admin, page, async (copy) => {
          const box = copy.getByTestId("correct-phone");
          await box.locator("summary").click();
          await box.locator('input[name="phone"]').fill("9999988888");
          await box.getByRole("button", { name: "Save number" }).click();
        });
        await client.user.update({ where: { id: account.id }, data: { passwordHash: account.passwordHash } });
        await visit(admin.page, page);
        await admin.page.getByTestId("phone-verification").getByText("Phone not verified").waitFor();
        await gone(admin.page, "correct-phone");
        assert.match(await replay(admin, change), /has a verified number or an account/);
        assert.equal((await client.user.findUniqueOrThrow({ where: { id: account.id } })).phone, account.phone);
      } finally {
        await client.user.update({
          where: { id: account.id },
          data: { phone: account.phone, phoneVerifiedAt: account.phoneVerifiedAt, passwordHash: account.passwordHash },
        });
      }
    });
  });

  const rahul = await actor("rahul", { viewport: { width: 375, height: 740 }, hasTouch: true });
  const visitCodes = async () => {
    const job = await (await db()).job.findUniqueOrThrow({ where: { trackToken: fix.token } });
    return `${job.startCode}/${job.finishCode}`;
  };
  const stopVisit = async (reason: string) => {
    const box = admin.page.getByTestId("abort-visit");
    await box.locator("summary").click();
    await box.locator('input[name="reason"]').fill(reason);
    await box.getByRole("button", { name: "Stop the visit" }).click();
    await statusIs(admin.page, "Approved");
    await gone(admin.page, "abort-visit");
    await sees(admin.page, "No technician assigned.");
  };
  const assign = async (name: string) => {
    await admin.page.getByRole("button", { name: `Assign ${name}` }).click();
    await statusIs(admin.page, "Technician assigned");
  };
  const startCodeShown = async () => {
    await meera.page.getByTestId("start-code").waitFor();
    return meera.page.getByTestId("start-code").locator("p").first().innerText();
  };

  await scenario("Large quotation and \"Stop this visit\"", fix.trackUrl, async () => {
    const techJob = () => `/tech/jobs/${fix.adminJob!.split("/").pop()}`;
    let oldFile: string;

    await step("a 100 line quotation in Bengali arrives; the form stops there and the server refuses 101", async () => {
      await visit(admin.page, fix.adminJob!);
      const line = "গিজারের হিটিং এলিমেন্ট বদল ".repeat(6).slice(0, 118);
      for (let i = 1; i < 100; i++) await admin.page.getByRole("button", { name: "+ Part" }).click();
      for (const name of ["+ Part", "+ Labour"]) assert.ok(await admin.page.getByRole("button", { name }).isDisabled(), name);
      const names = admin.page.locator('input[name="description"]');
      const prices = admin.page.locator('input[name="price"]');
      for (let i = 0; i < 100; i++) {
        await names.nth(i).fill(line);
        await prices.nth(i).fill("10");
      }
      const sent = admin.page.waitForRequest(isAction);
      await admin.page.getByRole("button", { name: "Send quotation" }).click();
      const request = await sent;
      const body = request.postDataBuffer()!;
      console.log(`     (100 lines: ${Math.round(body.length / 1024)} KB of ${SMALL_BODY / 1024} KB allowed)`);
      assert.ok(body.length < SMALL_BODY);
      await statusIs(admin.page, "Quotation sent");
      const quote = await (await db()).quote.findFirstOrThrow({ where: { job: { trackToken: fix.token } }, include: { items: true } });
      assert.equal(quote.items.length, 100);
      // The same request with the fields of one more line.
      const text = body.toString("utf8");
      const boundary = text.slice(0, text.indexOf("\r\n"));
      const parts = text.split(boundary);
      const extra = ["kind", "description", "qty", "price"].map((n) => parts.find((p) => new RegExp(`name="(_?\\d+_)?${n}"`).test(p))!);
      assert.ok(extra.every(Boolean), "the line's fields were not found in the request");
      // Next reads the form as it arrives and ignores what follows its root field "0": insert before that.
      const root = parts.findIndex((p) => p.includes('name="0"'));
      assert.ok(root > 0);
      const longer = parts.toSpliced(root, 0, ...extra).join(boundary);
      const again = { url: request.url(), headers: replayable(request.headers()), body: Buffer.from(longer) };
      assert.equal(again.body.toString("utf8").match(/name="[_\d]*description"/g)!.length, 101);
      assert.match(await replay(admin, again), /at most 100 lines/);
      assert.equal(await (await db()).quote.count({ where: { job: { trackToken: fix.token } } }), 1);
      await meera.page.getByTestId("approve-quote").getByRole("button", { name: "Approve ₹1,000" }).click();
      await statusIs(admin.page, "Approved");
    });

    await step("no \"Stop this visit\" before the technician sets out", async () => {
      await gone(admin.page, "abort-visit");
      await assign("Amit Das");
      await gone(admin.page, "abort-visit");
    });

    await step("on the way: the owner stops the visit, the technician loses the job live", async () => {
      const before = await visitCodes();
      await visitLive(tech, techJob(), "ready");
      oldFile = (await tech.page.locator('main img[src^="/api/files/"]').first().getAttribute("src"))!;
      await tech.page.getByRole("button", { name: "I'm on the way" }).click();
      await statusIs(admin.page, "On the way");
      await mark(tech.page);
      await stopVisit("Scooter broke down");
      await sees(tech.page, /could not be found/);
      await notReloaded(tech.page);
      await statusIs(meera.page, "Approved");
      await sees(meera.page, "Visit stopped: Scooter broke down");
      await gone(meera.page, "start-code");
      assert.notEqual(await visitCodes(), before, "the visit codes were not replaced");
      assert.equal(await statusOf(tech, oldFile), 404, "the technician can still read the photos");
      await visit(tech.page, "/tech");
      assert.equal(await tech.page.locator("main").getByRole("link", { name: fixTitle }).count(), 0);
    });

    await step("work in progress: stopped again, the old technician's report is refused", async () => {
      await assign("Amit Das");
      const code = await startCodeShown();
      await visitLive(tech, techJob(), "ready");
      await tech.page.locator("#start-code").fill(code);
      await tech.page.getByRole("button", { name: "Start work" }).click();
      await statusIs(admin.page, "Work in progress");
      await meera.page.getByTestId("finish-code").waitFor();
      const finish = await meera.page.getByTestId("finish-code").locator("p").first().innerText();
      const report = await capture(tech, techJob(), async (page) => {
        await page.locator('textarea[name="workPerformed"]').fill("Changed the element.");
        await page.locator("#finish-code").fill(finish);
        await page.getByRole("button", { name: "Complete job" }).click();
      });
      const before = await visitCodes();
      await mark(tech.page);
      await stopVisit("Technician called away");
      await sees(tech.page, /could not be found/);
      await notReloaded(tech.page);
      await gone(meera.page, "finish-code");
      assert.match(await replay(tech, report), /not assigned to you/);
      assert.notEqual(await visitCodes(), before);
      const job = await (await db()).job.findUniqueOrThrow({ where: { trackToken: fix.token }, include: { invoice: true } });
      assert.deepEqual([job.status, job.technicianId, job.startedAt, job.invoice], ["APPROVED", null, null, null]);
    });

    await step("another technician takes over and finishes, with a 5 MB after-repair photo", async () => {
      await assign("Rahul Roy");
      const start = await startCodeShown();
      await signIn(rahul, "rahul@fixflow.test");
      await rahul.page.waitForURL(`${BASE}/tech`);
      await visit(rahul.page, techJob());
      await rahul.page.getByRole("button", { name: "I'm on the way" }).click();
      await statusIs(rahul.page, "On the way");
      await rahul.page.locator("#start-code").fill(start);
      await rahul.page.getByRole("button", { name: "Start work" }).click();
      await statusIs(rahul.page, "Work in progress");
      await meera.page.getByTestId("finish-code").waitFor();
      const finish = await meera.page.getByTestId("finish-code").locator("p").first().innerText();
      await rahul.page.locator('textarea[name="workPerformed"]').fill("Replaced the heating element.");
      await rahul.page.locator('input[name="warrantyDays"]').fill("90");
      await rahul.page.locator("input#files").setInputFiles(bigPhoto("after-big.png"));
      await rahul.page.locator("#finish-code").fill(finish);
      await rahul.page.getByRole("button", { name: "Complete job" }).click();
      await statusIs(rahul.page, "Completed");
      await statusIs(meera.page, "Completed");
      await servedWhole(meera, "after-big.png");
      fix.completed = true;
    });
  });

  await scenario("Appliance Passport upload", fix.completed, async () => {
    await check("a warranty report with a 5 MB photo from the passport page", async () => {
      await meera.page.locator('main a[href^="/d/"]').click();
      await meera.page.getByTestId("report-form").waitFor();
      await hydrated(meera.page);
      const form = meera.page.getByTestId("report-form");
      await form.locator('input[name="title"]').fill("Still lukewarm");
      await form.locator('textarea[name="description"]').fill("Water is only warm.");
      await form.locator('input[type="file"]').setInputFiles(bigPhoto("passport-big.png"));
      await form.getByRole("button", { name: "Report problem" }).click();
      await meera.page.waitForURL(/\/t\/[\w-]{20,}$/);
      await statusIs(meera.page, "New request");
      await servedWhole(meera, "passport-big.png");
    });
  });

  await scenario("Forgot the account password", made.completed, async () => {
    const RESET_PASSWORD = "e2e-reset-pass-2";
    const newBrowser = await actor("kavya-new-browser", { viewport: { width: 390, height: 844 } });
    let url: string;
    let reset: Action;

    await step("the signed-in customer books again, with a 5 MB photo", async () => {
      await visit(customer.page, "/request");
      const form = customer.page.getByTestId("booking-form");
      await form.locator('select[name="category"]').selectOption("Laptop");
      await form.locator('input[name="title"]').fill("Laptop fan is loud");
      await form.locator('textarea[name="description"]').fill("Very noisy.");
      await form.locator('textarea[name="address"]').fill(CUSTOMER.address);
      await form.locator('input[type="file"]').setInputFiles(bigPhoto("booking-big.png"));
      await form.getByRole("button", { name: "Send request" }).click();
      await customer.page.waitForURL(/\/t\/[\w-]{20,}$/);
      url = customer.page.url();
      await servedWhole(customer, "booking-big.png");
    });

    await step("signed out, on a completed and rated job: verify the phone, then the reset appears", async () => {
      await visit(newBrowser.page, "/login");
      await sees(newBrowser.page, /forgot your password\? Open the tracking link/);
      await visit(newBrowser.page, made.trackUrl!);
      await statusIs(newBrowser.page, "Completed");
      await newBrowser.page.getByTestId("feedback").getByLabel("5 out of 5").waitFor();
      await gone(newBrowser.page, "reset-account-password");
      assert.ok(!(await served(newBrowser, made.trackUrl!)).includes("reset-account-password"));
      await verifyPhone(newBrowser.page, CUSTOMER.phone);
      await newBrowser.page.getByTestId("reset-account-password").waitFor();
    });

    await step("the new password is set and this browser is signed in", async () => {
      await hydrated(newBrowser.page);
      const box = newBrowser.page.getByTestId("reset-account-password");
      await box.locator("summary").click();
      await box.locator('input[name="password"]').fill(RESET_PASSWORD);
      const sent = newBrowser.page.waitForRequest(isAction);
      await box.getByRole("button", { name: "Set new password" }).click();
      const request = await sent;
      reset = { url: request.url(), headers: replayable(request.headers()), body: request.postDataBuffer()! };
      await newBrowser.page.waitForURL(`${BASE}/my`);
      await sees(newBrowser.page, title);
    });

    await step("the old session is signed out and only the new password works", async () => {
      await visit(customer.page, "/my");
      assert.equal(pathOf(customer.page), "/login", "the old session is still signed in");
      await signIn(customer, CUSTOMER.email, NEW_PASSWORD);
      await alertSays(customer.page, /Wrong email or password/);
      await signIn(customer, CUSTOMER.email, RESET_PASSWORD);
      await customer.page.waitForURL(`${BASE}/my`);
      await visit(newBrowser.page, "/my");
      assert.equal(pathOf(newBrowser.page), "/my");
    });

    await step("without the phone proof the server refuses the reset", async () => {
      assert.match(await replay(stranger, reset!), /Verify your phone number first/);
    });

    await check("a cancelled job also offers the verification needed to reset", async () => {
      await visit(newBrowser.page, url!);
      const box = newBrowser.page.getByTestId("cancel-request");
      await box.locator("summary").click();
      await box.getByRole("button", { name: "Yes, cancel the request" }).click();
      await statusIs(newBrowser.page, "Cancelled");
      const signedOut = await actor("kavya-signed-out");
      await visit(signedOut.page, url!);
      await signedOut.page.getByTestId("phone-verify").waitFor();
      await gone(signedOut.page, "reset-account-password");
      await signedOut.context.close();
    });
    await newBrowser.context.close();
  });

  await scenario("A job locked after 25 wrong codes", made.adminJob, async () => {
    await check("the owner sees the count and the lock, the right code is refused, cancelling is the way out", async () => {
      const client = await db();
      const job = await client.job.findFirstOrThrow({ where: { title: "Fridge not freezing", status: "ASSIGNED" } });
      const page = `/admin/jobs/${job.id}`;
      await client.job.update({ where: { id: job.id }, data: { failedCodes: 3 } });
      await visit(admin.page, page);
      await sees(admin.page, "3 of 25 wrong codes used on this job.");
      await client.job.update({ where: { id: job.id }, data: { failedCodes: 25 } });
      await visit(admin.page, page);
      await sees(admin.page, /Locked for good after 25 wrong codes/);
      await visit(tech.page, `/tech/jobs/${job.id}`);
      await tech.page.locator("#start-code").fill(job.startCode);
      await tech.page.getByRole("button", { name: "Start work" }).click();
      await alertSays(tech.page, /locked after too many wrong codes.*cancel it.*create a new one/);
      await statusIs(tech.page, "Technician assigned");
      await admin.page.getByRole("button", { name: "Reset codes" }).click();
      await sees(admin.page, /New codes created/);
      await sees(admin.page, /Locked for good/);
      await admin.page.locator("main summary", { hasText: "Cancel this request" }).click();
      await admin.page.getByRole("button", { name: "Cancel request" }).click();
      await statusIs(admin.page, "Cancelled");
    });
  });

  await scenario("Phone code rules", true, async () => {
    const other = await actor("code-rules");

    await check("only Indian numbers get a code by default", async () => {
      await visit(other.page, "/request");
      const box = other.page.getByTestId("phone-verify");
      await box.locator('input[type="tel"]').fill("+447700900123");
      const from = sms.length;
      await box.getByRole("button", { name: "Send code" }).click();
      await alertSays(other.page, /that country/);
      assert.equal(sms.length, from);
    });

    await check("a code only works in the browser that asked for it (ff_otp cookie)", async () => {
      await visit(other.page, "/request");
      const box = other.page.getByTestId("phone-verify");
      await box.locator('input[type="tel"]').fill("9123456733");
      const from = sms.length;
      await box.getByRole("button", { name: "Send code" }).click();
      const code = await codeSentTo("+919123456733", from);
      await box.getByTestId("check-code").waitFor();
      const cookie = (await other.context.cookies()).find((c) => c.name === "ff_otp")!;
      assert.equal(cookie.httpOnly, true);
      await other.context.clearCookies({ name: "ff_otp" });
      await box.locator('input[name="code"]').fill(code);
      await box.getByRole("button", { name: "Verify" }).click();
      await alertSays(other.page, /expired/);
      await other.context.addCookies([cookie]);
      await box.locator('input[name="code"]').fill(code);
      await box.getByRole("button", { name: "Verify" }).click();
      await other.page.getByTestId("booking-form").waitFor();
    });
    await other.context.close();
  });

  // The sign-in limit (8 tries per address and email) shows which address the server believes.
  // There is also a cap of 30 sign-ins per address in 5 minutes: this whole run uses one address.
  const visitorForLimits = await actor("limits");
  const signInForm = (email: string) =>
    capture(visitorForLimits, "/login", async (page) => {
      await page.locator('main input[name="email"]').fill(email);
      await page.locator('main input[name="password"]').fill("not-the-password");
      await page.locator("main").getByRole("button", { name: "Sign in" }).click();
    });
  const WRONG = /Wrong email or password/;
  const LIMITED = /Too many attempts/;

  await scenario("Request size and address limits", true, async () => {
    await check("large or chunked bodies are refused with 413 outside the upload pages", async () => {
      const ordinary = ["/", "/login", "/account", "/my", "/admin", "/admin/jobs/abc", "/admin/technicians", "/t/abc", "/request/x", "/login?to=/request", "/d"];
      for (const url of ordinary) {
        assert.equal(await post(url, { declared: SMALL_BODY + 1 }), 413, `${url}: ${SMALL_BODY + 1} bytes`);
        assert.equal(await post(url, { size: 10, chunked: true }), 413, `${url}: chunked`);
      }
      const limit = await post("/login", { size: SMALL_BODY });
      assert.ok(limit !== 413 && limit < 500, `exactly 200 KB must pass, got ${limit}`);
    });

    const cookie = async (who: Actor, name: string) => {
      const found = (await who.context.cookies()).find((c) => c.name === name);
      assert.ok(found, `no ${name} cookie to test with`);
      return `${name}=${found.value}`;
    };
    const customerUploads = ["/request", "/request?category=AC", "/d/FX-AAAAAAAA"];
    const staffUploads = ["/admin/jobs/new", "/tech/jobs/abc"];

    await check("without a valid cookie the upload pages refuse large or chunked bodies too", async () => {
      for (const url of [...customerUploads, ...staffUploads]) {
        for (const forged of ["", "ff_session=forged; ff_phone=forged"]) {
          assert.equal(await post(url, { declared: SMALL_BODY + 1, cookie: forged }), 413, `${url} ${forged}`);
          assert.equal(await post(url, { size: 10, chunked: true, cookie: forged }), 413, `${url} chunked ${forged}`);
        }
        const small = await post(url, { size: SMALL_BODY });
        assert.ok(small !== 413 && small < 500, `200 KB to ${url} must pass, got ${small}`);
      }
    });

    await check("the upload pages accept large bodies from the right visitors only", async () => {
      const proven = await cookie(meera, "ff_phone");
      for (const url of staffUploads) assert.equal(await post(url, { declared: SMALL_BODY + 1, cookie: proven }), 413, url);
      // Each staff area needs its own role.
      const wrongRole: [string, string[]][] = [
        [await cookie(customer, "ff_session"), staffUploads],
        [await cookie(admin, "ff_session"), staffUploads.filter((u) => u.startsWith("/tech/"))],
        [await cookie(tech, "ff_session"), staffUploads.filter((u) => u.startsWith("/admin/"))],
      ];
      for (const [value, urls] of wrongRole)
        for (const url of urls) assert.equal(await post(url, { declared: SMALL_BODY + 1, cookie: value }), 413, url);
      const allowed: [string, string, string[]][] = [
        ["a verified phone", proven, customerUploads],
        ["a signed-in customer", await cookie(customer, "ff_session"), customerUploads],
        ["the owner", await cookie(admin, "ff_session"), [...staffUploads.filter((u) => u.startsWith("/admin/")), ...customerUploads]],
        ["a technician", await cookie(tech, "ff_session"), staffUploads.filter((u) => u.startsWith("/tech/"))],
      ];
      for (const [who, value, urls] of allowed)
        for (const url of urls) {
          const status = await post(url, { size: SMALL_BODY * 3, cookie: value });
          assert.ok(status !== 413 && status < 500, `${who}: ${url} answered ${status}`);
        }
      // A good cookie opens the upload pages only.
      const owner = await cookie(admin, "ff_session");
      for (const url of ["/login", "/admin", made.adminJob!])
        assert.equal(await post(url, { declared: SMALL_BODY + 1, cookie: owner }), 413, url);
    });

    await check("a made-up X-Forwarded-For does not reset the sign-in limit", async () => {
      const form = await signInForm("spoof.e2e@example.test");
      for (let i = 1; i <= 8; i++)
        assert.match(await replay(visitorForLimits, form, { "x-forwarded-for": `203.0.113.${i}` }), WRONG, `try ${i}`);
      assert.match(await replay(visitorForLimits, form, { "x-forwarded-for": "198.51.100.9" }), LIMITED);
      assert.match(await replay(visitorForLimits, form, { "x-forwarded-for": "198.51.100.10, 10.0.0.1" }), LIMITED);
    });
  });

  await scenario("Live update fingerprints", fix.completed, async () => {
    await check("a link shows only that job's fingerprint and it changes with the job", async () => {
      const look = async (context: BrowserContext | null, query: string) => {
        const url = `${BASE}/api/live${query}`;
        const res = context ? await context.request.get(url) : await fetch(url);
        const status = typeof res.status === "function" ? res.status() : res.status;
        return { status, v: status === 200 ? ((await res.json()) as { v: string }).v : "" };
      };
      const mine = `?t=${fix.token}`;
      for (const query of ["", "?t=", `?t=${"A".repeat(24)}`, `?t=${fix.token}x`, "?t=staff", `?t=${"x".repeat(8000)}`])
        assert.equal((await look(null, query)).status, 404, `a stranger asking ${query.slice(0, 40) || "for everything"}`);
      const other = await (await db()).job.findFirstOrThrow({ where: { trackToken: { not: fix.token } } });
      const before = await look(null, mine);
      const office = await look(admin.context, "");
      const elsewhere = await look(null, `?t=${other.trackToken}`);
      assert.deepEqual([before.status, office.status, elsewhere.status], [200, 200, 200]);
      assert.equal((await look(null, mine)).v, before.v, "the fingerprint must not change by itself");

      await visit(admin.page, fix.adminJob!);
      await admin.page.locator('select[name="method"]').selectOption("CASH");
      await admin.page.getByRole("button", { name: "Mark paid" }).click();
      await until(async () => (await look(null, mine)).v !== before.v, "the fingerprint of the paid job to change");
      assert.notEqual((await look(admin.context, "")).v, office.v, "the office must be told too");
      assert.equal((await look(null, `?t=${other.trackToken}`)).v, elsewhere.v, "another job must not change");
    });
  });
  await scenario("Production start-up rules (restarts the server)", true, async () => {
    await check("production refuses a missing, short or placeholder SESSION_SECRET", async () => {
      await refusesToStart("");
      await refusesToStart("a".repeat(31));
      await refusesToStart("change-me-to-a-long-random-string");
    });

    await step("restart: no SMS gateway, SMS_DEMO=1, TRUST_PROXY=1", async () => {
      await stopServer();
      await startServer({ SMS_WEBHOOK_URL: "", SMS_DEMO: "1", TRUST_PROXY: "1" });
    });

    await check("production never shows a demo code, even with SMS_DEMO=1", async () => {
      const shopper = await actor("demo-mode");
      await visit(shopper.page, "/request");
      const box = shopper.page.getByTestId("phone-verify");
      await box.locator('input[type="tel"]').fill("9123456744");
      await box.getByRole("button", { name: "Send code" }).click();
      await alertSays(shopper.page, /not set up yet/);
      await gone(shopper.page, "demo-code");
      await gone(shopper.page, "check-code");
      assert.equal(await (await db()).phoneCode.count({ where: { phone: "+919123456744" } }), 0);
      await shopper.context.close();
    });

    await check("behind a proxy only the last X-Forwarded-For address counts", async () => {
      const form = await signInForm("proxy.e2e@example.test");
      for (let i = 1; i <= 8; i++)
        assert.match(await replay(visitorForLimits, form, { "x-forwarded-for": `203.0.113.${i}, 10.0.0.1` }), WRONG, `try ${i}`);
      assert.match(await replay(visitorForLimits, form, { "x-forwarded-for": "198.51.100.9, 10.0.0.1" }), LIMITED);
      assert.match(await replay(visitorForLimits, form, { "x-forwarded-for": "10.0.0.2" }), WRONG);
    });

    await check("one address gets 30 sign-ins in 5 minutes, however many emails it tries", async () => {
      const form = await signInForm("cap.e2e@example.test");
      const as = (i: number, address: string) => {
        const body = Buffer.from(form.body.toString("utf8").replace("cap.e2e@", `cap${i}.e2e@`));
        return replay(visitorForLimits, { ...form, body }, { "x-forwarded-for": address });
      };
      for (let i = 1; i <= 30; i++) assert.match(await as(i, "10.9.9.9"), WRONG, `try ${i}`);
      assert.match(await as(31, "10.9.9.9"), LIMITED);
      assert.match(await as(32, "10.9.9.8"), WRONG);
    });
  });

  await scenario("Email codes, when there is no SMS gateway (restarts the server)", true, async () => {
    const mail = await startFakeSmtp();
    const shopper = await actor("email-shopper", { viewport: { width: 390, height: 844 } });
    const elsewhere = await actor("email-elsewhere");
    const ADDRESS = "lila.e2e@example.test";
    let tracking = "";

    const prove = async (who: Actor, typed: string | null) => {
      const box = who.page.getByTestId("phone-verify");
      if (typed) await box.locator('input[name="email"][type="email"]').fill(typed);
      const already = mail.inbox.length;
      await box.getByRole("button", { name: /Send code/ }).click();
      await until(() => mail.inbox.length > already, "the code to be mailed");
      await box.locator('input[name="code"]').fill(mail.codeFor(ADDRESS)!);
      await box.getByRole("button", { name: "Verify" }).click();
    };

    try {
      await step("restart: mail set up, no SMS gateway", async () => {
        await stopServer();
        await startServer({ SMS_WEBHOOK_URL: "", SMTP_HOST: "127.0.0.1", SMTP_PORT: String(mail.port) });
      });

      await step("a visitor proves an email address and books with any phone number", async () => {
        await visit(shopper.page, "/request");
        await sees(shopper.page, "Verify your email address");
        await prove(shopper, ADDRESS);
        const form = shopper.page.getByTestId("booking-form");
        await form.locator('select[name="category"]').selectOption("AC");
        await form.locator('input[name="title"]').fill("Fan makes noise");
        await form.locator('textarea[name="description"]').fill("Rattles at night.");
        await form.locator('textarea[name="address"]').fill("9 Email Street");
        await form.locator('input[name="name"]').fill("Lila E2E");
        assert.equal(await form.locator('input[name="email"]').count(), 0, "the proven address is not typed again");
        await form.locator('input[name="phone"]').fill("9811122233");
        await form.getByRole("button", { name: "Send request" }).click();
        await shopper.page.waitForURL(/\/t\/[\w-]{20,}$/);
        tracking = shopper.page.url();
        await shopper.page.getByTestId("cancel-request").waitFor();
      });

      await step("the link alone does not let another browser act", async () => {
        await visit(elsewhere.page, tracking);
        await sees(elsewhere.page, "Verify your email to continue");
        await sees(elsewhere.page, /l•••@example\.test/);
        await gone(elsewhere.page, "cancel-request");
        const text = await bodyText(elsewhere.page);
        assert.ok(!text.includes(ADDRESS) && !text.includes("+919811122233"), "contact details shown without proof");
      });

      await step("a code mailed to the customer unlocks it", async () => {
        // The same address got a code a moment ago from the other screen, which has its own budget.
        await prove(elsewhere, null);
        await elsewhere.page.getByTestId("cancel-request").waitFor();
      });

      await check("the job records the email as proven and the phone as not", async () => {
        const job = await (await db()).job.findUniqueOrThrow({
          where: { trackToken: tracking.split("/t/")[1] },
          include: { customer: true },
        });
        assert.equal(job.customer.email, ADDRESS);
        assert.ok(job.customer.emailVerifiedAt);
        assert.equal(job.customer.phoneVerifiedAt, null);
      });

      await check("the outbox holds no mailed code", async () => {
        const rows = await (await db()).emailLog.findMany({ where: { to: ADDRESS, subject: "Email: verification code" } });
        assert.equal(rows.length, 2);
        for (const row of rows) assert.doesNotMatch(row.body, /\d{6}/);
      });

      // An account that proved only its phone, holding an address nobody ever tested with it.
      await check("a mailed code cannot take over or vouch for someone else's account", async () => {
        const database = await db();
        const job = await database.job.findUniqueOrThrow({ where: { trackToken: tracking.split("/t/")[1] } });
        await database.user.update({
          where: { id: job.customerId },
          data: { passwordHash: "not-a-real-hash", phoneVerifiedAt: new Date(), emailVerifiedAt: null },
        });
        await database.phoneCode.updateMany({ data: { createdAt: new Date(Date.now() - 120_000) } });
        const victim = await actor("email-owner");
        try {
          await visit(victim.page, tracking);
          await prove(victim, null);
          const reset = victim.page.getByTestId("reset-account-password");
          await reset.locator("summary").click();
          await reset.locator('input[name="password"]').fill("a-new-long-password");
          await reset.getByRole("button", { name: "Set new password" }).click();
          await alertSays(victim.page, /never confirmed by email/);
          const account = await database.user.findUniqueOrThrow({ where: { id: job.customerId } });
          assert.equal(account.emailVerifiedAt, null, "the account was marked as owning the address");
          assert.equal(account.passwordHash, "not-a-real-hash", "the password was changed");
        } finally {
          await victim.context.close();
        }
      });
    } finally {
      await shopper.context.close();
      await elsewhere.context.close();
      await mail.stop();
    }
  });
}

/** Amit's seeded job that is still waiting for a visit, so the start form is on screen. */
async function seededTechJob(tech: Actor) {
  await visit(tech.page, "/tech");
  return (await tech.page.locator("main").getByRole("link", { name: /Fridge not freezing/ }).getAttribute("href"))!;
}

const started = Date.now();
if (!(await portFree())) {
  console.error(`Port ${PORT} is already in use. Stop whatever is using it and run again.`);
  process.exit(1);
}
try {
  postgres = await startPostgres();
  env.DATABASE_URL = postgres.url;
  if (!process.env.E2E_SKIP_BUILD) {
    console.log("Building the app (next build)...");
    node(["node_modules/next/dist/bin/next", "build"]);
  }
  node(["node_modules/prisma/build/index.js", "migrate", "deploy"]);
  node(["node_modules/tsx/dist/cli.mjs", "prisma/seed.ts"]);
  await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  env.SMS_WEBHOOK_URL = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}/sms`;
  await startServer();
  browser = await chromium.launch({ channel: "msedge", headless: true });
  console.log(`Ready after ${Math.round((Date.now() - started) / 1000)} s.`);
  await run();
} catch (error) {
  failures.push((error as Error).message);
  console.error(error);
} finally {
  await browser!?.close().catch(() => {});
  await stopServer();
  await database?.$disconnect();
  gateway.close();
  await removeRunData();
}

console.log("\n# Whole run");
if (problems.length) {
  console.error(`FAIL no uncaught page errors or 5xx responses\n     ${problems.join("\n     ")}`);
  failures.push(`${problems.length} page error(s) or 5xx response(s)`);
} else {
  console.log("ok   no uncaught page errors or 5xx responses");
  passed++;
}
const serverErrors = serverLog.join("").split("\n").filter((line) => /error|unhandled|warn/i.test(line));
if (serverErrors.length) console.log(`\nServer log lines worth a look:\n  ${serverErrors.slice(0, 20).join("\n  ")}`);
if (consoleErrors.size) console.log(`\nBrowser console errors (information only):\n  ${[...consoleErrors].slice(0, 20).join("\n  ")}`);

const seconds = Math.round((Date.now() - started) / 1000);
if (failures.length) {
  console.error(`\n${passed} passed, ${failures.length} failed in ${seconds} s.\n- ${failures.join("\n- ")}`);
  if (existsSync(artifacts)) console.error(`Screenshots of the failures: ${artifacts}`);
  process.exitCode = 1;
} else {
  console.log(`\nAll ${passed} browser checks passed in ${seconds} s.`);
}
// PostgreSQL's exit hook would turn a failure into exit code 0.
process.exit(process.exitCode ?? 0);
