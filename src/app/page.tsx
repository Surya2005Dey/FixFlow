import type { Metadata } from "next";
import Link from "next/link";
import { CATEGORIES } from "@/lib/constants";

export const metadata: Metadata = {
  title: "FixFlow — book a repair and track every step",
  description:
    "Book AC, laptop, electrical, appliance and plumbing repairs. Approve the price before work starts, track your technician and keep a warranty record.",
};

const PROBLEMS = [
  { pain: "“Where is your technician?”", fix: "A live status page shows where your job stands." },
  { pain: "“You said ₹800, now it is ₹2,500.”", fix: "Every price is written down and approved by you first." },
  { pain: "“He says the job is done. It is not.”", fix: "A job cannot be closed without your finish code." },
  { pain: "“You repaired this last month.”", fix: "Service history and warranty are saved per appliance." },
];

const DIFFERENCES = [
  {
    title: "No app, no password",
    text: "Book once and get a private tracking link. Track, approve, rate and download documents from your phone browser.",
    icon: "M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1",
  },
  {
    title: "Two-code proof of work",
    text: "You give a start code when the technician arrives and a finish code when the work is done. No code, no start and no closure.",
    icon: "M12 3 4 6v6c0 5 3.500 7.500 8 9 4.500-1.500 8-4 8-9V6l-8-3Zm-3.500 9 2.500 2.500 4.500-5",
  },
  {
    title: "No-surprise billing",
    text: "Work cannot start without your approval. Extra work needs a new quotation, and the invoice comes only from what you approved.",
    icon: "M6 3h12v18l-3-2-3 2-3-2-3 2V3Zm3 5h6m-6 4h6",
  },
  {
    title: "Appliance QR passport",
    text: "A sticker on your appliance holds its repair history and warranty. Scan it to report a problem in seconds.",
    icon: "M4 4h6v6H4V4Zm10 0h6v6h-6V4ZM4 14h6v6H4v-6Zm10 0h3v3h-3v-3Zm6 3v3h-3",
  },
];

const STEPS = [
  { title: "Book", text: "Describe the problem and add photos or a short video." },
  { title: "Approve the price", text: "Read the itemised quotation. Approve or decline it." },
  { title: "Meet your technician", text: "See who is coming and follow the status." },
  { title: "Share the two codes", text: "One to start the work, one to close it." },
  { title: "Pay and keep the record", text: "Get the invoice, service report and warranty date." },
];

const SERVICES: Record<(typeof CATEGORIES)[number], { text: string; icon: string }> = {
  AC: { text: "Cooling, gas refill, cleaning, installation", icon: "M3 5h18v8H3V5Zm3 5h12M8 16v3m4-3v4m4-4v3" },
  Laptop: { text: "Screen, battery, keyboard, slow or dead", icon: "M5 5h14v10H5V5Zm-3 14h20l-2-3H4l-2 3Z" },
  Electrical: { text: "Wiring, switches, fans, power faults", icon: "M13 2 5 14h6l-1 8 9-13h-6l0-7Z" },
  Appliance: { text: "Fridge, washing machine, microwave", icon: "M6 3h12v18H6V3Zm0 7h12M9 6v2m0 5v3" },
  Plumbing: { text: "Leaks, taps, pipes, motors", icon: "M12 3s6 7 6 11a6 6 0 0 1-12 0c0-4 6-11 6-11Z" },
  Other: { text: "Something else that needs fixing", icon: "M14 6a4 4 0 0 0 5 5l-9 9a2.800 2.800 0 0 1-4-4l9-9a4 4 0 0 0-1-1Z" },
};

function Icon({ d, className = "size-6" }: { d: string; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d={d} />
    </svg>
  );
}

/** A drawing of the tracking page, made with plain markup. */
function TrackingPreview() {
  return (
    <div aria-hidden="true" className="mx-auto w-full max-w-sm">
      <div className="card shadow-xl">
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm font-semibold">AC not cooling</p>
          <span className="badge bg-violet-100 text-violet-800">On the way</span>
        </div>
        <div className="mt-4 flex gap-1">
          {[0, 1, 2, 3, 4, 5, 6].map((i) => (
            <span key={i} className={`h-1.5 flex-1 rounded-full ${i <= 4 ? "bg-brand-500" : "bg-stone-200"}`} />
          ))}
        </div>
        <div className="mt-4 rounded-xl border border-dashed border-brand-500 bg-brand-50 p-4 text-center">
          <p className="text-xs font-semibold tracking-wide text-brand-700 uppercase">Start code (example)</p>
          <p className="mt-1 font-mono text-3xl font-bold tracking-[0.4em]">••••</p>
        </div>
        <div className="mt-4 space-y-2 text-sm">
          <div className="flex justify-between text-stone-600">
            <span>Approved quotation</span>
            <span className="font-semibold text-ink">₹1,450</span>
          </div>
          <div className="flex justify-between text-stone-600">
            <span>Warranty after repair</span>
            <span className="font-semibold text-ink">90 days</span>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function HomePage() {
  return (
    <div>
      <section className="bg-gradient-to-b from-brand-50 to-stone-50">
        <div className="container-page grid items-center gap-10 py-12 sm:py-16 lg:grid-cols-2">
          <div>
            <span className="badge bg-brand-100 text-brand-700">Repairs you can see and prove</span>
            <h1 className="mt-4 text-4xl leading-tight font-extrabold tracking-tight sm:text-5xl">
              Book a repair. Know the price, the person and the progress.
            </h1>
            <p className="mt-4 max-w-xl text-lg text-stone-600">
              AC, laptop, electrical, appliance and plumbing service without the endless phone calls and lost WhatsApp
              messages.
            </p>
            <div className="mt-6 flex flex-col gap-3 sm:flex-row">
              <Link href="/request" className="btn px-6 py-3 text-base">
                Book a repair
              </Link>
              <a href="#how" className="btn-secondary px-6 py-3 text-base">
                See how it works
              </a>
            </div>
            <p className="muted mt-3">No account needed. A one-time code protects the price approval and visit codes.</p>
          </div>
          <TrackingPreview />
        </div>
      </section>

      <section className="container-page py-12">
        <h2 className="h1">The usual repair headache</h2>
        <p className="muted mt-1 max-w-2xl">
          Most service shops run on calls and chats, so requests get forgotten, prices get disputed and nobody remembers
          what was repaired.
        </p>
        <ul className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {PROBLEMS.map((p) => (
            <li key={p.pain} className="card">
              <p className="font-semibold">{p.pain}</p>
              <p className="muted mt-3 border-t border-stone-100 pt-3">{p.fix}</p>
            </li>
          ))}
        </ul>
      </section>

      <section className="bg-white">
        <div className="container-page py-12">
          <h2 className="h1">What makes FixFlow different</h2>
          <p className="muted mt-1">Other tools record jobs. FixFlow also proves them.</p>
          <ul className="mt-6 grid gap-4 sm:grid-cols-2">
            {DIFFERENCES.map((d) => (
              <li key={d.title} className="card flex gap-4">
                <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-700">
                  <Icon d={d.icon} />
                </span>
                <div>
                  <h3 className="h2">{d.title}</h3>
                  <p className="muted mt-1">{d.text}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section id="how" className="container-page scroll-mt-4 py-12">
        <h2 className="h1">How it works</h2>
        <ol className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
          {STEPS.map((s, i) => (
            <li key={s.title} className="card">
              <span className="flex size-9 items-center justify-center rounded-full bg-brand-600 text-sm font-bold text-white">
                {i + 1}
              </span>
              <h3 className="mt-3 font-semibold">{s.title}</h3>
              <p className="muted mt-1">{s.text}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="container-page py-12">
        <h2 className="h1">What can we fix?</h2>
        <ul className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3">
          {CATEGORIES.map((c) => (
            <li key={c}>
              <Link
                href={`/request?category=${c}`}
                className="card flex h-full flex-col gap-2 transition hover:border-brand-500"
              >
                <span className="text-brand-700">
                  <Icon d={SERVICES[c].icon} className="size-8" />
                </span>
                <span className="font-semibold">{c}</span>
                <span className="muted">{SERVICES[c].text}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <section className="container-page pb-14">
        <div className="rounded-3xl bg-ink px-6 py-10 text-center text-white">
          <h2 className="text-2xl font-bold sm:text-3xl">Something broken?</h2>
          <p className="mx-auto mt-2 max-w-md text-stone-300">
            Send the request now and follow every step from your private tracking page.
          </p>
          <Link href="/request" className="btn mt-5 px-6 py-3 text-base">
            Book a repair
          </Link>
        </div>
      </section>
    </div>
  );
}
