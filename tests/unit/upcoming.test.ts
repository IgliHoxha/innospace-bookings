import { describe, expect, it } from "vitest";
import type { BookingPlan } from "@/lib/types";
import {
  calendarPage,
  foldWeek,
  MAX_ROWS,
  WEEKS_SHOWN,
  type CalendarBar,
  type UpcomingBooking,
} from "@/lib/upcoming";

// A Wednesday.
const TODAY = "2026-12-16";

const booking = (
  id: string,
  from?: string,
  to?: string,
  plan: BookingPlan = "daily-pass",
): UpcomingBooking => ({ id, status: "new", plan, from, to });

const page = (bookings: UpcomingBooking[], n = 0, today = TODAY) =>
  calendarPage({ today, bookings }, n);

/** A bar as [id, column, span, row]. */
const brief = (bars: CalendarBar[]) =>
  bars.map((b) => [b.booking.id, b.col, b.span, b.row]);

describe("calendarPage (the days shown)", () => {
  it("opens on the Monday of today's week and runs four whole weeks", () => {
    const { weeks, first, last } = page([]);
    expect(weeks).toHaveLength(WEEKS_SHOWN);
    expect([first, last]).toEqual(["2026-12-14", "2027-01-10"]);
    const days = weeks.flatMap((w) => w.days);
    expect(new Set(days.map((d) => d.ymd)).size).toBe(28);
    expect(days.filter((d) => d.isToday).map((d) => d.ymd)).toEqual([TODAY]);
    expect(days.filter((d) => d.isPast).map((d) => d.ymd)).toEqual([
      "2026-12-14",
      "2026-12-15",
    ]);
  });

  it.each([
    ["a Monday", "2026-12-14", "2026-12-14"],
    ["a Sunday", "2026-12-20", "2026-12-14"],
    ["the first of a month", "2027-03-01", "2027-03-01"],
    ["a leap day", "2028-02-29", "2028-02-28"],
  ])("finds the week of %s", (_, today, monday) => {
    expect(page([], 0, today).first).toBe(monday);
  });

  it("moves on by the weeks it shows, with no today among them", () => {
    const { weeks, first, last } = page([], 1);
    expect([first, last]).toEqual(["2027-01-11", "2027-02-07"]);
    expect(weeks.flatMap((w) => w.days).some((d) => d.isToday)).toBe(false);
  });
});

describe("calendarPage (the bookings)", () => {
  it("puts a single day on its own column", () => {
    const { weeks } = page([booking("a", "2026-12-18", "2026-12-18")]);
    expect(brief(weeks[0].bars)).toEqual([["a", 4, 1, 0]]);
    expect(weeks[0].bars[0]).toMatchObject({
      startsHere: true,
      endsHere: true,
    });
    expect(weeks.slice(1).flatMap((w) => w.bars)).toEqual([]);
  });

  it("splits a stay at the week's end and marks where it runs on", () => {
    const { weeks } = page([booking("a", "2026-12-19", "2026-12-29")]);
    expect(weeks.map((w) => brief(w.bars))).toEqual([
      [["a", 5, 2, 0]],
      [["a", 0, 7, 0]],
      [["a", 0, 2, 0]],
      [],
    ]);
    expect(
      weeks.flatMap((w) => w.bars).map((b) => [b.startsHere, b.endsHere]),
    ).toEqual([
      [true, false],
      [false, false],
      [false, true],
    ]);
  });

  it("shows a stay that began before the first week", () => {
    const { weeks } = page([booking("a", "2026-11-30", "2026-12-16")]);
    expect(brief(weeks[0].bars)).toEqual([["a", 0, 3, 0]]);
    expect(weeks[0].bars[0].startsHere).toBe(false);
  });

  it("reads the day of a timed booking, and a missing or earlier end as one day", () => {
    const { weeks } = page([
      booking("timed", "2026-12-17T11:00", "2026-12-17T14:00", "event-room"),
      booking("open", "2026-12-18"),
      booking("backwards", "2026-12-19", "2026-12-01"),
    ]);
    expect(brief(weeks[0].bars)).toEqual([
      ["timed", 3, 1, 0],
      ["open", 4, 1, 0],
      ["backwards", 5, 1, 0],
    ]);
  });

  it("leaves out a booking with no start it can read", () => {
    const { weeks, hasLater } = page([
      booking("none"),
      booking("words", "soon", "2027-06-01"),
      booking("unreal", "2027-02-31", "2027-06-01"),
    ]);
    expect(weeks.flatMap((w) => w.bars)).toEqual([]);
    expect(hasLater).toBe(false);
  });

  it("never lets two bookings share a day on one row, and reuses a free one", () => {
    const { weeks } = page([
      booking("a", "2026-12-14", "2026-12-15"),
      booking("b", "2026-12-15", "2026-12-16"),
      booking("c", "2026-12-16", "2026-12-17"),
    ]);
    expect(brief(weeks[0].bars)).toEqual([
      ["a", 0, 2, 0],
      ["b", 1, 2, 1],
      ["c", 2, 2, 0],
    ]);
  });

  it("stacks rooms by the hour on top, then the shorter stay", () => {
    const { weeks } = page([
      booking("month", "2026-12-14", "2027-01-13", "monthly-pass"),
      booking("day", "2026-12-17", "2026-12-17"),
      booking("late", "2026-12-17T11:00", "2026-12-17T14:00", "event-room"),
      booking(
        "early",
        "2026-12-17T09:00",
        "2026-12-17T10:00",
        "interview-room",
      ),
    ]);
    expect(weeks[0].bars.map((b) => b.booking.id)).toEqual([
      "early",
      "late",
      "day",
      "month",
    ]);
    expect(weeks[0].bars.map((b) => b.row)).toEqual([0, 1, 2, 3]);
  });

  it("knows whether anything reaches past the last day shown", () => {
    const until = (to: string) => [booking("a", "2026-12-16", to)];
    expect(page(until("2027-01-10")).hasLater).toBe(false);
    expect(page(until("2027-01-11")).hasLater).toBe(true);
    expect(page(until("2027-01-11"), 1).hasLater).toBe(false);
  });
});

describe("foldWeek", () => {
  const overlapping = (count: number) =>
    page(
      Array.from({ length: count }, (_, i) =>
        booking(`b${i}`, "2026-12-17", "2026-12-17"),
      ),
    ).weeks[0].bars;

  it("keeps a week that fits whole", () => {
    const bars = overlapping(MAX_ROWS);
    expect(foldWeek(bars)).toEqual({ shown: bars, hidden: Array(7).fill(0) });
  });

  it("gives the last row to the count once one too many overlap", () => {
    const { shown, hidden } = foldWeek(overlapping(MAX_ROWS + 1));
    expect(shown).toHaveLength(MAX_ROWS - 1);
    expect(hidden).toEqual([0, 0, 0, 2, 0, 0, 0]);
  });

  it("counts a hidden stay on each of its days", () => {
    const bars = page([
      ...Array.from({ length: MAX_ROWS }, (_, i) =>
        booking(`b${i}`, "2026-12-17", "2026-12-17"),
      ),
      booking("long", "2026-12-16", "2026-12-19"),
    ]).weeks[0].bars;
    expect(foldWeek(bars).hidden).toEqual([0, 0, 1, 2, 1, 1, 0]);
  });
});
