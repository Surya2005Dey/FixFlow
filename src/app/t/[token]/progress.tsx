// Status stepper and the "what happens next" line.

const STEPS = [
  { label: "Requested", statuses: ["NEW"] },
  { label: "Quoted", statuses: ["QUOTED", "REJECTED"] },
  { label: "Approved", statuses: ["APPROVED"] },
  { label: "Assigned", statuses: ["ASSIGNED"] },
  { label: "On the way", statuses: ["EN_ROUTE"] },
  { label: "Working", statuses: ["IN_PROGRESS"] },
  { label: "Completed", statuses: ["COMPLETED"] },
];

export function Progress({ status, warranty }: { status: string; warranty: boolean }) {
  // Warranty repairs skip the quotation steps.
  const steps = warranty ? STEPS.filter((s) => s.label !== "Quoted" && s.label !== "Approved") : STEPS;
  const current = steps.findIndex((s) => s.statuses.includes(status));
  if (current < 0) return null;
  return (
    <div>
      <ol className="flex gap-1">
        {steps.map((s, i) => (
          <li key={s.label} className="flex-1" aria-current={i === current ? "step" : undefined}>
            <span className={`block h-2 rounded-full ${i <= current ? "bg-brand-500" : "bg-stone-200"}`} />
            <span
              className={`mt-1 hidden text-xs sm:block ${i === current ? "font-semibold text-ink" : "text-stone-500"}`}
            >
              {s.label}
            </span>
          </li>
        ))}
      </ol>
      <p className="mt-2 text-sm font-medium sm:hidden">
        Step {current + 1} of {steps.length}: {steps[current].label}
      </p>
    </div>
  );
}

export function nextStep(status: string, warranty: boolean) {
  switch (status) {
    case "NEW":
      return warranty
        ? "This looks like a warranty repair. We will assign a technician; no quotation is needed."
        : "We have your request. The shop will send you a quotation.";
    case "QUOTED":
      return "Your quotation is ready. Please approve or decline it below.";
    case "REJECTED":
      return "You declined the quotation. The shop can send a revised one.";
    case "APPROVED":
      return "Thank you. We are assigning a technician.";
    case "ASSIGNED":
      return "A technician is assigned. Keep this page handy for the start code.";
    case "EN_ROUTE":
      return "Your technician is on the way. Share the start code at your door.";
    case "IN_PROGRESS":
      return "Work is in progress. Share the finish code only after you check the result.";
    case "COMPLETED":
      return "The job is complete.";
    case "CANCELLED":
      return "This request was cancelled.";
    default:
      return "";
  }
}
