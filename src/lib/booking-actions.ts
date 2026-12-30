// What the dashboard's Confirm, Cancel and Delete do, in one place so a Telegram reply does exactly the same.
import {
  cancelOpenBooking,
  getBooking,
  setBookingSpace,
  updateBookingStatus,
} from "./db";
import {
  sendBookingReceivedEmail,
  sendCustomerStatusEmail,
  sendCancelNoticeEmail,
} from "./email";
import { getContactFromEnv } from "./env-app";
import { guestCancelState, type GuestCancelState } from "./guest-cancel";
import {
  holdsSpace,
  releaseSpace,
  reserveSpace,
  type SpaceOutcome,
} from "./scheduler";
import { dailyLimitBody, type CancelledBy } from "./templates";
import type { Booking, BookingStatus } from "./types";

export interface StatusChange {
  booking: Booking;
  /** True only when a confirm/cancel email was accepted for delivery. */
  emailed: boolean;
  /** What the scheduler did about the booking's booth or room. */
  space: SpaceOutcome;
  /** Why nothing changed: the scheduler has no space free. `booking` is then as it was. */
  refused?: string;
}

/** Gives back the space of a booking that stops being confirmed; a failed try keeps its name, so the next change tries again. */
async function giveBackSpace(before: Booking): Promise<SpaceOutcome> {
  if (before.status !== "confirmed" && !before.space)
    return { kind: "skipped" };
  const outcome = await releaseSpace(before);
  if (outcome.kind === "released" && before.space) {
    await setBookingSpace(before.id, null);
  }
  return outcome;
}

/** Sets the status, holds or gives back the scheduler's space, and emails the customer on confirm or cancel; `emailBody` replaces the template. Null if missing. */
export async function changeBookingStatus(
  id: string,
  status: BookingStatus,
  emailBody?: string,
): Promise<StatusChange | null> {
  const before = await getBooking(id);
  if (!before) return null;

  // The space comes first: a confirmation must not promise a booth that is taken.
  let space: SpaceOutcome = { kind: "skipped" };
  if (status === "confirmed") {
    space = await reserveSpace(before);
    if (space.kind === "taken") {
      return { booking: before, emailed: false, space, refused: space.message };
    }
  }

  let booking = await updateBookingStatus(id, status);
  if (!booking) return null;
  if (space.kind === "reserved") {
    booking = (await setBookingSpace(id, space.space)) ?? booking;
  } else if (status !== "confirmed") {
    space = await giveBackSpace(before);
    if (space.kind === "released") booking = { ...booking, space: undefined };
  }

  // A failed email never undoes the change or fails the caller.
  let emailed = false;
  if (status === "confirmed" || status === "cancelled") {
    try {
      emailed = await sendCustomerStatusEmail(booking, status, emailBody);
    } catch (err) {
      console.error("[bookings] customer status email failed:", err);
    }
  }
  return { booking, emailed, space };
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

/** Emails the guest that the daily limit declined their booking. Never throws: it runs behind a response. */
export async function declineOverLimit(
  booking: Booking,
  limit: number,
): Promise<boolean> {
  try {
    const body = dailyLimitBody(booking, getContactFromEnv(), limit);
    return await sendCustomerStatusEmail(booking, "cancelled", body);
  } catch (err) {
    console.error("[bookings] daily limit email failed:", err);
    return false;
  }
}

export interface GuestCancel {
  /** Where the booking stands afterwards. */
  state: GuestCancelState;
  /** Set only when this call cancelled it; `space` is what the scheduler did about its booth or room. */
  changed?: { booking: Booking; was: BookingStatus; space: SpaceOutcome };
}

/** A guest's cancel by email link. Only an open booking changes, and its scheduler space is given back; the caller sends the receipt. */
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
  const space = await giveBackSpace(before);
  return {
    state: "cancelled",
    changed: {
      booking:
        space.kind === "released" ? { ...booking, space: undefined } : booking,
      was: before.status,
      space,
    },
  };
}

/** Emails the guest that the booking is cancelled, as their own act or an admin's. Never throws: it runs behind a response. */
export async function confirmCancel(
  booking: Booking,
  by: CancelledBy = "guest",
): Promise<boolean> {
  try {
    return await sendCancelNoticeEmail(booking, by);
  } catch (err) {
    console.error("[bookings] cancel notice failed:", err);
    return false;
  }
}

/** The scheduler cancelled the space itself, so the booking follows with no call back; the caller sends the notice. Null when nothing changed. */
export async function cancelByScheduler(id: string): Promise<Booking | null> {
  const before = await getBooking(id);
  // Only a confirmed booking of a space holds anything over there.
  if (!before || before.status !== "confirmed" || !holdsSpace(before.plan)) {
    return null;
  }
  const booking = await cancelOpenBooking(id);
  if (!booking) return null;
  await setBookingSpace(id, null);
  // The name stays on what is returned, so the notice can say which space it was.
  return { ...booking, space: before.space };
}
