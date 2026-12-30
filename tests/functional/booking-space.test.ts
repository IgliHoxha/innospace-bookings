// The scheduler's space for a booth or meeting-room booking, as the dashboard, a Telegram reply and a guest's cancel see it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { afterResponse } from "../helpers/after";
import { makeRequest, params, resetApp, sessionToken } from "../helpers/app";
import { WEBHOOK_SECRET } from "../helpers/fixtures";
import {
  DOWN,
  schedulerCalls,
  stubScheduler,
  TAKEN,
} from "../helpers/scheduler";
import { replyUpdate, SEND_URL, stubReplies } from "../helpers/telegram";
import { NOT_RELEASED_MESSAGE, UNREACHABLE_MESSAGE } from "@/lib/scheduler";

vi.mock("@/lib/email", () => ({
  sendCustomerStatusEmail: vi.fn().mockResolvedValue(true),
}));

type ById = typeof import("@/app/api/bookings/[id]/route");
type Cancel = typeof import("@/app/api/bookings/[id]/cancel/route");
type Webhook = typeof import("@/app/api/telegram/webhook/route");
type Db = typeof import("@/lib/db");
type Email = typeof import("@/lib/email");
type Api = typeof import("@/app/dashboard/api");
type FetchMock = ReturnType<typeof stubScheduler>;
let byId: ById;
let cancelRoute: Cancel;
let webhook: Webhook;
let db: Db;
let email: Email;
let api: Api;

beforeEach(async () => {
  resetApp();
  db = await import("@/lib/db");
  email = await import("@/lib/email");
  byId = await import("@/app/api/bookings/[id]/route");
  cancelRoute = await import("@/app/api/bookings/[id]/cancel/route");
  webhook = await import("@/app/api/telegram/webhook/route");
  api = await import("@/app/dashboard/api");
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

const seed = () =>
  db.createBooking({
    fullName: "Ada Lovelace",
    email: "ada@example.com",
    plan: "call-booth",
    from: "2027-01-12T10:00",
    to: "2027-01-12T12:00",
  });

const patch = (id: string, status: string) =>
  byId.PATCH(
    makeRequest(`/api/bookings/${id}`, {
      method: "PATCH",
      body: { status },
      token: sessionToken(),
    }),
    params({ id }),
  );

const emails = () => vi.mocked(email.sendCustomerStatusEmail).mock.calls;

/** What the owner's chat was sent, scheduler calls left out. */
const telegramTexts = (fetchMock: FetchMock): string[] =>
  fetchMock.mock.calls
    .filter(([url]) => url === SEND_URL)
    .map(
      ([, init]) =>
        (JSON.parse((init as RequestInit).body as string) as { text: string })
          .text,
    );

describe("PATCH /api/bookings/[id] for a booth", () => {
  it("confirms, reserves and answers with the space", async () => {
    const fetchMock = stubScheduler();
    const b = await seed();
    const res = await patch(b.id, "confirmed");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      ok: true,
      booking: { id: b.id, status: "confirmed", space: "Booth 2" },
      space: { kind: "reserved", space: "Booth 2" },
    });
    expect(schedulerCalls(fetchMock)).toHaveLength(1);
    expect(emails()).toHaveLength(1);
  });

  it("409s with the scheduler's words when nothing is free, and confirms and emails nothing", async () => {
    stubScheduler(TAKEN);
    const b = await seed();
    const res = await patch(b.id, "confirmed");
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      ok: false,
      error: "None of the 3 spaces is free at that time.",
    });
    expect((await db.getBooking(b.id))?.status).toBe("new");
    expect(emails()).toHaveLength(0);
  });

  it("200s a confirmation the scheduler could not be reached for, and says so", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    stubScheduler(DOWN);
    const b = await seed();
    const res = await patch(b.id, "confirmed");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      booking: { status: "confirmed" },
      space: { kind: "failed", message: UNREACHABLE_MESSAGE },
    });
    expect(emails()).toHaveLength(1);
  });

  it("gives the space back on a cancel", async () => {
    const fetchMock = stubScheduler();
    const b = await seed();
    await patch(b.id, "confirmed");
    const res = await patch(b.id, "cancelled");
    expect(await res.json()).toMatchObject({
      booking: { status: "cancelled" },
      space: { kind: "released" },
    });
    expect(schedulerCalls(fetchMock).map((c) => c.method)).toEqual([
      "PUT",
      "DELETE",
    ]);
  });

  it("answers a skipped outcome while the link is off", async () => {
    const b = await seed();
    const res = await patch(b.id, "confirmed");
    expect(await res.json()).toMatchObject({
      booking: { status: "confirmed" },
      space: { kind: "skipped" },
    });
  });
});

describe("statusProblem, what the dashboard shows after a change", () => {
  it("is nothing for a change that went all the way", async () => {
    stubScheduler();
    const b = await seed();
    expect(await api.statusProblem(await patch(b.id, "confirmed"))).toBeNull();
    expect(await api.statusProblem(await patch(b.id, "cancelled"))).toBeNull();
  });

  it("is the refusal when no space is free", async () => {
    stubScheduler(TAKEN);
    const b = await seed();
    expect(await api.statusProblem(await patch(b.id, "confirmed"))).toBe(
      "None of the 3 spaces is free at that time.",
    );
  });

  it("is the scheduler's failure on a change that still went through", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    stubScheduler(DOWN);
    const b = await seed();
    expect(await api.statusProblem(await patch(b.id, "confirmed"))).toBe(
      UNREACHABLE_MESSAGE,
    );
  });

  it("has words for an answer that is not JSON", async () => {
    expect(
      await api.statusProblem(new Response("<html>", { status: 502 })),
    ).toBe("The booking could not be changed.");
  });
});

describe("a Telegram reply to a booth booking's alert", () => {
  const SECRET_HEADER = "x-telegram-bot-api-secret-token";
  const reply = (text: string, id: string) =>
    webhook.POST(
      makeRequest("/api/telegram/webhook", {
        method: "POST",
        body: replyUpdate(text, `New booking\nhttps://x.test/dashboard#${id}`),
        headers: { [SECRET_HEADER]: WEBHOOK_SECRET },
      }),
    );

  it("names the reserved space in its answer to yes", async () => {
    stubReplies();
    const fetchMock = stubScheduler();
    const b = await seed();
    await reply("yes", b.id);
    expect(telegramTexts(fetchMock)).toEqual([
      "Confirmed: Ada Lovelace\nThe confirmation email was sent to ada@example.com.\nReserved on the scheduler: Booth 2.",
    ]);
    expect((await db.getBooking(b.id))?.space).toBe("Booth 2");
  });

  it("answers that nothing was confirmed when no space is free", async () => {
    stubReplies();
    const fetchMock = stubScheduler(TAKEN);
    const b = await seed();
    await reply("yes", b.id);
    expect(telegramTexts(fetchMock)).toEqual([
      "Not confirmed: Ada Lovelace\nNone of the 3 spaces is free at that time.",
    ]);
    expect((await db.getBooking(b.id))?.status).toBe("new");
    expect(emails()).toHaveLength(0);
  });

  it("says the space was given back in its answer to no", async () => {
    stubReplies();
    const fetchMock = stubScheduler();
    const b = await seed();
    await reply("yes", b.id);
    fetchMock.mockClear();
    await reply("no", b.id);
    expect(telegramTexts(fetchMock)).toEqual([
      "Cancelled: Ada Lovelace\nThe cancellation email was sent to ada@example.com.\nIts space on the scheduler was given back.",
    ]);
  });
});

describe("a guest's cancel of a confirmed booth booking", () => {
  const cancel = async (id: string) => {
    const links = await import("@/lib/guest-cancel");
    const res = await cancelRoute.POST(
      makeRequest(`/api/bookings/${id}/cancel`, {
        method: "POST",
        body: { token: links.cancelToken(id) },
      }),
      params({ id }),
    );
    await afterResponse();
    return res;
  };

  it("gives the space back", async () => {
    const fetchMock = stubScheduler();
    const b = await seed();
    await patch(b.id, "confirmed");
    const res = await cancel(b.id);
    expect(res.status).toBe(200);
    expect((await db.getBooking(b.id))?.space).toBeUndefined();
    expect(schedulerCalls(fetchMock).map((c) => c.method)).toEqual([
      "PUT",
      "DELETE",
    ]);
  });

  it("tells the owner's chat when the space could not be given back", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    stubReplies();
    stubScheduler();
    const b = await seed();
    await patch(b.id, "confirmed");

    const fetchMock = stubScheduler(DOWN);
    const res = await cancel(b.id);
    expect(res.status).toBe(200);
    expect((await db.getBooking(b.id))?.status).toBe("cancelled");
    const texts = telegramTexts(fetchMock);
    expect(texts).toHaveLength(2);
    expect(texts[1]).toBe(NOT_RELEASED_MESSAGE);
  });
});
