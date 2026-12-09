// The email a guest gets for a new request: sent behind the response, never at the booking's cost.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { afterResponse } from "../helpers/after";
import { makeRequest, params, resetApp } from "../helpers/app";
import { SEND_URL, stubTelegram } from "../helpers/telegram";

// Resend is stubbed at the class level, so the real mailer runs up to the send.
const send = vi.fn().mockResolvedValue({ data: null, error: null });
vi.mock("resend", () => ({
  Resend: class {
    emails = { send };
  },
}));

type Route = typeof import("@/app/api/bookings/route");
type Cancel = typeof import("@/app/api/bookings/[id]/cancel/route");
type Db = typeof import("@/lib/db");
let route: Route;
let cancel: Cancel;
let db: Db;

beforeEach(async () => {
  resetApp();
  db = await import("@/lib/db");
  route = await import("@/app/api/bookings/route");
  cancel = await import("@/app/api/bookings/[id]/cancel/route");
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

const answer = (body: unknown) =>
  route.POST(makeRequest("/api/bookings", { method: "POST", body }));

// The email goes out behind the response, so most tests let that work finish.
const post = async (body: unknown) => {
  const res = await answer(body);
  await afterResponse();
  return res;
};

const good = {
  fullName: "Ada Lovelace",
  email: "ada@example.com",
  plan: "daily-pass",
  from: "2026-10-14",
  to: "2026-10-14",
};
const total = async () => (await db.queryBookings()).total;
const mail = () =>
  send.mock.calls[0][0] as { to: string[]; subject: string; html: string };

describe("POST /api/bookings (received email)", () => {
  it("emails the guest that the request arrived and is not confirmed yet", async () => {
    const res = await post(good);
    expect(res.status).toBe(201);
    expect(send).toHaveBeenCalledTimes(1);
    expect(mail().to).toEqual(["ada@example.com"]);
    expect(mail().subject).toBe(
      "Your Day Pass request for 14 October 2026 is awaiting confirmation",
    );
    expect(mail().html).toContain("Hi Ada,");
    expect(mail().html).toContain("it is not confirmed yet");
  });

  it("shows the booking's status and a cancel button", async () => {
    await post(good);
    expect(mail().html).toMatch(
      /Status:<\/span> <span [^>]*>Awaiting confirmation</,
    );
    expect(mail().html).toMatch(/>Cancel booking<\/a>/);
  });

  it("leaves the booking new: the email decides nothing", async () => {
    const { id } = (await (await post(good)).json()) as { id: string };
    expect((await db.getBooking(id))?.status).toBe("new");
  });

  it("answers the guest before the email is sent", async () => {
    const res = await answer(good);
    expect(res.status).toBe(201);
    expect(await total()).toBe(1);
    expect(send).not.toHaveBeenCalled();

    await afterResponse();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("sends the owner's Telegram alert as well, each once", async () => {
    const fetchMock = stubTelegram();
    await post(good);
    expect(send).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(SEND_URL);
  });

  it("still alerts the owner when the email cannot be sent", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchMock = stubTelegram();
    send.mockRejectedValueOnce(new Error("network down"));
    const res = await post(good);
    expect(res.status).toBe(201);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await total()).toBe(1);
  });

  it("still emails the guest when Telegram cannot be reached", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    stubTelegram();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    await post(good);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("still 201s and stores the booking when Resend rejects the email", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    send.mockResolvedValueOnce({ data: null, error: { message: "bounced" } });
    const res = await post(good);
    expect(res.status).toBe(201);
    expect(await total()).toBe(1);
  });

  it("stores a request that left no address and emails nobody", async () => {
    const res = await post({ fullName: "Walk In", plan: "daily-pass" });
    expect(res.status).toBe(201);
    expect(await total()).toBe(1);
    expect(send).not.toHaveBeenCalled();
  });

  it("sends nothing while the mail key is unset", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    const res = await post(good);
    expect(res.status).toBe(201);
    expect(send).not.toHaveBeenCalled();
  });

  it("does not email for a honeypot submission", async () => {
    const res = await post({ ...good, company: "Acme Bots" });
    expect(res.status).toBe(201);
    expect(send).not.toHaveBeenCalled();
  });

  it("does not email for a request it refuses", async () => {
    expect((await post({ ...good, plan: "penthouse" })).status).toBe(400);
    expect((await post({ ...good, from: "2026-10-01" })).status).toBe(400);
    vi.stubEnv("TURNSTILE_SECRET_KEY", "fixture-turnstile");
    expect((await post(good)).status).toBe(403);
    expect(send).not.toHaveBeenCalled();
  });

  it("carries a link whose token the cancel route accepts for that booking", async () => {
    const { id } = (await (await post(good)).json()) as { id: string };
    const link = /href="([^"]*\/cancel\/[^"]*)"/.exec(mail().html)?.[1] ?? "";
    const url = new URL(link);
    expect(url.pathname).toBe(`/cancel/${id}`);

    const res = await cancel.POST(
      makeRequest(`/api/bookings/${id}/cancel`, {
        method: "POST",
        body: { token: url.searchParams.get("t") },
      }),
      params({ id }),
    );
    expect(res.status).toBe(200);
    expect((await db.getBooking(id))?.status).toBe("cancelled");
  });
});
