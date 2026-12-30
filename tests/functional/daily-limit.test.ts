// A guest's booking past the daily limit: stored cancelled, with a cancel email and a notice to the owner.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { afterResponse } from "../helpers/after";
import { makeRequest, resetApp } from "../helpers/app";
import { sentMessage, stubTelegram } from "../helpers/telegram";

// Resend is stubbed at the class level, so the real mailer runs up to the send.
const send = vi.fn().mockResolvedValue({ data: null, error: null });
vi.mock("resend", () => ({
  Resend: class {
    emails = { send };
  },
}));

type Route = typeof import("@/app/api/bookings/route");
type Db = typeof import("@/lib/db");
let route: Route;
let db: Db;
let telegram: ReturnType<typeof stubTelegram>;

beforeEach(async () => {
  resetApp();
  send.mockClear();
  db = await import("@/lib/db");
  route = await import("@/app/api/bookings/route");
  vi.stubEnv("RESEND_API_KEY", "re_test");
  telegram = stubTelegram();
  // Monday 12 October 2026, 10:30 in Tirana (08:30 UTC).
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-12T08:30:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const post = async (body: unknown) => {
  const res = await route.POST(
    makeRequest("/api/bookings", { method: "POST", body }),
  );
  await afterResponse();
  return { status: res.status, json: await res.json() };
};

const booth = (hour: string, over: Record<string, unknown> = {}) => ({
  fullName: "Ada Lovelace",
  email: "ada@example.com",
  plan: "call-booth",
  from: `2026-10-13T${hour}:00`,
  to: `2026-10-13T${hour}:30`,
  ...over,
});
const room = (hour: string, over: Record<string, unknown> = {}) =>
  booth(hour, { plan: "interview-room", ...over });

const mails = () =>
  send.mock.calls.map(
    ([mail]) => mail as { to: string[]; subject: string; html: string },
  );
const lastMail = () => mails()[mails().length - 1];
const lastNotice = () => sentMessage(telegram, telegram.mock.calls.length - 1);

describe("POST /api/bookings (daily limit)", () => {
  it("takes a guest's first two call booths of a day and declines the third", async () => {
    expect((await post(booth("09"))).json.declined).toBeUndefined();
    expect((await post(booth("11"))).json.declined).toBeUndefined();

    const third = await post(booth("15"));
    expect(third.status).toBe(201);
    expect(third.json).toEqual({ ok: true, id: third.json.id, declined: true });
    expect((await db.getBooking(third.json.id))?.status).toBe("cancelled");
    expect((await db.queryBookings({ filter: "new" })).total).toBe(2);
  });

  it("emails the declined guest a cancellation that names the limit", async () => {
    await post(booth("09"));
    await post(booth("11"));
    await post(booth("15"));

    expect(mails()).toHaveLength(3);
    expect(lastMail().to).toEqual(["ada@example.com"]);
    expect(lastMail().subject).toBe("Update on your Innospace booking");
    expect(lastMail().html).toContain("Booking cancelled");
    expect(lastMail().html).toContain("Hello Ada,");
    expect(lastMail().html).toContain(
      "a guest can hold 2 call booth bookings a day, and you already have 2 for 13 October 2026.",
    );
    expect(lastMail().html).not.toContain("it is not confirmed yet");
    expect(lastMail().html).not.toContain("fully booked");
  });

  it("tells the owner what was declined, without asking for an answer", async () => {
    await post(booth("09"));
    await post(booth("11"));
    const third = await post(booth("15"));

    expect(telegram).toHaveBeenCalledTimes(3);
    const notice = lastNotice();
    expect(notice.text).toContain(
      "Declined automatically: over the daily limit",
    );
    expect(notice.text).toContain("Full name: Ada Lovelace");
    expect(notice.text).toContain("Type: Call Booth");
    expect(notice.text).toContain("Limit: 2 a day for one guest");
    expect(notice.text.endsWith(`/dashboard#${third.json.id}`)).toBe(true);
    expect(notice.reply_markup).toBeUndefined();
  });

  it("declines a guest's second interview room of a day", async () => {
    expect((await post(room("09"))).json.declined).toBeUndefined();
    const second = await post(room("14"));
    expect(second.json.declined).toBe(true);
    expect(lastMail().html).toContain(
      "a guest can hold one interview room booking a day, and you already have one for 13 October 2026.",
    );
    expect(lastNotice().text).toContain("Limit: 1 a day for one guest");
  });

  it("counts the booth and the room apart, so a guest can hold both limits at once", async () => {
    await post(booth("09"));
    await post(booth("11"));
    expect((await post(room("13"))).json.declined).toBeUndefined();
    expect((await db.queryBookings({ filter: "new" })).total).toBe(3);
  });

  it("takes the same guest on another day and another guest on the same day", async () => {
    await post(room("09"));
    const nextDay = room("09", {
      from: "2026-10-14T09:00",
      to: "2026-10-14T10:00",
    });
    expect((await post(nextDay)).json.declined).toBeUndefined();
    const other = room("11", { email: "grace@example.com" });
    expect((await post(other)).json.declined).toBeUndefined();
  });

  it("frees the day again once the earlier booking is cancelled", async () => {
    const first = await post(room("09"));
    await db.updateBookingStatus(first.json.id, "cancelled");
    expect((await post(room("14"))).json.declined).toBeUndefined();
  });

  it("puts no limit on the passes or the event room", async () => {
    const pass = {
      fullName: "Ada Lovelace",
      email: "ada@example.com",
      plan: "weekly-pass",
      from: "2026-10-13",
      to: "2026-10-20",
    };
    for (let i = 0; i < 3; i += 1) {
      expect((await post(pass)).json.declined).toBeUndefined();
    }
    const hall = booth("09", { plan: "event-room", to: "2026-10-13T12:00" });
    for (let i = 0; i < 3; i += 1) {
      expect((await post(hall)).json.declined).toBeUndefined();
    }
    expect((await db.queryBookings({ filter: "cancelled" })).total).toBe(0);
  });

  it("still stores the declined booking when the email and the notice both fail", async () => {
    await post(room("09"));
    send.mockRejectedValueOnce(new Error("mailer down"));
    telegram.mockRejectedValueOnce(new Error("telegram down"));
    vi.spyOn(console, "error").mockImplementation(() => {});

    const second = await post(room("14"));
    expect(second.status).toBe(201);
    expect(second.json.declined).toBe(true);
    expect((await db.getBooking(second.json.id))?.status).toBe("cancelled");
  });
});
