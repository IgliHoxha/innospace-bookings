"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/** The one interactive part of the cancel page: posts the cancellation, then lets the server page show the result. */
export default function CancelButton({
  id,
  token,
}: {
  id: string;
  token: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function cancel() {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(
        `/api/bookings/${encodeURIComponent(id)}/cancel`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token }),
        },
      );
      if (res.ok) {
        // Stays busy: the refreshed page replaces this button with the outcome.
        router.refresh();
        return;
      }
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      setError(data.error || "We could not cancel the booking.");
    } catch {
      setError("We could not reach the server. Please try again.");
    }
    setBusy(false);
  }

  return (
    <>
      {error && <p className="error">{error}</p>}
      <button
        className="btn danger"
        type="button"
        onClick={cancel}
        disabled={busy}
      >
        {busy ? "Cancelling…" : "Cancel booking"}
      </button>
    </>
  );
}
