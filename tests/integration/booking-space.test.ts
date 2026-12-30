// A booth or meeting-room booking and the space the scheduler holds for it, through the real database.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadDb } from "../helpers/app";
import { version5File } from "../helpers/legacy-db";
import {
  DOWN,
  schedulerCalls,
  stubScheduler,
  TAKEN,
} from "../helpers/scheduler";
import { NOT_RELEASED_MESSAGE, UNREACHABLE_MESSAGE } from "@/lib/scheduler";
import type { BookingPlan } from "@/lib/types";

const send = vi.fn().mockResolvedValue({ data: null, error: null });
vi.mock("resend", () => ({
  Resend: class {
    emails = { send };
  },
}));

type Db = Awaited<ReturnType<typeof loadDb>>;
type Actions = typeof import("@/lib/booking-actions");
let db: Db;
let actions: Actions;

beforeEach(async () => {
  db = await loadDb();
  actions = await import("@/lib/booking-actions");
  vi.stubEnv("RESEND_API_KEY", "re_test");
  // Monday 11 January 2027, 10:30 in Tirana.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-11T09:30:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const seed = (plan: BookingPlan = "call-booth") =>
  db.createBooking({
    fullName: "Ada Lovelace",
    email: "ada@example.com",
    plan,
    from: "2027-01-12T10:00",
    to: "2027-01-12T12:00",
  });

describe("the space column", () => {
  it("is unset on a new booking, and set and cleared by setBookingSpace", async () => {
    const b = await seed();
    expect(b.space).toBeUndefined();
    expect((await db.setBookingSpace(b.id, "Booth 2"))?.space).toBe("Booth 2");
    expect((await db.getBooking(b.id))?.space).toBe("Booth 2");
    expect((await db.queryBookings()).bookings[0].space).toBe("Booth 2");
    expect((await db.setBookingSpace(b.id, null))?.space).toBeUndefined();
    expect(await db.setBookingSpace("nope", "Booth 2")).toBeNull();
  });

  it("is added to a file made before it, keeping the rows", async () => {
    const { resetApp } = await import("../helpers/app");
    resetApp();
    version5File([{ id: "old", fullName: "Kept", email: "kept@example.com" }]);
    const fresh = await import("@/lib/db");
    const kept = await fresh.getBooking("old");
    expect(kept).toMatchObject({ fullName: "Kept", email: "kept@example.com" });
    expect(kept?.space).toBeUndefined();
    expect((await fresh.setBookingSpace("old", "Booth 1"))?.space).toBe(
      "Booth 1",
    );
  });
});

describe("confirming", () => {
  it.each(["call-booth", "interview-room"] as const)(
    "reserves the %s, names the space on the booking and emails the guest",
    async (plan) => {
      const fetchMock = stubScheduler();
      const b = await seed(plan);
      const changed = await actions.changeBookingStatus(b.id, "confirmed");

      expect(changed?.refused).toBeUndefined();
      expect(changed?.space).toEqual({ kind: "reserved", space: "Booth 2" });
      expect(changed?.booking).toEqual({
        ...b,
        status: "confirmed",
        space: "Booth 2",
      });
      expect(await db.getBooking(b.id)).toEqual(changed?.booking);
      expect(schedulerCalls(fetchMock)).toEqual([
        expect.objectContaining({
          method: "PUT",
          ref: b.id,
          body: expect.objectContaining({
            space: plan,
            startsAt: "2027-01-12T10:00",
            endsAt: "2027-01-12T12:00",
            fullName: "Ada Lovelace",
            email: "ada@example.com",
          }),
        }),
      ]);
      expect(send).toHaveBeenCalledTimes(1);
    },
  );

  it("refuses when no space is free: nothing is confirmed, stored or sent", async () => {
    stubScheduler(TAKEN);
    const b = await seed();
    const changed = await actions.changeBookingStatus(b.id, "confirmed");

    expect(changed?.refused).toBe("None of the 3 spaces is free at that time.");
    expect(changed?.booking).toEqual(b);
    expect(changed?.emailed).toBe(false);
    expect(await db.getBooking(b.id)).toEqual(b);
    expect(send).not.toHaveBeenCalled();
  });

  it("still confirms and emails when the scheduler cannot be reached, and says so", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    stubScheduler(DOWN);
    const b = await seed();
    const changed = await actions.changeBookingStatus(b.id, "confirmed");

    expect(changed?.refused).toBeUndefined();
    expect(changed?.space).toEqual({
      kind: "failed",
      message: UNREACHABLE_MESSAGE,
    });
    expect(changed?.booking.status).toBe("confirmed");
    expect(changed?.booking.space).toBeUndefined();
    expect(changed?.emailed).toBe(true);
  });

  it("calls nobody for a pass, or while the link is off", async () => {
    const fetchMock = stubScheduler();
    const pass = await seed("daily-pass");
    expect(
      (await actions.changeBookingStatus(pass.id, "confirmed"))?.space,
    ).toEqual({ kind: "skipped" });

    vi.stubEnv("SCHEDULER_API_KEY", "");
    const booth = await seed();
    const changed = await actions.changeBookingStatus(booth.id, "confirmed");
    expect(changed?.space).toEqual({ kind: "skipped" });
    expect(changed?.booking.status).toBe("confirmed");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("a confirmed booking that stops being confirmed", () => {
  it.each(["cancelled", "deleted", "new"] as const)(
    "gives its space back when set to %s",
    async (status) => {
      const fetchMock = stubScheduler();
      const b = await seed();
      await actions.changeBookingStatus(b.id, "confirmed");

      const changed = await actions.changeBookingStatus(b.id, status);
      expect(changed?.space).toEqual({ kind: "released" });
      expect(changed?.booking.status).toBe(status);
      expect(changed?.booking.space).toBeUndefined();
      expect((await db.getBooking(b.id))?.space).toBeUndefined();
      expect(schedulerCalls(fetchMock).map((c) => c.method)).toEqual([
        "PUT",
        "DELETE",
      ]);
    },
  );

  it("releases one confirmed before the link stored any name", async () => {
    const fetchMock = stubScheduler();
    const b = await seed();
    await db.updateBookingStatus(b.id, "confirmed");
    const changed = await actions.changeBookingStatus(b.id, "cancelled");
    expect(changed?.space).toEqual({ kind: "released" });
    expect(schedulerCalls(fetchMock).map((c) => c.method)).toEqual(["DELETE"]);
  });

  it("keeps the name when the release fails, so the next change tries again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchMock = stubScheduler();
    const b = await seed();
    await actions.changeBookingStatus(b.id, "confirmed");

    stubScheduler(DOWN);
    const cancelled = await actions.changeBookingStatus(b.id, "cancelled");
    expect(cancelled?.space).toEqual({
      kind: "failed",
      message: NOT_RELEASED_MESSAGE,
    });
    expect(cancelled?.booking).toMatchObject({
      status: "cancelled",
      space: "Booth 2",
    });
    expect(cancelled?.emailed).toBe(true);

    const again = stubScheduler();
    const deleted = await actions.changeBookingStatus(b.id, "deleted");
    expect(deleted?.space).toEqual({ kind: "released" });
    expect((await db.getBooking(b.id))?.space).toBeUndefined();
    expect(schedulerCalls(again).map((c) => c.method)).toEqual(["DELETE"]);
    expect(schedulerCalls(fetchMock)).toHaveLength(1);
  });

  it("calls nobody for a booking that was never confirmed", async () => {
    const fetchMock = stubScheduler();
    const b = await seed();
    const changed = await actions.changeBookingStatus(b.id, "cancelled");
    expect(changed?.space).toEqual({ kind: "skipped" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reserves afresh when a cancelled booking is confirmed again", async () => {
    const fetchMock = stubScheduler();
    const b = await seed();
    await actions.changeBookingStatus(b.id, "confirmed");
    await actions.changeBookingStatus(b.id, "cancelled");
    const back = await actions.changeBookingStatus(b.id, "confirmed");
    expect(back?.booking.space).toBe("Booth 2");
    expect(schedulerCalls(fetchMock).map((c) => c.method)).toEqual([
      "PUT",
      "DELETE",
      "PUT",
    ]);
  });
});

describe("a guest's own cancel", () => {
  it("gives back the space of a confirmed booking", async () => {
    const fetchMock = stubScheduler();
    const b = await seed();
    await actions.changeBookingStatus(b.id, "confirmed");

    const { state, changed } = await actions.cancelByGuest(b.id);
    expect(state).toBe("cancelled");
    expect(changed?.space).toEqual({ kind: "released" });
    expect(changed?.booking.space).toBeUndefined();
    expect((await db.getBooking(b.id))?.space).toBeUndefined();
    expect(schedulerCalls(fetchMock).map((c) => c.method)).toEqual([
      "PUT",
      "DELETE",
    ]);
  });

  it("calls nobody for a request that was still new", async () => {
    const fetchMock = stubScheduler();
    const b = await seed();
    const { changed } = await actions.cancelByGuest(b.id);
    expect(changed?.space).toEqual({ kind: "skipped" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("still cancels when the scheduler cannot be reached, and reports it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    stubScheduler();
    const b = await seed();
    await actions.changeBookingStatus(b.id, "confirmed");
    stubScheduler(DOWN);
    const { state, changed } = await actions.cancelByGuest(b.id);
    expect(state).toBe("cancelled");
    expect(changed?.space.kind).toBe("failed");
    expect((await db.getBooking(b.id))?.status).toBe("cancelled");
  });
});
