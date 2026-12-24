import QRCode from "qrcode";
import { formatDate, invoiceRef, money } from "@/lib/constants";

type Invoice = { number: number; total: number; status: string; method: string; paidAt: Date | null; createdAt: Date };

export async function InvoiceCard({ invoice, pdfUrl }: { invoice: Invoice; pdfUrl: string }) {
  const paid = invoice.status === "PAID";
  const upiId = process.env.UPI_ID?.trim();
  let upi: { link: string; qr: string } | null = null;
  if (!paid && upiId && invoice.total > 0) {
    // Encoded by hand: some UPI apps do not turn "+" back into a space.
    const params = {
      pa: upiId,
      pn: process.env.SHOP_NAME || "FixFlow",
      am: (invoice.total / 100).toFixed(2),
      cu: "INR",
      tn: invoiceRef(invoice.number),
    };
    const link =
      "upi://pay?" +
      Object.entries(params)
        .map(([k, v]) => `${k}=${encodeURIComponent(v).replace(/%40/g, "@")}`)
        .join("&");
    upi = { link, qr: await QRCode.toDataURL(link, { width: 440, margin: 2 }) };
  }

  return (
    <section className="card">
      <div className="flex items-center justify-between gap-3">
        <h2 className="h2">Invoice {invoiceRef(invoice.number)}</h2>
        <span className={`badge ${paid ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"}`}>
          {paid ? "Paid" : "Payment due"}
        </span>
      </div>
      <p className="mt-3 text-3xl font-bold">{money(invoice.total)}</p>
      <p className="muted">
        {invoice.method === "WARRANTY"
          ? "Covered by warranty. Nothing to pay."
          : paid
            ? `Paid by ${invoice.method.toLowerCase()}${invoice.paidAt ? ` on ${formatDate(invoice.paidAt)}` : ""}.`
            : `Issued on ${formatDate(invoice.createdAt)}.`}
      </p>

      {upi && (
        <div className="mt-4 rounded-xl border border-stone-200 p-4 text-center">
          <p className="text-sm font-semibold">Pay by UPI</p>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={upi.qr} alt="UPI payment QR code" width={220} height={220} className="mx-auto mt-2" />
          <a href={upi.link} className="btn mt-2 w-full">
            Open a UPI app
          </a>
          <p className="muted mt-2">The shop marks the invoice paid after it receives the money.</p>
        </div>
      )}
      {!paid && !upi && <p className="muted mt-2">Pay the shop by cash, UPI, card or bank transfer.</p>}

      <a href={pdfUrl} className="btn-secondary mt-4 w-full">
        Download invoice (PDF)
      </a>
    </section>
  );
}
