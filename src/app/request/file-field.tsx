"use client";

import { useState } from "react";

const MB = 1024 * 1024;

/** Photo/video picker that warns before a too-large upload is sent. The server checks again. */
export function FileField() {
  const [error, setError] = useState("");
  return (
    <label className="block">
      <span className="label">Photos or videos of the problem (optional)</span>
      <input
        className="input file:mr-3 file:rounded-lg file:border-0 file:bg-brand-50 file:px-3 file:py-1 file:font-semibold file:text-brand-700"
        type="file"
        name="files"
        multiple
        accept="image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime"
        onChange={(e) => {
          const files = Array.from(e.currentTarget.files ?? []);
          const message =
            files.length > 5
              ? "Choose at most 5 files."
              : files.some((f) => f.size > 25 * MB)
                ? "Each file must be 25 MB or smaller."
                : files.reduce((s, f) => s + f.size, 0) > 50 * MB
                  ? "All files together must be 50 MB or smaller."
                  : "";
          // Blocks submitting until the selection is fixed.
          e.currentTarget.setCustomValidity(message);
          setError(message);
        }}
      />
      <span className="muted mt-1 block">Up to 5 files, 25 MB each, 50 MB in total.</span>
      {error && (
        <span role="alert" className="mt-1 block text-sm text-rose-700">
          {error}
        </span>
      )}
    </label>
  );
}
