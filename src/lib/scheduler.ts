// Holds a booth or the meeting room on the scheduler's board for a confirmed booking. Off unless its URL and key are both set.
import { safeEqual } from "./auth";
import { optionalEnv } from "./env-app";
import { bookingTypeLabel } from "./templates";
import type { Booking, BookingPlan } from "./types";

/** The plans that are a space on the scheduler's board, named there by their slug. */
export const SPACE_PLANS = [
  "call-booth",
  "interview-room",
] as const satisfies readonly BookingPlan[];

/** What the scheduler did for a booking. "taken" refuses a confirmation; "failed" never does. */
export type SpaceOutcome =
  | { kind: "skipped" }
  | { kind: "reserved"; space: string }
  | { kind: "released" }
  | { kind: "taken"; message: string }
  | { kind: "failed"; message: string };

// The scheduler's machine may have to resume first, so this is longer than a notice's wait.
const TIMEOUT_MS = 10_000;
const TIMED = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

export const NO_TIMES_MESSAGE =
  "The space was not reserved on the scheduler: the booking has no start and end time.";
export const UNREACHABLE_MESSAGE =
  "The space was not reserved on the scheduler, which could not be reached. Reserve it there by hand.";
export const NOT_RELEASED_MESSAGE =
  "The space is still reserved on the scheduler, which could not be reached. Cancel it there by hand.";
const TAKEN_FALLBACK = "No space is free at that time.";

const SKIPPED: SpaceOutcome = { kind: "skipped" };

export function holdsSpace(plan: BookingPlan | undefined): boolean {
  return (SPACE_PLANS as readonly (string | undefined)[]).includes(plan);
}

/** Where the scheduler is and the key it knows this service by; null switches the feature off. */
function scheduler(): { url: string; key: string } | null {
  const url = optionalEnv("SCHEDULER_API_URL")?.replace(/\/+$/, "");
  const key = optionalEnv("SCHEDULER_API_KEY");
  return url && key ? { url, key } : null;
}

const BEARER = /^Bearer (\S+)$/;

/** True for a call carrying the scheduler's key; false for everyone while no key is set. */
export function isScheduler(authorization: string | null): boolean {
  const expected = optionalEnv("SCHEDULER_API_KEY");
  const given = BEARER.exec(authorization ?? "")?.[1];
  return !!expected && !!given && safeEqual(given, expected);
}

async function call(
  booking: Pick<Booking, "id">,
  method: "PUT" | "DELETE",
  body?: unknown,
): Promise<{ status: number; json: Record<string, unknown> } | null> {
  const config = scheduler();
  if (!config) return null;
  const res = await fetch(
    `${config.url}/api/partner/reservations/${encodeURIComponent(booking.id)}`,
    {
      method,
      headers: {
        Authorization: `Bearer ${config.key}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    },
  );
  const json: unknown = await res.json().catch(() => null);
  return {
    status: res.status,
    json:
      json && typeof json === "object" ? (json as Record<string, unknown>) : {},
  };
}

const said = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() ? v.trim() : undefined;

/** Reserves the booking's space, confirmed at once; asking twice for one booking holds one space. Never throws. */
export async function reserveSpace(booking: Booking): Promise<SpaceOutcome> {
  if (!holdsSpace(booking.plan) || !scheduler()) return SKIPPED;
  const { from, to } = booking;
  if (!from || !to || !TIMED.test(from) || !TIMED.test(to)) {
    return { kind: "failed", message: NO_TIMES_MESSAGE };
  }

  try {
    const answer = await call(booking, "PUT", {
      space: booking.plan,
      startsAt: from.slice(0, 16),
      endsAt: to.slice(0, 16),
      fullName: booking.fullName,
      email: booking.email,
      note: `Website booking: ${bookingTypeLabel(booking)}`,
    });
    if (!answer) return SKIPPED;
    const { status, json } = answer;
    if (json.ok === true && (status === 200 || status === 201)) {
      return { kind: "reserved", space: said(json.booth) ?? "Reserved" };
    }
    if (status === 409) {
      return { kind: "taken", message: said(json.error) ?? TAKEN_FALLBACK };
    }
    console.error("[scheduler] reserving was refused:", status, json.error);
    const why = said(json.error) ?? `it answered ${status}`;
    return {
      kind: "failed",
      message: `The space was not reserved on the scheduler (${why}). Reserve it there by hand.`,
    };
  } catch (err) {
    console.error("[scheduler] reserving failed:", err);
    return { kind: "failed", message: UNREACHABLE_MESSAGE };
  }
}

/** Gives back whatever the booking holds on the scheduler; holding nothing is a release too. Never throws. */
export async function releaseSpace(booking: Booking): Promise<SpaceOutcome> {
  if (!holdsSpace(booking.plan) || !scheduler()) return SKIPPED;
  try {
    const answer = await call(booking, "DELETE");
    if (!answer) return SKIPPED;
    if (answer.json.ok === true) return { kind: "released" };
    console.error("[scheduler] releasing was refused:", answer.status);
  } catch (err) {
    console.error("[scheduler] releasing failed:", err);
  }
  return { kind: "failed", message: NOT_RELEASED_MESSAGE };
}
