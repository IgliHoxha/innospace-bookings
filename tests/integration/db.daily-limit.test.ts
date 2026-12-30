// The daily limit as the database applies it: which bookings count against a guest's day.
import { beforeEach, describe, expect, it } from "vitest";
import { loadDb } from "../helpers/app";
import type { BookingInput } from "@/lib/types";

type Db = Awaited<ReturnType<typeof loadDb>>;
let db: Db;

beforeEach(async () => {
  db = await loadDb();
});

const booth = (over: Partial<BookingInput> = {}): BookingInput => ({
  fullName: "Ada",
  email: "ada@example.com",
  plan: "call-booth",
  from: "2026-10-13T09:00",
  to: "2026-10-13T10:00",
  ...over,
});

const statusOf = async (input: BookingInput, limit?: number) =>
  (await db.createBooking(input, limit)).status;

describe("createBooking with a daily limit", () => {
  it("stores the bookings up to the limit as new and the next one cancelled", async () => {
    expect(await statusOf(booth(), 2)).toBe("new");
    expect(await statusOf(booth({ from: "2026-10-13T11:00" }), 2)).toBe("new");
    expect(await statusOf(booth({ from: "2026-10-13T15:00" }), 2)).toBe(
      "cancelled",
    );
  });

  it("keeps everything about the declined booking", async () => {
    await db.createBooking(booth(), 1);
    const declined = await db.createBooking(booth({ note: "second" }), 1);
    expect(await db.getBooking(declined.id)).toMatchObject({
      status: "cancelled",
      email: "ada@example.com",
      plan: "call-booth",
      from: "2026-10-13T09:00",
      note: "second",
    });
  });

  it("counts a confirmed booking and forgets a cancelled or deleted one", async () => {
    const first = await db.createBooking(booth(), 1);
    await db.updateBookingStatus(first.id, "confirmed");
    expect(await statusOf(booth(), 1)).toBe("cancelled");

    await db.updateBookingStatus(first.id, "cancelled");
    const second = await db.createBooking(booth(), 1);
    expect(second.status).toBe("new");

    await db.updateBookingStatus(second.id, "deleted");
    expect(await statusOf(booth(), 1)).toBe("new");
  });

  it("does not count the bookings the limit itself declined", async () => {
    await db.createBooking(booth(), 1);
    expect(await statusOf(booth(), 1)).toBe("cancelled");
    expect(await statusOf(booth(), 1)).toBe("cancelled");
    expect((await db.queryBookings({ filter: "new" })).total).toBe(1);
  });

  it("counts each day, each plan and each guest on their own", async () => {
    await db.createBooking(booth(), 1);
    expect(await statusOf(booth({ from: "2026-10-14T09:00" }), 1)).toBe("new");
    expect(await statusOf(booth({ plan: "interview-room" }), 1)).toBe("new");
    expect(await statusOf(booth({ email: "grace@example.com" }), 1)).toBe(
      "new",
    );
  });

  it("knows a guest by their address whatever its casing", async () => {
    await db.createBooking(booth(), 1);
    expect(await statusOf(booth({ email: " ADA@Example.com " }), 1)).toBe(
      "cancelled",
    );
  });

  it("cannot tell guests without an address apart, so limits none of them", async () => {
    const anonymous = booth({ email: undefined });
    expect(await statusOf(anonymous, 1)).toBe("new");
    expect(await statusOf(anonymous, 1)).toBe("new");
  });

  it("limits nothing without a limit or without a start day", async () => {
    expect(await statusOf(booth())).toBe("new");
    expect(await statusOf(booth())).toBe("new");
    const dateless = booth({ email: "grace@example.com", from: undefined });
    expect(await statusOf(dateless, 1)).toBe("new");
    expect(await statusOf(dateless, 1)).toBe("new");
  });
});
