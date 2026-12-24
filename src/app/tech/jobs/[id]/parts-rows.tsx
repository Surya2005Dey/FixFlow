"use client";

import { useRef, useState } from "react";

type Row = { key: number; name: string; qty: string; serialNo: string };

/** Add/remove rows for the parts used on a job. Submits partName, partQty and partSerial. */
export function PartsRows() {
  const [rows, setRows] = useState<Row[]>([]);
  const nextKey = useRef(0);

  const add = () => setRows((r) => [...r, { key: nextKey.current++, name: "", qty: "1", serialNo: "" }]);
  const change = (key: number, patch: Partial<Row>) =>
    setRows((r) => r.map((row) => (row.key === key ? { ...row, ...patch } : row)));

  return (
    <fieldset className="space-y-2">
      <legend className="label">Parts used</legend>
      {rows.map((row, i) => (
        <div key={row.key} className="space-y-2 rounded-xl border border-stone-200 p-3">
          <input
            name="partName"
            className="input"
            placeholder="Part name"
            aria-label={`Part ${i + 1} name`}
            maxLength={100}
            value={row.name}
            onChange={(e) => change(row.key, { name: e.target.value })}
          />
          <div className="flex gap-2">
            <input
              name="partQty"
              type="number"
              inputMode="numeric"
              min={1}
              max={1000}
              required
              className="input !w-20"
              aria-label={`Part ${i + 1} quantity`}
              value={row.qty}
              onChange={(e) => change(row.key, { qty: e.target.value })}
            />
            <input
              name="partSerial"
              className="input"
              placeholder="Serial no. (optional)"
              aria-label={`Part ${i + 1} serial number`}
              maxLength={60}
              value={row.serialNo}
              onChange={(e) => change(row.key, { serialNo: e.target.value })}
            />
          </div>
          <button
            type="button"
            className="text-sm font-semibold text-rose-700"
            onClick={() => setRows((r) => r.filter((x) => x.key !== row.key))}
          >
            Remove part
          </button>
        </div>
      ))}
      {rows.length < 30 && (
        <button type="button" className="btn-secondary w-full" onClick={add}>
          + Add part
        </button>
      )}
    </fieldset>
  );
}
