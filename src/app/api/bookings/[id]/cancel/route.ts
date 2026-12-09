import { after, NextRequest, NextResponse } from "next/server";
import { cancelByGuest } from "@/lib/booking-actions";
import { jsonError } from "@/lib/api-response";
import { requireAllowedOrigin } from "@/lib/cors";
import { isCancelToken } from "@/lib/guest-cancel";
import { notifyGuestCancelled } from "@/lib/telegram";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Public: a guest cancels their own booking. No session: the token from their email is the authority. */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const blocked = requireAllowedOrigin(req.headers);
  if (blocked) return blocked;

  const { id } = await params;
  const { token } = (await req.json().catch(() => ({}))) as { token?: unknown };
  if (!isCancelToken(id, token)) {
    return jsonError("This cancellation link is not valid.", 403);
  }

  const { state, changed } = await cancelByGuest(id);
  if (state === "gone") return jsonError("Booking not found.", 404);
  if (state === "ended") {
    return jsonError("This booking's dates have already passed.", 409);
  }

  // Told once the guest has their answer; a repeated click changed nothing and tells nobody.
  if (changed) {
    after(() => notifyGuestCancelled(changed.booking, changed.was));
  }
  return NextResponse.json({ ok: true, status: "cancelled" });
}
