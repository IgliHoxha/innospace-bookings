// The scheduler's call when a booking's space was cancelled on its side: the booking follows.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { afterResponse } from "../helpers/after";
import { makeRequest, params, resetApp, sessionToken } from "../helpers/app";
import { SCHEDULER_KEY } from "../helpers/fixtures";
import { schedulerCalls, stubScheduler } from "../helpers/scheduler";
import { SEND_URL, stubTelegram } from "../helpers/telegram";

vi.mock("@/lib/email", () => ({
  sendCustomerStatusEmail: vi.fn().mockResolvedValue(true),
  sendCancelNoticeEmail: vi.fn().mockResolvedValue(true),
}));

type Route = typeof import("@/app/api/scheduler/cancel/[id]/route");
type ById = typeof import("@/app/api/bookings/[id]/route");
type Db = typeof import("@/lib/db");
type Email = typeof import("@/lib/email");
type FetchMock = ReturnType<typeof stubScheduler>;
let route: Route;
let byId: ById;
let db: Db;
let email: Email;

beforeEach(async () => {
  resetApp();
  db = await import("@/lib/db");
  email = await import("@/lib/email");
  vi.mocked(email.sendCancelNoticeEmail).mockClear();
  route = await import("@/app/api/scheduler/cancel/[id]/route");
  byId = await import("@/app/api/bookings/[id]/route");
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

const KEY = { authorization: `Bearer ${SCHEDULER_KEY}` };

const call = async (
  id: string,
  body: unknown = { by: "guest" },
  headers: Record<string, string> = KEY,
) => {
  const res = await route.POST(
    makeRequest(`/api/scheduler/cancel/${id}`, {
      method: "POST",
      body,
      headers,
    }),
    params({ id }),
  );
  await afterResponse();
  return res;
};

/** A booth booking the owner confirmed, so the scheduler holds Booth 2 for it. */
async function confirmed(plan = "call-booth"): Promise<string> {
  const { id } = await db.createBooking({
    fullName: "Ada Lovelace",
    email: "ada@example.com",
    plan: plan as "call-booth",
    from: "2027-01-12T10:00",
    to: "2027-01-12T12:00",
  });
  const res = await byId.PATCH(
    makeRequest(`/api/bookings/${id}`, {
      method: "PATCH",
      body: { status: "confirmed" },
      token: sessionToken(),
    }),
    params({ id }),
  );
  expect(res.status).toBe(200);
  await afterResponse();
  return id;
}

const telegramTexts = (fetchMock: FetchMock): string[] =>
  fetchMock.mock.calls
    .filter(([url]) => url === SEND_URL)
    .map(([, init]) => JSON.parse((init as RequestInit).body as string).text);

/** The link and the owner's chat, both switched on over one stubbed fetch. */
function stubBoth(): FetchMock {
  stubTelegram();
  return stubScheduler();
}

describe("POST /api/scheduler/cancel/[id]", () => {
  it("401s without the key, with a wrong one, and with a dashboard session in its place", async () => {
    stubBoth();
    const id = await confirmed();
    for (const res of [
      await call(id, {}, {}),
      await call(id, {}, { authorization: "Bearer wrong" }),
      await call(id, {}, { authorization: SCHEDULER_KEY }),
      await route.POST(
        makeRequest(`/api/scheduler/cancel/${id}`, {
          method: "POST",
          body: {},
          token: sessionToken(),
        }),
        params({ id }),
      ),
    ]) {
      expect(res.status).toBe(401);
    }
    expect((await db.getBooking(id))?.status).toBe("confirmed");
  });

  it("401s everyone while no key is set, so the route is shut with the link off", async () => {
    stubBoth();
    const id = await confirmed();
    vi.stubEnv("SCHEDULER_API_KEY", "");
    expect((await call(id)).status).toBe(401);
    expect((await db.getBooking(id))?.status).toBe("confirmed");
  });

  it("cancels the confirmed booking and forgets its space", async () => {
    stubBoth();
    const id = await confirmed();
    expect((await db.getBooking(id))?.space).toBe("Booth 2");

    const res = await call(id);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, cancelled: true });
    const after = await db.getBooking(id);
    expect(after?.status).toBe("cancelled");
    expect(after?.space).toBeUndefined();
  });

  it("does not call the scheduler back", async () => {
    const fetchMock = stubBoth();
    const id = await confirmed();
    const before = schedulerCalls(fetchMock).length;

    await call(id);
    expect(schedulerCalls(fetchMock)).toHaveLength(before);
  });

  it.each([
    [{ by: "guest" }, "guest"],
    [{ by: "admin" }, "admin"],
    [{}, "admin"],
    ["not json at all", "admin"],
  ])(
    "emails the guest this service's own notice beside the scheduler's, given %j",
    async (body, by) => {
      stubBoth();
      const id = await confirmed();
      vi.mocked(email.sendCustomerStatusEmail).mockClear();

      await call(id, body);
      expect(email.sendCancelNoticeEmail).toHaveBeenCalledTimes(1);
      const [booking, who] = vi.mocked(email.sendCancelNoticeEmail).mock
        .calls[0];
      expect(booking).toMatchObject({
        id,
        email: "ada@example.com",
        status: "cancelled",
      });
      expect(who).toBe(by);
      // The dashboard's "fully booked" cancellation is not this one.
      expect(email.sendCustomerStatusEmail).not.toHaveBeenCalled();
    },
  );

  it("sends the notice behind the response, so the scheduler never waits on the mailer", async () => {
    stubBoth();
    const id = await confirmed();
    const res = await route.POST(
      makeRequest(`/api/scheduler/cancel/${id}`, {
        method: "POST",
        body: { by: "guest" },
        headers: KEY,
      }),
      params({ id }),
    );
    expect(res.status).toBe(200);
    expect(email.sendCancelNoticeEmail).not.toHaveBeenCalled();
    await afterResponse();
    expect(email.sendCancelNoticeEmail).toHaveBeenCalledTimes(1);
  });

  it("still cancels and still tells the owner when the mailer fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchMock = stubBoth();
    const id = await confirmed();
    vi.mocked(email.sendCancelNoticeEmail).mockRejectedValueOnce(
      new Error("network down"),
    );

    const res = await call(id);
    expect(res.status).toBe(200);
    expect((await db.getBooking(id))?.status).toBe("cancelled");
    expect(telegramTexts(fetchMock).pop()).toContain(
      "Cancelled on the scheduler by the guest",
    );
  });

  it.each([
    [{ by: "guest" }, "Cancelled on the scheduler by the guest"],
    [{ by: "admin" }, "Cancelled on the scheduler by the admin"],
    [{}, "Cancelled on the scheduler by the admin"],
    ["not json at all", "Cancelled on the scheduler by the admin"],
  ])("tells the owner who cancelled it, given %j", async (body, title) => {
    const fetchMock = stubBoth();
    const id = await confirmed();
    await call(id, body);
    const text = telegramTexts(fetchMock).pop() as string;
    expect(text.startsWith(title)).toBe(true);
    expect(text).toContain("Full name: Ada Lovelace");
    expect(text).toContain("Type: Call Booth");
    expect(text).toContain("Space: Booth 2");
    expect(text.endsWith(`/dashboard#${id}`)).toBe(true);
  });

  it("changes nothing and tells nobody when asked twice", async () => {
    const fetchMock = stubBoth();
    const id = await confirmed();
    await call(id);
    const told = telegramTexts(fetchMock).length;

    const again = await call(id);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ ok: true, cancelled: false });
    expect(telegramTexts(fetchMock)).toHaveLength(told);
    expect(email.sendCancelNoticeEmail).toHaveBeenCalledTimes(1);
  });

  it("leaves alone a booking that is new, deleted, unknown or not a space", async () => {
    stubBoth();
    const fresh = await db.createBooking({
      fullName: "Grace",
      plan: "call-booth",
      from: "2027-01-12T10:00",
      to: "2027-01-12T11:00",
    });
    const removed = await confirmed();
    await db.updateBookingStatus(removed, "deleted");
    const pass = await db.createBooking({
      fullName: "Lin",
      plan: "weekly-pass",
    });
    await db.updateBookingStatus(pass.id, "confirmed");

    for (const id of [fresh.id, removed, pass.id, "no-such-booking"]) {
      const res = await call(id);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, cancelled: false });
    }
    expect((await db.getBooking(fresh.id))?.status).toBe("new");
    expect((await db.getBooking(removed))?.status).toBe("deleted");
    expect((await db.getBooking(pass.id))?.status).toBe("confirmed");
    expect(email.sendCancelNoticeEmail).not.toHaveBeenCalled();
  });

  it("lets the owner confirm the booking again, which reserves afresh", async () => {
    const fetchMock = stubBoth();
    const id = await confirmed();
    await call(id);
    const before = schedulerCalls(fetchMock).length;

    const res = await byId.PATCH(
      makeRequest(`/api/bookings/${id}`, {
        method: "PATCH",
        body: { status: "confirmed" },
        token: sessionToken(),
      }),
      params({ id }),
    );
    expect(res.status).toBe(200);
    const calls = schedulerCalls(fetchMock).slice(before);
    expect(calls.map((c) => c.method)).toEqual(["PUT"]);
    expect((await db.getBooking(id))?.space).toBe("Booth 2");
  });
});
