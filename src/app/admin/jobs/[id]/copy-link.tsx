"use client";

import { useRef, useState } from "react";

export function CopyLink({ url }: { url: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState("");

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setMessage("Link copied.");
    } catch {
      // The clipboard is blocked on plain http (for example over the local network).
      input.current?.select();
      setMessage("Copy the selected link.");
    }
  }

  return (
    <div className="space-y-2">
      <input
        ref={input}
        className="input"
        readOnly
        value={url}
        aria-label="Tracking link"
        onFocus={(e) => e.currentTarget.select()}
      />
      <button type="button" className="btn-secondary w-full" onClick={copy}>
        Copy tracking link
      </button>
      <p role="status" className="muted">
        {message}
      </p>
    </div>
  );
}
