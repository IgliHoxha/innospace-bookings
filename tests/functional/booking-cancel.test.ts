// A guest cancelling through their email's link: no session, the token is the authority.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { afterResponse } from "../helpers/after";
import { makeRequest, params, resetApp, sessionToken } from "../helpers/app";
import { sentMessage, stubTelegram } from "../helpers/telegram";

const send = vi.fn().mockResolvedValue({ data: null, error: null });
vi.mock("resend", () => ({
  Resend: class {
    emails = { send };
  },
}));

type Route = typeof import("@/app/api/bookings/[id]/cancel/route");
type Db = typeof import("@/lib/db");
type Links = typeof import("@/lib/guest-cancel");
let route: Route;
let db: Db;
let links: Links;

beforeEach(async () => {
  resetApp();
  db = await import("@/lib/db");
  links = await import("@/lib/guest-cancel");
  route = await import("@/app/api/bookings/[id]/cancel/route");
  vi.stubEnv("RESEND_API_KEY", "re_test");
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

const seed = (from: string = "2026-10-14") =>
  db.createBooking({
    fullName: "Ada Lovelace",
    email: "ada@example.com",
    plan: "daily-pass",
    from,
  });

const answer = (id: string, body: unknown, headers?: Record<string, string>) =>
  route.POST(
    makeRequest(`/api/bookings/${id}/cancel`, {
      method: "POST",
      body,
      headers,
    }),
    params({ id }),
  );

// The owner is told behind the response, so most tests let that work finish.
const cancel = async (id: string, token: unknown = links.cancelToken(id)) => {
  const res = await answer(id, { token });
  await afterResponse();
  return res;
};

const statusOf = async (id: string) => (await db.getBooking(id))?.status;

describe("POST /api/bookings/[id]/cancel (public)", () => {
  it.each(["new", "confirmed"] as const)(
    "cancels a %s booking for the holder of its token, with no session",
    async (was) => {
      const b = await seed();
      await db.updateBookingStatus(b.id, was);
      const res = await cancel(b.id);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, status: "cancelled" });
      expect(await statusOf(b.id)).toBe("cancelled");
    },
  );

  it("emails the guest a receipt for their own cancel, once they have their answer", async () => {
    const b = await seed();
    const res = await answer(b.id, { token: links.cancelToken(b.id) });
    expect(res.status).toBe(200);
    expect(send).not.toHaveBeenCalled();

    await afterResponse();
    expect(send).toHaveBeenCalledTimes(1);
    const mail = send.mock.calls[0][0];
    expect(mail.to).toEqual(["ada@example.com"]);
    expect(mail.subject).toBe(
      "Your Day Pass booking for 14 October 2026 is cancelled",
    );
    expect(mail.html).toContain("Booking cancelled");
    expect(mail.html).toContain("As you asked, your booking at");
    expect(mail.html).toMatch(/Status:<\/span> <span [^>]*>Cancelled</);
    // The owner's cancellation apologises for being full: this one is the guest's own act.
    expect(mail.html).not.toContain("fully booked");
    // Nothing is left to cancel or to put in a calendar.
    expect(mail.html).not.toContain("/cancel/");
    expect(mail.attachments).toBeUndefined();
  });

  it("sends the receipt once: a second click emails nothing more", async () => {
    const b = await seed();
    await cancel(b.id);
    await cancel(b.id);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("sends no receipt for a booking the owner had already cancelled", async () => {
    const b = await seed();
    await db.updateBookingStatus(b.id, "cancelled");
    expect((await cancel(b.id)).status).toBe(200);
    expect(send).not.toHaveBeenCalled();
  });

  it("sends no receipt for a cancel it refused", async () => {
    const wrong = await seed();
    expect((await cancel(wrong.id, "not-the-token")).status).toBe(403);
    const passed = await seed("2026-10-09");
    expect((await cancel(passed.id)).status).toBe(409);
    const deleted = await seed();
    await db.updateBookingStatus(deleted.id, "deleted");
    expect((await cancel(deleted.id)).status).toBe(404);
    expect(send).not.toHaveBeenCalled();
  });

  it("cancels a booking that has no address, with nobody to email", async () => {
    const fetchMock = stubTelegram();
    const b = await db.createBooking({
      fullName: "Walk In",
      plan: "daily-pass",
      from: "2026-10-14",
    });
    expect((await cancel(b.id)).status).toBe(200);
    expect(await statusOf(b.id)).toBe("cancelled");
    expect(send).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("cancels without a receipt while email is switched off", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    const b = await seed();
    expect((await cancel(b.id)).status).toBe(200);
    expect(await statusOf(b.id)).toBe("cancelled");
    expect(send).not.toHaveBeenCalled();
  });

  it("still cancels and still tells the owner when the receipt is refused or the mailer is down", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchMock = stubTelegram();

    send.mockResolvedValueOnce({ data: null, error: { message: "bounced" } });
    const first = await seed();
    expect((await cancel(first.id)).status).toBe(200);

    send.mockRejectedValueOnce(new Error("network down"));
    const second = await seed();
    expect((await cancel(second.id)).status).toBe(200);

    expect(await statusOf(first.id)).toBe("cancelled");
    expect(await statusOf(second.id)).toBe("cancelled");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("still sends the receipt when Telegram cannot be reached", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    stubTelegram();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const b = await seed();
    expect((await cancel(b.id)).status).toBe(200);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a missing token", {}],
    ["an empty token", { token: "" }],
    ["a wrong token", { token: "not-the-token" }],
    ["a token that is no string", { token: 42 }],
  ])("403s %s and leaves the booking alone", async (_what, body) => {
    const b = await seed();
    const res = await answer(b.id, body);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      ok: false,
      error: "This cancellation link is not valid.",
    });
    expect(await statusOf(b.id)).toBe("new");
  });

  it("403s a malformed JSON body", async () => {
    const b = await seed();
    const res = await route.POST(
      makeRequest(`/api/bookings/${b.id}/cancel`, {
        method: "POST",
        rawBody: "{not json",
      }),
      params({ id: b.id }),
    );
    expect(res.status).toBe(403);
    expect(await statusOf(b.id)).toBe("new");
  });

  it("403s another booking's token, so one guest cannot cancel another's", async () => {
    const mine = await seed();
    const theirs = await seed();
    const res = await cancel(theirs.id, links.cancelToken(mine.id));
    expect(res.status).toBe(403);
    expect(await statusOf(theirs.id)).toBe("new");
  });

  it("answers a wrong token the same for a booking that exists and one that does not", async () => {
    const b = await seed();
    const real = await answer(b.id, { token: "nope" });
    const ghost = await answer("ghost", { token: "nope" });
    expect(ghost.status).toBe(real.status);
    expect(await ghost.json()).toEqual(await real.json());
  });

  it("answers a second click with the same 200 and changes nothing", async () => {
    const fetchMock = stubTelegram();
    const b = await seed();
    await cancel(b.id);
    const again = await cancel(b.id);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ ok: true, status: "cancelled" });
    // The owner hears of it once.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("answers 200 for a booking the owner had already cancelled, and tells nobody", async () => {
    const fetchMock = stubTelegram();
    const b = await seed();
    await db.updateBookingStatus(b.id, "cancelled");
    expect((await cancel(b.id)).status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("404s a deleted booking and leaves it deleted", async () => {
    const b = await seed();
    await db.updateBookingStatus(b.id, "deleted");
    const res = await cancel(b.id);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      ok: false,
      error: "Booking not found.",
    });
    expect(await statusOf(b.id)).toBe("deleted");
  });

  it("404s a booking that has been purged, valid token or not", async () => {
    const b = await seed();
    await db.updateBookingStatus(b.id, "deleted");
    await db.deleteBookings([b.id]);
    expect((await cancel(b.id)).status).toBe(404);
  });

  it("409s once the booked dates have passed and keeps the record", async () => {
    const fetchMock = stubTelegram();
    const b = await seed("2026-10-09");
    await db.updateBookingStatus(b.id, "confirmed");
    const res = await cancel(b.id);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      ok: false,
      error: "This booking's dates have already passed.",
    });
    expect(await statusOf(b.id)).toBe("confirmed");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("still cancels on the booked day itself", async () => {
    const b = await seed("2026-10-12");
    expect((await cancel(b.id)).status).toBe(200);
    expect(await statusOf(b.id)).toBe("cancelled");
  });

  it("tells the owner on Telegram, after the guest has their answer", async () => {
    const fetchMock = stubTelegram();
    const b = await seed();
    await db.updateBookingStatus(b.id, "confirmed");

    const res = await answer(b.id, { token: links.cancelToken(b.id) });
    expect(res.status).toBe(200);
    expect(await statusOf(b.id)).toBe("cancelled");
    expect(fetchMock).not.toHaveBeenCalled();

    await afterResponse();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sentMessage(fetchMock).text.split("\n")).toEqual([
      "Cancelled by the guest",
      "",
      "Full name: Ada Lovelace",
      "Email: ada@example.com",
      "Dates: 14 October 2026",
      "Type: Day Pass",
      "Was: confirmed",
      "",
      `https://booking.innospacetirana.com/dashboard#${b.id}`,
    ]);
  });

  it("still cancels when Telegram refuses or cannot be reached", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    stubTelegram({ ok: false, description: "Forbidden" });
    const first = await seed();
    expect((await cancel(first.id)).status).toBe(200);

    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const second = await seed();
    expect((await cancel(second.id)).status).toBe(200);
    expect(await statusOf(second.id)).toBe("cancelled");
  });

  it("cancels without telling anyone while the bot is not configured", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const b = await seed();
    expect((await cancel(b.id)).status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("403s a disallowed origin before it looks at the token", async () => {
    vi.stubEnv("ALLOWED_ORIGINS", "https://app.test");
    const b = await seed();
    const res = await answer(
      b.id,
      { token: links.cancelToken(b.id) },
      { origin: "https://evil.test" },
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ ok: false, error: "Forbidden" });
    expect(await statusOf(b.id)).toBe("new");
  });

  it("lets the cancel page call it: same origin, on no list", async () => {
    vi.stubEnv("ALLOWED_ORIGINS", "https://app.test");
    const b = await seed();
    const res = await route.POST(
      makeRequest(`http://booking.test/api/bookings/${b.id}/cancel`, {
        method: "POST",
        body: { token: links.cancelToken(b.id) },
        headers: { origin: "https://booking.test", host: "booking.test" },
      }),
      params({ id: b.id }),
    );
    expect(res.status).toBe(200);
    expect(await statusOf(b.id)).toBe("cancelled");
  });

  it("cannot be done with a token signed under another secret", async () => {
    const b = await seed();
    vi.stubEnv("AUTH_SECRET", "fixture-signing-b");
    const forged = links.cancelToken(b.id);
    vi.unstubAllEnvs();
    expect((await cancel(b.id, forged)).status).toBe(403);
    expect(await statusOf(b.id)).toBe("new");
  });
});

describe("the cancel button in the confirmation email", () => {
  it("cancels the booking the owner confirmed, and tells the owner it was confirmed", async () => {
    const byId = await import("@/app/api/bookings/[id]/route");
    const b = await seed();
    const confirmed = await byId.PATCH(
      makeRequest(`/api/bookings/${b.id}`, {
        method: "PATCH",
        body: { status: "confirmed" },
        token: sessionToken(),
      }),
      params({ id: b.id }),
    );
    expect(confirmed.status).toBe(200);
    expect(send).toHaveBeenCalledTimes(1);

    const html = send.mock.calls[0][0].html as string;
    const link = /href="([^"]*\/cancel\/[^"]*)"/.exec(html)?.[1] ?? "";
    const url = new URL(link);
    expect(url.pathname).toBe(`/cancel/${b.id}`);

    // The same email puts the booked day in the guest's calendar.
    const [file] = send.mock.calls[0][0].attachments as {
      filename: string;
      content: Buffer;
    }[];
    expect(file.filename).toBe("booking.ics");
    expect(file.content.toString("utf8")).toContain(
      "DTSTART;VALUE=DATE:20261014",
    );
    expect(html).toContain("Add to Google Calendar");

    const fetchMock = stubTelegram();
    const res = await cancel(b.id, url.searchParams.get("t"));
    expect(res.status).toBe(200);
    expect(await statusOf(b.id)).toBe("cancelled");
    expect(sentMessage(fetchMock).text).toContain("Was: confirmed");
    // Their own cancel is answered with a receipt, which offers no second cancel.
    expect(send).toHaveBeenCalledTimes(2);
    const receipt = send.mock.calls[1][0];
    expect(receipt.subject).toBe(
      "Your Day Pass booking for 14 October 2026 is cancelled",
    );
    expect(receipt.html).not.toContain("/cancel/");
    expect(receipt.attachments).toBeUndefined();
  });

  it("is not in the email of a booking the owner cancels", async () => {
    const byId = await import("@/app/api/bookings/[id]/route");
    const b = await seed();
    await byId.PATCH(
      makeRequest(`/api/bookings/${b.id}`, {
        method: "PATCH",
        body: { status: "cancelled" },
        token: sessionToken(),
      }),
      params({ id: b.id }),
    );
    expect(send.mock.calls[0][0].html).not.toContain("/cancel/");
    expect(send.mock.calls[0][0].attachments).toBeUndefined();
  });
});
