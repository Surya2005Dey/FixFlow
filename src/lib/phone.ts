// Safe to import from both server and client code.

/** E.164 form of a phone number, or null. Ten digit numbers are taken as Indian (+91). */
export function normalizePhone(input: string): string | null {
  const raw = input.trim();
  if (!/^\+?[\d\s\-().]+$/.test(raw)) return null;
  let digits = raw.replace(/\D/g, "");
  if (raw.startsWith("+")) return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null;
  if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
  if (digits.length === 10) return `+91${digits}`;
  return digits.length === 12 && digits.startsWith("91") ? `+${digits}` : null;
}

export const samePhone = (a: string, b: string) => {
  const x = normalizePhone(a);
  return !!x && x === normalizePhone(b);
};

/** Shows only the last four digits. */
export const maskPhone = (phone: string) => `••••••${phone.replace(/\D/g, "").slice(-4)}`;
