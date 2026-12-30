import { after, NextRequest, NextResponse } from "next/server";
import { cancelByScheduler, confirmCancel } from "@/lib/booking-actions";
import { jsonError } from "@/lib/api-response";
import { isScheduler } from "@/lib/scheduler";
import { notifySchedulerCancelled } from "@/lib/telegram";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The scheduler's call when a booking's space was cancelled over there; its key is the authority. */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  if (!isScheduler(req.headers.get("authorization"))) {
    return jsonError("Unauthorized", 401);
  }

  const { id } = await params;
  const { by } = (await req.json().catch(() => ({}))) as { by?: unknown };
  const changed = await cancelByScheduler(id);

  // A booking that was not confirmed any more changed nothing, so it tells nobody.
  if (changed) {
    const who = by === "guest" ? "guest" : "admin";
    // The guest hears it from here as well as from the scheduler; neither half throws.
    after(() =>
      Promise.all([
        confirmCancel(changed, who),
        notifySchedulerCancelled(changed, who),
      ]),
    );
  }
  return NextResponse.json({ ok: true, cancelled: !!changed });
}
