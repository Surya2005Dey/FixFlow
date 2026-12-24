import { liveStamp } from "@/lib/live";
import { LivePoller } from "./live-poller";

/** Keeps the page up to date. Pass `token` on customer pages. */
export async function LiveRefresh({ token }: { token?: string }) {
  const stamp = await liveStamp(token);
  return stamp === null ? null : <LivePoller token={token} stamp={stamp} />;
}
