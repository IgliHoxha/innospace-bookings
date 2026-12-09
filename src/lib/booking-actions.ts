// What the dashboard's Confirm, Cancel and Delete do, in one place so a Telegram reply does exactly the same.
import { cancelOpenBooking, getBooking, updateBookingStatus } from "./db";
import { sendBookingReceivedEmail, sendCustomerStatusEmail } from "./email";
import { guestCancelState, type GuestCancelState } from "./guest-cancel";
import type { Booking, BookingStatus } from "./types";

export interface StatusChange {
  booking: Booking;
  /** True only when a confirm/cancel email was accepted for delivery. */
  emailed: boolean;
}

/** Sets the status and emails the customer on confirm or cancel; `emailBody` replaces the template. Null if missing. */
export async function changeBookingStatus(
  id: string,
  status: BookingStatus,
  emailBody?: string,
): Promise<StatusChange | null> {
  const booking = await updateBookingStatus(id, status);
  if (!booking) return null;

  // A failed email never undoes the change or fails the caller.
  let emailed = false;
  if (status === "confirmed" || status === "cancelled") {
    try {
      emailed = await sendCustomerStatusEmail(booking, status, emailBody);
    } catch (err) {
      console.error("[bookings] customer status email failed:", err);
    }
  }
  return { booking, emailed };
}

/** Emails the guest that their request arrived. Never throws: it runs behind a response. */
export async function acknowledgeBooking(booking: Booking): Promise<boolean> {
  try {
    return await sendBookingReceivedEmail(booking);
  } catch (err) {
    console.error("[bookings] received email failed:", err);
    return false;
  }
}

export interface GuestCancel {
  /** Where the booking stands afterwards. */
  state: GuestCancelState;
  /** Set only when this call cancelled it. */
  changed?: { booking: Booking; was: BookingStatus };
}

/** A guest's cancel by email link. Only an open booking changes; no email is sent. */
export async function cancelByGuest(
  id: string,
  now: Date = new Date(),
): Promise<GuestCancel> {
  const before = await getBooking(id);
  const state = guestCancelState(before, now);
  if (!before || state !== "open") return { state };

  const booking = await cancelOpenBooking(id);
  // The owner got there first: report where it stands now.
  if (!booking) return { state: guestCancelState(await getBooking(id), now) };
  return { state: "cancelled", changed: { booking, was: before.status } };
}
