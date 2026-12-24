// Small presentational pieces shared by all screens (server components).
import { STATUS_LABEL, STATUS_TONE, formatDateTime, money } from "@/lib/constants";

export function StatusBadge({ status }: { status: string }) {
  return <span className={`badge ${STATUS_TONE[status] ?? "bg-stone-100"}`}>{STATUS_LABEL[status] ?? status}</span>;
}

export function Stars({ rating }: { rating: number }) {
  const full = Math.round(rating);
  return (
    <span className="text-amber-500" aria-label={`${rating} out of 5`}>
      {"★".repeat(full)}
      <span className="text-stone-300">{"★".repeat(5 - full)}</span>
    </span>
  );
}

export function Timeline({ events }: { events: { id: string; actor: string; message: string; createdAt: Date }[] }) {
  return (
    <ol className="space-y-3 border-l-2 border-stone-200 pl-4">
      {events.map((e) => (
        <li key={e.id} className="relative">
          <span className="absolute top-1.5 -left-[21px] size-2 rounded-full bg-brand-500" />
          <p className="text-sm font-medium">{e.message}</p>
          <p className="text-xs text-stone-500">
            {formatDateTime(e.createdAt)} · {e.actor}
          </p>
        </li>
      ))}
    </ol>
  );
}

/** Photos and videos of a job. Pass the tracking token on customer pages. */
export function Attachments({
  items,
  token,
}: {
  items: { id: string; mime: string; originalName: string; kind: string }[];
  token?: string;
}) {
  if (!items.length) return <p className="muted">No photos or videos.</p>;
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
      {items.map((a) => {
        const src = `/api/files/${a.id}${token ? `?t=${token}` : ""}`;
        return (
          <figure key={a.id} className="overflow-hidden rounded-xl border border-stone-200">
            {a.mime.startsWith("video/") ? (
              <video src={src} controls preload="metadata" className="aspect-square w-full bg-black object-contain" />
            ) : (
              <a href={src} target="_blank" rel="noreferrer">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={src} alt={a.originalName} className="aspect-square w-full object-cover" />
              </a>
            )}
            <figcaption className="truncate px-2 py-1 text-xs text-stone-500">
              {a.kind === "AFTER" ? "After repair" : "Problem"}
            </figcaption>
          </figure>
        );
      })}
    </div>
  );
}

export function QuoteTable({
  quote,
}: {
  quote: {
    subtotal: number;
    discount: number;
    taxPercent: number;
    tax: number;
    total: number;
    note: string;
    items: { id: string; kind: string; description: string; qty: number; unitPrice: number }[];
  };
}) {
  const row = (label: string, value: string, bold = false) => (
    <tr className={bold ? "text-base font-bold" : "text-stone-600"}>
      <td colSpan={2} className="pt-1 text-right">
        {label}
      </td>
      <td className="pt-1 text-right">{value}</td>
    </tr>
  );
  return (
    <div>
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-stone-200 text-left text-xs text-stone-500 uppercase">
            <th className="pb-2">Item</th>
            <th className="pb-2 text-right">Qty × price</th>
            <th className="pb-2 text-right">Amount</th>
          </tr>
        </thead>
        <tbody>
          {quote.items.map((i) => (
            <tr key={i.id} className="border-b border-stone-100">
              <td className="py-2">
                {i.description}
                <span className="ml-2 text-xs text-stone-400">{i.kind === "PART" ? "part" : "labour"}</span>
              </td>
              <td className="py-2 text-right whitespace-nowrap">
                {i.qty} × {money(i.unitPrice)}
              </td>
              <td className="py-2 text-right">{money(i.qty * i.unitPrice)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          {row("Subtotal", money(quote.subtotal))}
          {quote.discount > 0 && row("Discount", `− ${money(quote.discount)}`)}
          {quote.tax > 0 && row(`Tax ${quote.taxPercent}%`, money(quote.tax))}
          {row("Total", money(quote.total), true)}
        </tfoot>
      </table>
      {quote.note && <p className="muted mt-2">Note: {quote.note}</p>}
    </div>
  );
}
