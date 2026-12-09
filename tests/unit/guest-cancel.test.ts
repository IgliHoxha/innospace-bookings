import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cancelToken,
  cancelUrl,
  guestCancelState,
  isCancelToken,
} from "@/lib/guest-cancel";
import { createSessionToken, verifySessionToken } from "@/lib/auth";
import type { Booking } from "@/lib/types";
import { SIGNING_ALT } from "../helpers/fixtures";

afterEach(() => vi.unstubAllEnvs());

const ID = "36added1-cecc-494d-bce9-1809dd7eb4b2";
const OTHER_ID = "9f1c2d3e-0000-4abc-8def-123456789abc";

const BOOKING: Booking = {
  id: ID,
  fullName: "Ada",
  email: "ada@example.com",
  plan: "daily-pass",
  from: "2026-10-14",
  status: "new",
  createdAt: "2026-10-12T08:30:00.000Z",
};

describe("cancelToken", () => {
  it("is the same for one booking every time, and safe in a URL", () => {
    expect(cancelToken(ID)).toBe(cancelToken(ID));
    expect(cancelToken(ID)).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("differs per booking, so one guest's link cannot cancel another's", () => {
    expect(cancelToken(ID)).not.toBe(cancelToken(OTHER_ID));
  });

  it("depends on AUTH_SECRET, so it cannot be made without it", () => {
    const signed = cancelToken(ID);
    vi.stubEnv("AUTH_SECRET", SIGNING_ALT);
    expect(cancelToken(ID)).not.toBe(signed);
  });

  it("throws while AUTH_SECRET is unset instead of signing with nothing", () => {
    vi.stubEnv("AUTH_SECRET", "");
    expect(() => cancelToken(ID)).toThrow("AUTH_SECRET");
  });
});

describe("isCancelToken", () => {
  it("accepts the booking's own token", () => {
    expect(isCancelToken(ID, cancelToken(ID))).toBe(true);
  });

  it("refuses another booking's token", () => {
    expect(isCancelToken(ID, cancelToken(OTHER_ID))).toBe(false);
  });

  it("refuses a token signed with another secret", () => {
    const here = cancelToken(ID);
    vi.stubEnv("AUTH_SECRET", SIGNING_ALT);
    expect(isCancelToken(ID, here)).toBe(false);
  });

  it.each([
    ["nothing", undefined],
    ["an empty string", ""],
    ["a near miss", `${cancelToken(ID).slice(0, -1)}A`],
    ["a longer string", `${cancelToken(ID)}x`],
    ["a repeated query value", [cancelToken(ID), cancelToken(ID)]],
    ["a number", 42],
    ["null", null],
  ])("refuses %s", (_what, token) => {
    expect(isCancelToken(ID, token)).toBe(false);
  });

  it("is no session, and a session is no cancel token", () => {
    expect(verifySessionToken(cancelToken(ID))).toBe(false);
    expect(isCancelToken(ID, createSessionToken())).toBe(false);
  });
});

describe("cancelUrl", () => {
  it("points at this app's cancel page with the booking's token", () => {
    expect(cancelUrl(ID)).toBe(
      `https://booking.innospacetirana.com/cancel/${ID}?t=${cancelToken(ID)}`,
    );
  });

  it("follows APP_BASE_URL without doubling the slash", () => {
    vi.stubEnv("APP_BASE_URL", "http://localhost:4000/");
    expect(cancelUrl(ID)).toMatch(
      new RegExp(`^http://localhost:4000/cancel/${ID}\\?t=`),
    );
  });

  it("encodes an id that is no UUID, so it cannot leave the path", () => {
    expect(cancelUrl("a/b?c")).toContain("/cancel/a%2Fb%3Fc?t=");
  });
});

describe("guestCancelState", () => {
  // Monday 12 October 2026, 10:30 in Tirana.
  const NOW = new Date("2026-10-12T08:30:00Z");

  it.each(["new", "confirmed"] as const)(
    "leaves a %s booking open to cancelling",
    (status) => {
      expect(guestCancelState({ ...BOOKING, status }, NOW)).toBe("open");
    },
  );

  it("says so when it is already cancelled", () => {
    expect(guestCancelState({ ...BOOKING, status: "cancelled" }, NOW)).toBe(
      "cancelled",
    );
  });

  it("treats a deleted booking and a missing one alike", () => {
    expect(guestCancelState({ ...BOOKING, status: "deleted" }, NOW)).toBe(
      "gone",
    );
    expect(guestCancelState(null, NOW)).toBe("gone");
  });

  it("closes once the last booked day has passed", () => {
    const past = { ...BOOKING, from: "2026-10-08", to: "2026-10-11" };
    expect(guestCancelState(past, NOW)).toBe("ended");
    expect(guestCancelState({ ...past, status: "confirmed" }, NOW)).toBe(
      "ended",
    );
  });

  it("stays open through the booked day itself", () => {
    expect(guestCancelState({ ...BOOKING, from: "2026-10-12" }, NOW)).toBe(
      "open",
    );
    const range = { ...BOOKING, from: "2026-10-05", to: "2026-10-12" };
    expect(guestCancelState(range, NOW)).toBe("open");
  });

  it("reads the day in Tirana, not on the server's UTC clock", () => {
    const booked = { ...BOOKING, from: "2026-10-12" };
    // 23:30 UTC on the 12th is already 01:30 on the 13th in Tirana.
    expect(guestCancelState(booked, new Date("2026-10-12T23:30:00Z"))).toBe(
      "ended",
    );
    // 21:30 UTC is 23:30 in Tirana: still the 12th.
    expect(guestCancelState(booked, new Date("2026-10-12T21:30:00Z"))).toBe(
      "open",
    );
  });

  it("keeps a cancelled booking cancelled, and a deleted one gone, after its dates", () => {
    const past = { ...BOOKING, from: "2026-10-01" };
    expect(guestCancelState({ ...past, status: "cancelled" }, NOW)).toBe(
      "cancelled",
    );
    expect(guestCancelState({ ...past, status: "deleted" }, NOW)).toBe("gone");
  });

  it("leaves a booking with no dates, or unreadable ones, open", () => {
    expect(guestCancelState({ ...BOOKING, from: undefined }, NOW)).toBe("open");
    expect(guestCancelState({ ...BOOKING, from: "soon" }, NOW)).toBe("open");
  });
});
