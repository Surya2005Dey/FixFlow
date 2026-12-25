// Connects a Gmail account to the live site so it can send codes and alerts: npm run mail:live
// You type the address and app password here; they go only to Google and to your Vercel project.
import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import nodemailer from "nodemailer";

let hidden = false;
const output = new Writable({
  write(chunk, _encoding, done) {
    if (!hidden) process.stdout.write(chunk);
    done();
  },
});
const rl = createInterface({ input: process.stdin, output, terminal: true });
const ask = (question: string, secret = false) =>
  new Promise<string>((resolve) => {
    rl.question(question, (answer) => {
      if (secret) process.stdout.write("\n");
      hidden = false;
      resolve(answer.trim());
    });
    hidden = secret; // after the question is printed, stop echoing what is typed
  });

const vercel = (args: string[], input?: string) =>
  // shell: on Windows "vercel" is a .cmd file. The values go through stdin, never the command line.
  spawnSync(["vercel", ...args].join(" "), { shell: true, input, stdio: [input === undefined ? "inherit" : "pipe", "inherit", "inherit"] })
    .status === 0;

async function main() {
  console.log("You need a Gmail account with 2-Step Verification and an app password:");
  console.log("https://myaccount.google.com/apppasswords\n");
  const user = await ask("Gmail address: ");
  const pass = (await ask("App password (hidden while you type): ", true)).replace(/\s/g, "");
  if (!/^[^\s@"<>]+@[^\s@"<>]+\.[^\s@"<>]+$/.test(user) || !pass) throw new Error("Enter both an address and a password.");

  console.log("Sending a test email to yourself…");
  await nodemailer
    .createTransport({ host: "smtp.gmail.com", port: 587, auth: { user, pass }, connectionTimeout: 15_000 })
    .sendMail({ from: `FixFlow <${user}>`, to: user, subject: "FixFlow mail works", text: "Your FixFlow site can send email." })
    .catch((e: Error) => {
      throw new Error(`Gmail refused: ${e.message}\nNothing was changed.`);
    });
  console.log("Sent. Saving the settings on Vercel…");

  const settings = { SMTP_HOST: "smtp.gmail.com", SMTP_PORT: "587", SMTP_USER: user, SMTP_PASS: pass, SMTP_FROM: `FixFlow <${user}>` };
  for (const [name, value] of Object.entries(settings))
    if (!vercel(["env", "add", name, "production", "--sensitive", "--force"], value))
      throw new Error(`Could not save ${name}. Check that you are signed in: vercel login`);

  if (/^y/i.test(await ask("Publish the live site now so it uses them? (y/n) "))) {
    if (!vercel(["--prod", "--yes"])) throw new Error("The settings are saved, but publishing failed. Run: vercel --prod");
  } else console.log("Saved. They take effect the next time you run: vercel --prod");
}

main()
  .catch((e: Error) => {
    console.error(`\n${e.message}`);
    process.exitCode = 1;
  })
  .finally(() => rl.close());
