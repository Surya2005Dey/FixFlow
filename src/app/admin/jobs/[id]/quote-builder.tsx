"use client";

import { useState } from "react";
import { money } from "@/lib/constants";

/** Amounts are strings in rupees, exactly as typed. The server converts them to paise. */
export type DraftItem = { kind: string; description: string; qty: string; price: string };
export type QuoteDraft = { items: DraftItem[]; discount: string; taxPercent: string; note: string };

const emptyItem = (kind: string): DraftItem => ({ kind, description: "", qty: "1", price: "" });
const paise = (rupees: string) => Math.round((Number(rupees) || 0) * 100);
const lineTotal = (i: DraftItem) => (Number(i.qty) || 0) * paise(i.price);

/** Fields of the quotation form. Must be rendered inside a <form>. */
export function QuoteBuilder({ initial }: { initial: QuoteDraft }) {
  const [rows, setRows] = useState(() =>
    (initial.items.length ? initial.items : [emptyItem("LABOUR")]).map((item, key) => ({ ...item, key })),
  );
  const [nextKey, setNextKey] = useState(rows.length);
  const [discount, setDiscount] = useState(initial.discount);
  const [taxPercent, setTaxPercent] = useState(initial.taxPercent);
  const [note, setNote] = useState(initial.note);

  const update = (key: number, patch: Partial<DraftItem>) =>
    setRows((r) => r.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  const add = (kind: string) => {
    setRows((r) => [...r, { ...emptyItem(kind), key: nextKey }]);
    setNextKey(nextKey + 1);
  };

  // Same formula as quoteTotals() on the server.
  const subtotal = rows.reduce((sum, row) => sum + lineTotal(row), 0);
  const off = paise(discount);
  const tax = Math.round(((subtotal - off) * (Math.round(Number(taxPercent)) || 0)) / 100);
  const total = subtotal - off + tax;

  return (
    <div
      className="space-y-4"
      // Enter in a field must not send the quotation by accident.
      onKeyDown={(e) => {
        if (e.key === "Enter" && e.target instanceof HTMLInputElement) e.preventDefault();
      }}
    >
      <ul className="space-y-3">
        {rows.map((row, index) => (
          <li key={row.key} className="grid grid-cols-6 items-end gap-2 rounded-xl border border-stone-200 p-3 sm:grid-cols-12">
            <label className="col-span-6 sm:col-span-2">
              <span className="label">Type</span>
              {/* defaultValue, not value: React's form reset after an action would otherwise show the first option. */}
              <select className="input" name="kind" defaultValue={row.kind} onChange={(e) => update(row.key, { kind: e.target.value })}>
                <option value="LABOUR">Labour</option>
                <option value="PART">Part</option>
              </select>
            </label>
            <label className="col-span-6 sm:col-span-10">
              <span className="label">Description</span>
              <input
                className="input"
                name="description"
                required
                maxLength={120}
                value={row.description}
                placeholder={row.kind === "PART" ? "e.g. Run capacitor" : "e.g. Visit and labour"}
                onChange={(e) => update(row.key, { description: e.target.value })}
              />
            </label>
            <label className="col-span-2 sm:col-span-3">
              <span className="label">Qty</span>
              <input
                className="input"
                name="qty"
                type="number"
                inputMode="numeric"
                min={1}
                max={1000}
                step={1}
                required
                value={row.qty}
                onChange={(e) => update(row.key, { qty: e.target.value })}
              />
            </label>
            <label className="col-span-4 sm:col-span-4">
              <span className="label">Unit price (₹)</span>
              <input
                className="input"
                name="price"
                type="number"
                inputMode="decimal"
                min={0}
                max={1000000}
                step="0.01"
                required
                value={row.price}
                onChange={(e) => update(row.key, { price: e.target.value })}
              />
            </label>
            <p className="col-span-4 self-center text-sm font-semibold sm:col-span-3 sm:text-right">
              {money(lineTotal(row))}
            </p>
            <button
              type="button"
              className="btn-secondary col-span-2 px-2"
              disabled={rows.length === 1}
              aria-label={`Remove item ${index + 1}`}
              onClick={() => setRows((r) => r.filter((x) => x.key !== row.key))}
            >
              Remove
            </button>
          </li>
        ))}
      </ul>

      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-secondary" onClick={() => add("LABOUR")} disabled={rows.length >= 100}>
          + Labour
        </button>
        <button type="button" className="btn-secondary" onClick={() => add("PART")} disabled={rows.length >= 100}>
          + Part
        </button>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <label>
          <span className="label">Discount (₹)</span>
          <input
            className="input"
            name="discount"
            type="number"
            inputMode="decimal"
            min={0}
            step="0.01"
            value={discount}
            placeholder="0"
            onChange={(e) => setDiscount(e.target.value)}
          />
        </label>
        <label>
          <span className="label">Tax (%)</span>
          <input
            className="input"
            name="taxPercent"
            type="number"
            inputMode="numeric"
            min={0}
            max={50}
            step={1}
            value={taxPercent}
            placeholder="0"
            onChange={(e) => setTaxPercent(e.target.value)}
          />
        </label>
      </div>

      <label className="block">
        <span className="label">Note for the customer (optional)</span>
        <textarea className="input" name="note" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>

      <dl className="space-y-1 rounded-xl bg-stone-100 p-3 text-sm" aria-live="polite">
        <div className="flex justify-between">
          <dt>Subtotal</dt>
          <dd>{money(subtotal)}</dd>
        </div>
        {off > 0 && (
          <div className="flex justify-between">
            <dt>Discount</dt>
            <dd>− {money(off)}</dd>
          </div>
        )}
        {tax > 0 && (
          <div className="flex justify-between">
            <dt>Tax</dt>
            <dd>{money(tax)}</dd>
          </div>
        )}
        <div className="flex justify-between text-base font-bold">
          <dt>Total</dt>
          <dd>{money(total)}</dd>
        </div>
      </dl>
    </div>
  );
}
