import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";
import { currentUser, homeFor } from "@/lib/auth";
import { logout } from "./auth-actions";

export const metadata: Metadata = {
  title: "FixFlow — service and maintenance management",
  description: "Request repairs, approve quotations, track your technician and keep every appliance's service history.",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const user = await currentUser();
  const links =
    user?.role === "ADMIN"
      ? [
          ["/admin", "Jobs"],
          ["/admin/technicians", "Technicians"],
          ["/admin/analytics", "Analytics"],
          ["/admin/outbox", "Outbox"],
        ]
      : user?.role === "TECHNICIAN"
        ? [["/tech", "My jobs"]]
        : [
            ["/request", "Book a repair"],
            ...(user ? [["/my", "My requests"]] : []),
          ];
  return (
    <html lang="en">
      <body className="flex flex-col">
        <header className="border-b border-stone-200 bg-white">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-5 gap-y-2 px-4 py-3 sm:px-6">
            <Link href={user ? homeFor(user.role) : "/"} className="text-xl font-extrabold tracking-tight">
              Fix<span className="text-brand-600">Flow</span>
            </Link>
            <nav className="flex flex-wrap items-center gap-4 text-sm font-medium text-stone-600">
              {links.map(([href, label]) => (
                <Link key={href} href={href} className="hover:text-brand-700">
                  {label}
                </Link>
              ))}
            </nav>
            <div className="ml-auto flex items-center gap-3 text-sm">
              {user ? (
                <form action={logout} className="flex items-center gap-3">
                  <span className="hidden text-stone-500 sm:inline">{user.name}</span>
                  <Link href="/account" className="font-medium text-stone-600 hover:text-brand-700" data-testid="account-link">
                    Account
                  </Link>
                  <button className="btn-secondary">Sign out</button>
                </form>
              ) : (
                <Link href="/login" className="btn-secondary">
                  Sign in
                </Link>
              )}
            </div>
          </div>
        </header>
        <main className="flex-1">{children}</main>
        <footer className="border-t border-stone-200 py-5 text-center text-xs text-stone-500">
          FixFlow — every repair tracked, proven and remembered.
        </footer>
      </body>
    </html>
  );
}
