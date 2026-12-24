"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";

const EVERY = 4_000;
const WHEN_QUIET = 20_000; // after five minutes without any change
const QUIET_AFTER = 5 * 60_000;

/** Asks for the page's fingerprint while the tab is in view and refreshes the data when it changes. */
export function LivePoller({ token, stamp }: { token?: string; stamp: string }) {
  const router = useRouter();
  const seen = useRef(stamp);

  // A fresh render already shows what this fingerprint describes.
  useEffect(() => {
    seen.current = stamp;
  }, [stamp]);

  useEffect(() => {
    const url = token ? `/api/live?t=${encodeURIComponent(token)}` : "/api/live";
    let timer: ReturnType<typeof setTimeout>;
    let busy = false;
    let stopped = false;
    let changedAt = Date.now();

    const check = async () => {
      clearTimeout(timer);
      if (busy || stopped) return;
      busy = true;
      try {
        if (document.visibilityState === "visible") {
          const res = await fetch(url, { cache: "no-store" });
          const v = res.ok ? ((await res.json()) as { v: string }).v : null;
          if (v && v !== seen.current && !stopped) {
            seen.current = v;
            changedAt = Date.now();
            router.refresh();
          }
        }
      } catch {
        // Offline for a moment: the next round tries again.
      }
      busy = false;
      if (!stopped) timer = setTimeout(check, Date.now() - changedAt > QUIET_AFTER ? WHEN_QUIET : EVERY);
    };

    check(); // straight away: something may have changed while the page was loading
    document.addEventListener("visibilitychange", check);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [token, router]);
  return null;
}
