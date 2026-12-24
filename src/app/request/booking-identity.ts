import { currentUser } from "@/lib/auth";
import { normalizePhone } from "@/lib/phone";
import { hasProven, verifiedPhones } from "@/lib/phone-session";

/** Who is booking, and the proven number the booking will use (null until one is proven). */
export async function bookingIdentity() {
  const user = await currentUser();
  const customer = user?.role === "CUSTOMER" ? user : null;
  // A signed-in customer books under their account, so the proven number must be the account's.
  const phone = customer
    ? (await hasProven(customer.phone))
      ? normalizePhone(customer.phone)
      : null
    : ((await verifiedPhones()).at(-1) ?? null);
  return { customer, phone };
}
