// What a customer proves with a one-time code: their phone (SMS) or, while no SMS gateway is set
// up, their email. Safe to import from client code, but verifyBy() only answers on the server.
import { maskPhone, normalizePhone } from "./phone";

export type Channel = "phone" | "email";

/** VERIFY_BY forces a choice. Otherwise: SMS if there is a gateway, else email if mail is set up. */
export function verifyBy(): Channel {
  const chosen = process.env.VERIFY_BY;
  if (chosen === "phone" || chosen === "email") return chosen;
  const sms = process.env.TWILIO_ACCOUNT_SID || process.env.SMS_WEBHOOK_URL;
  return !sms && process.env.SMTP_HOST ? "email" : "phone";
}

/**
 * Plain addresses only. Mail libraries read extras such as "(note)a@b.com" or "x:a@b.com" as
 * a@b.com, which would let one inbox pass as many and escape the per-address limits.
 */
export function normalizeEmail(input: string): string | null {
  const email = input.trim().toLowerCase();
  return email.length <= 200 && /^[a-z0-9._%+'-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(email) ? email : null;
}

export const normalizeContact = (input: string, by: Channel = verifyBy()) =>
  by === "email" ? normalizeEmail(input) : normalizePhone(input);

/** The part of a customer's record that they have to prove. */
export const contactOf = (person: { phone: string; email: string }) =>
  verifyBy() === "email" ? person.email : person.phone;

export const sameContact = (a: string, b: string) => {
  const x = normalizeContact(a);
  return !!x && x === normalizeContact(b);
};

/** Enough to recognise your own number or address, not enough to learn someone else's. */
export function maskContact(value: string) {
  const at = value.indexOf("@");
  return at < 0 ? maskPhone(value) : `${value.slice(0, 1)}•••${value.slice(at)}`;
}

export const WORDS = {
  phone: { name: "phone number", label: "Mobile number", type: "tel", autoComplete: "tel" },
  email: { name: "email address", label: "Email", type: "email", autoComplete: "email" },
} as const;
