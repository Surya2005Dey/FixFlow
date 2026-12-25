import { currentUser } from "@/lib/auth";
import { contactOf, normalizeContact, verifyBy } from "@/lib/contact";
import { hasProven, verifiedContacts } from "@/lib/phone-session";

/** Who is booking, and the proven number or address the booking will use (null until proven). */
export async function bookingIdentity() {
  const by = verifyBy();
  const user = await currentUser();
  const customer = user?.role === "CUSTOMER" ? user : null;
  // A signed-in customer books under their account, so what is proven must be the account's.
  const contact = customer
    ? (await hasProven(contactOf(customer)))
      ? normalizeContact(contactOf(customer), by)
      : null
    : // A proven number is not a proven address, and the other way round.
      ((await verifiedContacts()).filter((c) => normalizeContact(c, by) === c).at(-1) ?? null);
  return { customer, contact, by };
}
