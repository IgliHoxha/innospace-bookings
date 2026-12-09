import type { Metadata } from "next";
import { getBooking } from "@/lib/db";
import { getContactFromEnv } from "@/lib/env-app";
import {
  guestCancelState,
  isCancelToken,
  type GuestCancelState,
} from "@/lib/guest-cancel";
import { bookingSummary } from "@/lib/templates";
import CancelButton from "./CancelButton";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Cancel booking" };

// What the guest reads for each state the link can find its booking in.
const COPY: Record<GuestCancelState, { title: string; text: string }> = {
  open: {
    title: "Cancel this booking?",
    text: "If you can no longer come, cancel it here and we will free the place.",
  },
  cancelled: {
    title: "Booking cancelled",
    text: "This booking is cancelled. You are welcome to book again whenever suits you.",
  },
  ended: {
    title: "This booking has passed",
    text: "Its dates are behind us, so there is nothing left to cancel.",
  },
  gone: {
    title: "Booking not found",
    text: "This link no longer leads to a booking. If you need help, reply to our email.",
  },
};

/** Public: the page the email's "Cancel booking" button opens. It only asks; the button on it does the cancelling. */
export default async function CancelPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ t?: string | string[] }>;
}) {
  const { id } = await params;
  const { t: token } = await searchParams;

  // A wrong token learns nothing, not even whether the booking exists.
  const booking = isCancelToken(id, token) ? await getBooking(id) : null;
  const state = guestCancelState(booking);
  const { title, text } = COPY[state];
  const { org } = getContactFromEnv();

  return (
    <div className="login-wrap">
      <main className="login-card cancel-card">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className="login-logo" src="/logo.svg" alt={org} />
        <h1>{title}</h1>
        {booking && state !== "gone" && (
          <dl className="cancel-summary">
            {bookingSummary(booking).map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>
                  {label === "Status" ? (
                    <span className={`badge ${booking.status}`}>{value}</span>
                  ) : (
                    value
                  )}
                </dd>
              </div>
            ))}
          </dl>
        )}
        <p>{text}</p>
        {state === "open" && typeof token === "string" && (
          <CancelButton id={id} token={token} />
        )}
      </main>
    </div>
  );
}
