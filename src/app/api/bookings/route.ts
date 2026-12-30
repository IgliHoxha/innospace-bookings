import { after, NextRequest, NextResponse } from "next/server";
import { createBooking, queryBookings, deleteBookings } from "@/lib/db";
import {
  BOOKING_FILTERS,
  BOOKING_PLANS,
  type BookingInput,
  type BookingPlan,
} from "@/lib/types";
import {
  corsHeaders,
  isRequestOriginAllowed,
  requireAllowedOrigin,
} from "@/lib/cors";
import { verifyTurnstile } from "@/lib/turnstile";
import { notifyDeclined, notifyNewBooking } from "@/lib/telegram";
import { acknowledgeBooking, declineOverLimit } from "@/lib/booking-actions";
import { dailyLimit } from "@/lib/daily-limit";
import { requireSession } from "@/lib/api-auth";
import { jsonError } from "@/lib/api-response";
import { bookingDatesError } from "@/lib/booking-dates";
import { parseSort } from "@/lib/sort";

// This route touches the filesystem and node:crypto - force the Node runtime.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** CORS preflight. */
export async function OPTIONS(req: NextRequest) {
  return new NextResponse(null, {
    status: 204,
    headers: corsHeaders(req.headers.get("origin")),
  });
}

/** Public: the website posts a booking here. */
export async function POST(req: NextRequest) {
  const cors = corsHeaders(req.headers.get("origin"));

  // Origin gate: refuse browser requests from origins not on ALLOWED_ORIGINS (a no-op while it is "*").
  if (!isRequestOriginAllowed(req.headers)) {
    return jsonError("Forbidden.", 403, cors);
  }

  try {
    const body = (await req.json()) as Record<string, unknown>;

    // Honeypot: real users never see `company`. A bot that fills it gets a 201, so it won't retry, and nothing is stored.
    if (typeof body.company === "string" && body.company.trim() !== "") {
      console.warn("[bookings] honeypot tripped - dropping submission");
      return NextResponse.json({ ok: true }, { status: 201, headers: cors });
    }

    // Turnstile: a no-op until TURNSTILE_SECRET_KEY is set, then a missing or invalid token is refused.
    const turnstile = await verifyTurnstile(
      typeof body.turnstileToken === "string" ? body.turnstileToken : undefined,
      req.headers.get("cf-connecting-ip") || req.headers.get("x-forwarded-for"),
    );
    if (!turnstile.ok) {
      return jsonError("Verification failed. Please try again.", 403, cors);
    }

    const input = normalize(body);

    if (!input.fullName && !input.email) {
      return jsonError("Missing booking details (name or email).", 400, cors);
    }

    // A present-but-unknown plan is an error; a missing one defaults (see normalize).
    const planRaw = typeof body.plan === "string" ? body.plan.trim() : "";
    if (planRaw && !BOOKING_PLANS.includes(planRaw as BookingPlan)) {
      return jsonError(`Unknown plan: ${planRaw}.`, 400, cors);
    }

    // The website checks these too; here they hold for a request that skips the form.
    const datesError = bookingDatesError(input.plan, input.from, input.to);
    if (datesError) return jsonError(datesError, 400, cors);

    const limit = dailyLimit(input.plan);
    const booking = await createBooking(input, limit);
    // Stored all the same, so the owner sees what the limit turned away.
    const declined = limit !== undefined && booking.status === "cancelled";

    // After the response, so the guest never waits on Telegram or the mailer.
    after(() =>
      Promise.all(
        declined
          ? [notifyDeclined(booking, limit), declineOverLimit(booking, limit)]
          : [notifyNewBooking(booking), acknowledgeBooking(booking)],
      ),
    );

    return NextResponse.json(
      { ok: true, id: booking.id, ...(declined && { declined: true }) },
      { status: 201, headers: cors },
    );
  } catch (err) {
    console.error("[bookings] POST failed:", err);
    return jsonError("Invalid request.", 400, cors);
  }
}

/** Protected: the dashboard fetches a page of the list. Requires a session. */
export async function GET(req: NextRequest) {
  const denied = requireSession(req);
  if (denied) return denied;

  const sp = req.nextUrl.searchParams;
  const status = sp.get("status");

  const page = await queryBookings({
    filter: BOOKING_FILTERS.find((f) => f === status) ?? "all",
    search: sp.get("q") ?? "",
    ...parseSort(sp.get("sort"), sp.get("dir")),
    page: Number(sp.get("page")) || 1,
    pageSize: Number(sp.get("pageSize")) || 25,
  });

  return NextResponse.json({ ok: true, ...page });
}

/** Protected: permanently remove soft-deleted bookings from the DB. */
export async function DELETE(req: NextRequest) {
  const blocked = requireAllowedOrigin(req.headers);
  if (blocked) return blocked;

  const denied = requireSession(req);
  if (denied) return denied;

  const { ids } = (await req.json().catch(() => ({}))) as { ids?: unknown };
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string")) {
    return jsonError("Expected { ids: string[] }.", 400);
  }

  const removed = await deleteBookings(ids as string[]);
  return NextResponse.json({ ok: true, removed });
}

/** The posted fields, trimmed. A blank one is dropped and a missing plan becomes the Day Pass. */
function normalize(body: Record<string, unknown>): BookingInput {
  const str = (v: unknown) =>
    v === undefined || v === null ? undefined : String(v).trim() || undefined;

  const planRaw = str(body.plan);
  const plan: BookingPlan = BOOKING_PLANS.includes(planRaw as BookingPlan)
    ? (planRaw as BookingPlan)
    : "daily-pass";

  return {
    fullName: str(body.fullName),
    email: str(body.email),
    phoneNumber: str(body.phoneNumber),
    plan,
    from: str(body.from),
    to: str(body.to),
    note: str(body.note),
  };
}
