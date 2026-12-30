import { describe, expect, it } from "vitest";
import { dailyLimit } from "@/lib/daily-limit";
import { BOOKING_PLANS } from "@/lib/types";

describe("dailyLimit", () => {
  it("lets one guest hold two call booths and one interview room a day", () => {
    expect(dailyLimit("call-booth")).toBe(2);
    expect(dailyLimit("interview-room")).toBe(1);
  });

  it("limits no other plan, nor a booking without one", () => {
    const limited = BOOKING_PLANS.filter((p) => dailyLimit(p) !== undefined);
    expect(limited).toEqual(["interview-room", "call-booth"]);
    expect(dailyLimit(undefined)).toBeUndefined();
  });
});
