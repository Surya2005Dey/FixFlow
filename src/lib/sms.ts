import { db } from "./db";

export const smsConfigured = () => !!(process.env.TWILIO_ACCOUNT_SID || process.env.SMS_WEBHOOK_URL);

/** Shows codes on screen only when asked for (SMS_DEMO=1), with no gateway, and never in production. */
export const smsDemoMode = () =>
  process.env.SMS_DEMO === "1" && !smsConfigured() && process.env.NODE_ENV !== "production";

/**
 * Sends one text message. The outbox records that it happened, never the message text,
 * so nobody in the shop can read a customer's code there.
 */
export async function sendSms(to: string, text: string) {
  let status = "LOGGED";
  try {
    const sid = process.env.TWILIO_ACCOUNT_SID;
    if (sid) {
      await post(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
        headers: {
          Authorization: `Basic ${Buffer.from(`${sid}:${process.env.TWILIO_AUTH_TOKEN}`).toString("base64")}`,
        },
        body: new URLSearchParams({ To: to, From: process.env.TWILIO_FROM ?? "", Body: text }),
      });
      status = "SENT";
    } else if (process.env.SMS_WEBHOOK_URL) {
      await post(process.env.SMS_WEBHOOK_URL, {
        headers: {
          "Content-Type": "application/json",
          ...(process.env.SMS_WEBHOOK_TOKEN ? { Authorization: `Bearer ${process.env.SMS_WEBHOOK_TOKEN}` } : {}),
        },
        body: JSON.stringify({ to, text }),
      });
      status = "SENT";
    }
  } catch (e) {
    console.error("SMS failed:", e instanceof Error ? e.message : e);
    status = "FAILED";
  }
  await db.emailLog.create({
    data: { to, subject: "SMS: verification code", body: "A one-time code was sent by SMS.", status },
  });
  return status !== "FAILED";
}

async function post(url: string, init: RequestInit) {
  const res = await fetch(url, { ...init, method: "POST", signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`SMS gateway answered ${res.status}`);
}
