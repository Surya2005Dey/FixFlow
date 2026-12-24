import type { Metadata } from "next";
import { LiveRefresh } from "@/components/live-refresh";
import { requireRole } from "@/lib/auth";
import { formatDateTime } from "@/lib/constants";
import { db } from "@/lib/db";
import { appUrl } from "@/lib/notify";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Email outbox — FixFlow" };

const TONE: Record<string, string> = {
  LOGGED: "bg-stone-200 text-stone-700",
  SENT: "bg-emerald-100 text-emerald-800",
  FAILED: "bg-rose-100 text-rose-800",
};

/** Makes this app's own links (tracking page, job page) clickable. Other text stays plain. */
function Body({ text }: { text: string }) {
  const base = appUrl().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // With one capture group, split() puts the matched links at the odd positions.
  const parts = text.split(new RegExp(`(${base}/[\\w\\-./]*)`));
  return (
    <pre className="mt-3 rounded-xl bg-stone-50 p-3 font-sans text-sm break-words whitespace-pre-wrap">
      {parts.map((part, i) =>
        i % 2 ? (
          <a key={i} href={part} className="font-medium text-brand-700 underline">
            {part}
          </a>
        ) : (
          part
        ),
      )}
    </pre>
  );
}

export default async function OutboxPage() {
  await requireRole("ADMIN");
  const emails = await db.emailLog.findMany({ orderBy: { createdAt: "desc" }, take: 100 });
  const smtp = !!process.env.SMTP_HOST;

  return (
    <div className="container-page space-y-4">
      <LiveRefresh />
      <div>
        <h1 className="h1">Email outbox</h1>
        <p className="muted">The latest 100 emails FixFlow has written. Click one to read it.</p>
      </div>

      <p className={`rounded-xl px-4 py-3 text-sm ${smtp ? "bg-emerald-50 text-emerald-800" : "bg-amber-50 text-amber-800"}`}>
        {smtp ? (
          <>
            An SMTP server is configured, so new emails are sent and also recorded here. <strong>Failed</strong> means the
            mail server rejected it or could not be reached.
          </>
        ) : (
          <>
            <strong>No email is being delivered.</strong> Messages are only logged here until the <code>SMTP_HOST</code>,{" "}
            <code>SMTP_PORT</code>, <code>SMTP_USER</code>, <code>SMTP_PASS</code> and <code>SMTP_FROM</code> settings
            are filled in <code>.env</code> and the server is restarted.
          </>
        )}
      </p>

      {emails.length === 0 ? (
        <p className="card muted">No emails yet. They appear here when a request is raised or updated.</p>
      ) : (
        <ul className="space-y-2">
          {emails.map((e) => (
            <li key={e.id} className="card">
              <details>
                <summary className="cursor-pointer">
                  <span className={`badge mr-2 ${TONE[e.status] ?? TONE.LOGGED}`}>{e.status.toLowerCase()}</span>
                  <span className="text-sm font-semibold break-words">{e.subject}</span>
                  <span className="mt-1 block text-xs break-all text-stone-500">
                    To {e.to} · {formatDateTime(e.createdAt)}
                  </span>
                </summary>
                <Body text={e.body} />
              </details>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
