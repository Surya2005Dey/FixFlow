import { currentUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { invoicePdf, reportPdf } from "@/lib/pdf";
import { contactOf } from "@/lib/contact";
import { hasProven } from "@/lib/phone-session";

export const dynamic = "force-dynamic";

const notFound = () => new Response("Not found", { status: 404 });

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const search = new URL(request.url).searchParams;
  const type = search.get("type");
  if (type !== "invoice" && type !== "report") return notFound();

  const job = await db.job.findUnique({
    where: { id },
    select: { technicianId: true, trackToken: true, customer: { select: { phone: true, email: true } } },
  });
  if (!job) return notFound();

  const user = await currentUser();
  const staff =
    user?.role === "ADMIN" ||
    // The assigned technician may read the service report, but not the invoice.
    (user?.role === "TECHNICIAN" && user.id === job.technicianId && type === "report");
  if (!staff && search.get("t") !== job.trackToken) return notFound();

  // With only the link, contact details are masked, as on the tracking page.
  const mask = !staff && !(await hasProven(contactOf(job.customer)));
  const doc = type === "invoice" ? await invoicePdf(id, mask) : await reportPdf(id, mask);
  if (!doc) return notFound();

  return new Response(new Uint8Array(doc.bytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="${doc.fileName}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
