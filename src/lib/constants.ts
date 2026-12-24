// Safe to import from both server and client code.

export const CATEGORIES = ["AC", "Laptop", "Electrical", "Appliance", "Plumbing", "Other"] as const;

export const STATUSES = [
  "NEW",
  "QUOTED",
  "REJECTED",
  "APPROVED",
  "ASSIGNED",
  "EN_ROUTE",
  "IN_PROGRESS",
  "COMPLETED",
  "CANCELLED",
] as const;
export type Status = (typeof STATUSES)[number];

export const STATUS_LABEL: Record<string, string> = {
  NEW: "New request",
  QUOTED: "Quotation sent",
  REJECTED: "Quotation declined",
  APPROVED: "Approved",
  ASSIGNED: "Technician assigned",
  EN_ROUTE: "On the way",
  IN_PROGRESS: "Work in progress",
  COMPLETED: "Completed",
  CANCELLED: "Cancelled",
};

export const STATUS_TONE: Record<string, string> = {
  NEW: "bg-sky-100 text-sky-800",
  QUOTED: "bg-amber-100 text-amber-800",
  REJECTED: "bg-rose-100 text-rose-800",
  APPROVED: "bg-teal-100 text-teal-800",
  ASSIGNED: "bg-indigo-100 text-indigo-800",
  EN_ROUTE: "bg-violet-100 text-violet-800",
  IN_PROGRESS: "bg-orange-100 text-orange-800",
  COMPLETED: "bg-emerald-100 text-emerald-800",
  CANCELLED: "bg-slate-200 text-slate-600",
};

export const CANCELLABLE: string[] = ["NEW", "QUOTED", "REJECTED", "APPROVED", "ASSIGNED"];
export const OPEN_STATUSES: string[] = ["NEW", "QUOTED", "REJECTED", "APPROVED", "ASSIGNED", "EN_ROUTE", "IN_PROGRESS"];
export const PAYMENT_METHODS = ["CASH", "UPI", "CARD", "BANK"] as const;

export const jobRef = (n: number) => `FF-${n}`;
export const invoiceRef = (n: number) => `INV-${n}`;

export function money(paise: number) {
  return "₹" + (paise / 100).toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

// Fixed timezone so server and client render the same text.
const TZ = "Asia/Kolkata";
export function formatDate(d: Date | string) {
  return new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: TZ });
}
export function formatDateTime(d: Date | string) {
  return new Date(d).toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    timeZone: TZ,
  });
}

/** wa.me link; assumes India (+91) for 10 digit numbers. */
export function whatsappLink(phone: string, text: string) {
  const digits = phone.replace(/\D/g, "");
  const full = digits.length === 10 ? "91" + digits : digits;
  return `https://wa.me/${full}?text=${encodeURIComponent(text)}`;
}
