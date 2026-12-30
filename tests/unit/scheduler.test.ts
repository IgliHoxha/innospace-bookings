import { afterEach, describe, expect, it, vi } from "vitest";
import {
  holdsSpace,
  isScheduler,
  NO_TIMES_MESSAGE,
  NOT_RELEASED_MESSAGE,
  releaseSpace,
  reserveSpace,
  SPACE_PLANS,
  UNREACHABLE_MESSAGE,
} from "@/lib/scheduler";
import { BOOKING_PLANS, type Booking } from "@/lib/types";
import { SCHEDULER_KEY, SCHEDULER_URL } from "../helpers/fixtures";
import {
  DOWN,
  RELEASED,
  RESERVED,
  schedulerCalls,
  stubScheduler,
  TAKEN,
} from "../helpers/scheduler";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const booking = (over: Partial<Booking> = {}): Booking => ({
  id: "3f1c2d9e-8a55-4c0e-9d2a-0b6f7c1e2a44",
  createdAt: "2026-12-30T10:00:00.000Z",
  status: "new",
  fullName: "Ada Lovelace",
  email: "ada@example.com",
  plan: "call-booth",
  from: "2027-01-12T10:00",
  to: "2027-01-12T12:00",
  ...over,
});

const quiet = () => vi.spyOn(console, "error").mockImplementation(() => {});

describe("holdsSpace", () => {
  it("is true for the two small rooms alone", () => {
    expect(SPACE_PLANS).toEqual(["call-booth", "interview-room"]);
    expect(BOOKING_PLANS.filter(holdsSpace)).toEqual([
      "interview-room",
      "call-booth",
    ]);
    expect(holdsSpace(undefined)).toBe(false);
  });
});

describe("isScheduler", () => {
  it("knows the scheduler by its key, sent as a bearer token", () => {
    vi.stubEnv("SCHEDULER_API_KEY", SCHEDULER_KEY);
    expect(isScheduler(`Bearer ${SCHEDULER_KEY}`)).toBe(true);
  });

  it("refuses a wrong key, a bare key, another scheme and no header", () => {
    vi.stubEnv("SCHEDULER_API_KEY", SCHEDULER_KEY);
    for (const header of [
      "Bearer wrong",
      `Bearer ${SCHEDULER_KEY}x`,
      SCHEDULER_KEY,
      `Basic ${SCHEDULER_KEY}`,
      `Bearer ${SCHEDULER_KEY} extra`,
      "",
      null,
    ]) {
      expect(isScheduler(header)).toBe(false);
    }
  });

  it("refuses everyone while no key is set, an empty bearer included", () => {
    expect(isScheduler(`Bearer ${SCHEDULER_KEY}`)).toBe(false);
    expect(isScheduler("Bearer ")).toBe(false);
    expect(isScheduler("Bearer undefined")).toBe(false);
  });
});

describe("reserveSpace", () => {
  it("asks the scheduler for the plan's space, as this booking, with the key", async () => {
    const fetchMock = stubScheduler();
    const b = booking();
    expect(await reserveSpace(b)).toEqual({
      kind: "reserved",
      space: "Booth 2",
    });
    expect(schedulerCalls(fetchMock)).toEqual([
      {
        method: "PUT",
        ref: b.id,
        authorization: `Bearer ${SCHEDULER_KEY}`,
        body: {
          space: "call-booth",
          startsAt: "2027-01-12T10:00",
          endsAt: "2027-01-12T12:00",
          fullName: "Ada Lovelace",
          email: "ada@example.com",
          note: "Website booking: Call Booth",
        },
      },
    ]);
    expect(fetchMock.mock.calls[0][0]).toBe(
      `${SCHEDULER_URL}/api/partner/reservations/${b.id}`,
    );
  });

  it("asks for the meeting room for an interview-room booking", async () => {
    const fetchMock = stubScheduler();
    await reserveSpace(booking({ plan: "interview-room" }));
    expect(schedulerCalls(fetchMock)[0].body).toMatchObject({
      space: "interview-room",
      note: "Website booking: Interview Room",
    });
  });

  it("drops seconds from the times and a trailing slash from the URL", async () => {
    const fetchMock = stubScheduler();
    vi.stubEnv("SCHEDULER_API_URL", `${SCHEDULER_URL}//`);
    await reserveSpace(
      booking({ from: "2027-01-12T10:00:00", to: "2027-01-12T12:00:00.000" }),
    );
    expect(schedulerCalls(fetchMock)[0].body).toMatchObject({
      startsAt: "2027-01-12T10:00",
      endsAt: "2027-01-12T12:00",
    });
  });

  it("counts a 200 for a space it already held as reserved", async () => {
    stubScheduler({
      status: 200,
      body: { ok: true, created: false, booth: "Meeting Room" },
    });
    expect(await reserveSpace(booking())).toEqual({
      kind: "reserved",
      space: "Meeting Room",
    });
  });

  it("still says reserved when the answer names no booth", async () => {
    stubScheduler({ status: 201, body: { ok: true } });
    expect(await reserveSpace(booking())).toEqual({
      kind: "reserved",
      space: "Reserved",
    });
  });

  it("reports a full space with the scheduler's own words", async () => {
    stubScheduler(TAKEN);
    expect(await reserveSpace(booking())).toEqual({
      kind: "taken",
      message: "None of the 3 spaces is free at that time.",
    });
  });

  it("has words of its own for a 409 that brings none", async () => {
    stubScheduler({ status: 409, body: null });
    expect(await reserveSpace(booking())).toEqual({
      kind: "taken",
      message: "No space is free at that time.",
    });
  });

  it.each([
    [400, { ok: false, error: "Unknown space." }, "Unknown space."],
    [401, { ok: false, error: "Unauthorized" }, "Unauthorized"],
    [500, "<html>", "it answered 500"],
    [200, { ok: false }, "it answered 200"],
  ])("fails, without refusing, on a %s", async (status, body, why) => {
    const errors = quiet();
    stubScheduler({ status, body });
    expect(await reserveSpace(booking())).toEqual({
      kind: "failed",
      message: `The space was not reserved on the scheduler (${why}). Reserve it there by hand.`,
    });
    expect(errors).toHaveBeenCalled();
  });

  it("fails, without throwing, when the scheduler cannot be reached", async () => {
    quiet();
    stubScheduler(DOWN);
    expect(await reserveSpace(booking())).toEqual({
      kind: "failed",
      message: UNREACHABLE_MESSAGE,
    });
  });

  it("fails without a call for a booking that carries no times", async () => {
    const fetchMock = stubScheduler();
    for (const over of [
      { from: "2027-01-12", to: "2027-01-12" },
      { from: undefined, to: undefined },
      { from: "2027-01-12T10:00", to: undefined },
    ]) {
      expect(await reserveSpace(booking(over))).toEqual({
        kind: "failed",
        message: NO_TIMES_MESSAGE,
      });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("skips every other plan without a call", async () => {
    const fetchMock = stubScheduler();
    for (const plan of BOOKING_PLANS.filter((p) => !holdsSpace(p))) {
      expect(await reserveSpace(booking({ plan }))).toEqual({
        kind: "skipped",
      });
    }
    expect(await reserveSpace(booking({ plan: undefined }))).toEqual({
      kind: "skipped",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["SCHEDULER_API_URL", "SCHEDULER_API_KEY"])(
    "is off, with no call, while %s is unset",
    async (name) => {
      const fetchMock = stubScheduler();
      vi.stubEnv(name, "");
      expect(await reserveSpace(booking())).toEqual({ kind: "skipped" });
      expect(await releaseSpace(booking())).toEqual({ kind: "skipped" });
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
});

describe("releaseSpace", () => {
  it("asks the scheduler to give back what this booking holds", async () => {
    const fetchMock = stubScheduler(RELEASED);
    const b = booking({ status: "confirmed" });
    expect(await releaseSpace(b)).toEqual({ kind: "released" });
    expect(schedulerCalls(fetchMock)).toEqual([
      {
        method: "DELETE",
        ref: b.id,
        authorization: `Bearer ${SCHEDULER_KEY}`,
        body: undefined,
      },
    ]);
  });

  it("counts holding nothing as released", async () => {
    stubScheduler({ status: 200, body: { ok: true, cancelled: 0 } });
    expect(await releaseSpace(booking())).toEqual({ kind: "released" });
  });

  it("fails, without throwing, on a refusal or a dead network", async () => {
    quiet();
    for (const answer of [
      { status: 401, body: { ok: false, error: "Unauthorized" } },
      { status: 500, body: null },
      DOWN,
    ]) {
      stubScheduler(answer);
      expect(await releaseSpace(booking())).toEqual({
        kind: "failed",
        message: NOT_RELEASED_MESSAGE,
      });
    }
  });

  it("skips a plan that is no space, without a call", async () => {
    const fetchMock = stubScheduler(RESERVED);
    expect(await releaseSpace(booking({ plan: "daily-pass" }))).toEqual({
      kind: "skipped",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
