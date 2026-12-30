// How many open bookings of a small room one guest may hold for one day.
import type { BookingPlan } from "./types";

const DAILY_LIMITS: Partial<Record<BookingPlan, number>> = {
  "call-booth": 2,
  "interview-room": 1,
};

/** The most open bookings of `plan` one guest may hold for a day; undefined for a plan with no limit. */
export function dailyLimit(plan: BookingPlan | undefined): number | undefined {
  return plan ? DAILY_LIMITS[plan] : undefined;
}
