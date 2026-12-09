// A guest's own cancellation: the signed email link and when it still works. Server-only.
import { createHmac } from "crypto";
import { safeEqual } from "./auth";
import { hasEnded, zonedDay } from "./datetime";
import { appBaseUrl, requireEnv } from "./env-app";
import type { Booking } from "./types";

/** Signs a booking's cancel link, so it cancels that booking and no other. */
export function cancelToken(id: string): string {
  // The prefix keeps it apart from a session token under the same secret.
  return createHmac("sha256", requireEnv("AUTH_SECRET"))
    .update(`cancel:${id}`)
    .digest("base64url");
}

export function isCancelToken(id: string, token: unknown): boolean {
  return (
    typeof token === "string" && !!token && safeEqual(token, cancelToken(id))
  );
}

/** The page the email's button opens. It only asks, so a mail scanner changes nothing. */
export function cancelUrl(id: string): string {
  return `${appBaseUrl()}/cancel/${encodeURIComponent(id)}?t=${cancelToken(id)}`;
}

/** "open": cancellable. "ended": its dates have passed. "gone": missing or deleted. */
export type GuestCancelState = "open" | "cancelled" | "ended" | "gone";

// The booked days are Tirana's; the server runs in UTC.
const ZONE = "Europe/Tirane";

/** What the cancel link can still do for a booking at `now`. */
export function guestCancelState(
  booking: Booking | null,
  now: Date = new Date(),
): GuestCancelState {
  if (!booking || booking.status === "deleted") return "gone";
  if (booking.status === "cancelled") return "cancelled";
  // A past visit stays on record.
  const today = zonedDay(now, ZONE).ymd;
  return hasEnded(booking.from, booking.to, today) ? "ended" : "open";
}
