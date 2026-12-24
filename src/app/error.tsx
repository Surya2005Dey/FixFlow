"use client";

export default function ErrorPage({ reset }: { error: Error; reset: () => void }) {
  return (
    <div className="container-page max-w-md">
      <div className="card">
        <h1 className="h1">That did not go through</h1>
        <p className="mt-2 text-sm text-stone-600">
          Your sign-in or phone check may have expired, or the connection dropped. Reload the page, sign in or verify
          your number again, and then retry.
        </p>
        <div className="mt-4 flex flex-wrap gap-3">
          <button type="button" className="btn" onClick={() => window.location.reload()}>
            Reload the page
          </button>
          <button type="button" className="btn-secondary" onClick={reset}>
            Try again
          </button>
        </div>
      </div>
    </div>
  );
}
