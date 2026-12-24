import nodemailer from "nodemailer";
import { db } from "./db";

/** The site's public address. Vercel provides its own when APP_URL is not set. */
export const appUrl = () => {
  const vercel = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  return (process.env.APP_URL || (vercel ? `https://${vercel}` : "http://localhost:3000")).replace(/\/$/, "");
};

/** Logs every email; also sends it when SMTP is configured. Never throws. */
export async function sendEmail(to: string, subject: string, body: string) {
  if (!to) return; // customers added by phone may have no email
  let status = "LOGGED";
  if (process.env.SMTP_HOST) {
    try {
      const transport = nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: Number(process.env.SMTP_PORT || 587),
        auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
        // A slow mail server must not keep a customer waiting for minutes.
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 20_000,
      });
      await transport.sendMail({ from: process.env.SMTP_FROM || process.env.SMTP_USER, to, subject, text: body });
      status = "SENT";
    } catch (e) {
      console.error("Email failed:", e);
      status = "FAILED";
    }
  }
  await db.emailLog.create({ data: { to, subject, body, status } });
}
