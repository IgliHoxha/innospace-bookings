import { after, NextRequest, NextResponse } from "next/server";
import { cancelByGuest, confirmGuestCancel } from "@/lib/booking-actions";
import { jsonError } from "@/lib/api-response";
import { requireAllowedOrigin } from "@/lib/cors";
import { isCancelToken } from "@/lib/guest-cancel";
import { notifyGuestCancelled, sendTelegramMessage } from "@/lib/telegram";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Public: a guest cancels their own booking; the email's token is the authority. */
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

  // A repeated click changed nothing, so it tells nobody.
  if (changed) {
    after(async () => {
      // The guest's receipt and the owner's notice: neither throws, so one cannot fail the other.
      await Promise.all([
        confirmGuestCancel(changed.booking),
        notifyGuestCancelled(changed.booking, changed.was),
      ]);
      // Nobody is at the dashboard for a guest's cancel, so a space still held is said here.
      if (changed.space.kind === "failed") {
        await sendTelegramMessage(changed.space.message);
      }
    });
  }
  return NextResponse.json({ ok: true, status: "cancelled" });
}
