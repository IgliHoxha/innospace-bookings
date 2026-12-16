// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import UpcomingCalendar from "@/app/dashboard/UpcomingCalendar";
import { MAX_ROWS, type Upcoming, type UpcomingBooking } from "@/lib/upcoming";
import "../helpers/hook"; // tells React this is a test

const ADA: UpcomingBooking = {
  id: "ada",
  status: "confirmed",
  fullName: "Ada",
  email: "ada@example.com",
  plan: "event-room",
  from: "2026-12-17T11:00",
  to: "2026-12-17T14:00",
};

let unmount: () => void = () => {};
afterEach(() => unmount());

function mount(bookings: UpcomingBooking[]) {
  const upcoming: Upcoming = { today: "2026-12-16", bookings };
  const onPick = vi.fn();
  const box = document.createElement("div");
  const root = createRoot(box);
  act(() => root.render(createElement(UpcomingCalendar, { upcoming, onPick })));
  unmount = () => act(() => root.unmount());
  const all = (css: string) => [...box.querySelectorAll<HTMLElement>(css)];
  const click = (el: HTMLElement) => act(() => el.click());
  const nav = (label: string) =>
    box.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
  return { box, all, click, nav, onPick };
}

describe("UpcomingCalendar", () => {
  it("names the weeks shown, marks today and draws the booking by its status", () => {
    const { box, all } = mount([ADA]);
    expect(box.textContent).toContain("14 December 2026 - 10 January 2027");
    expect(all('[aria-current="date"]').map((d) => d.textContent)).toEqual([
      "16",
    ]);
    const [bar, ...rest] = all(".cal-bar");
    expect(rest).toEqual([]);
    expect(bar.className).toContain("confirmed");
    expect(bar.textContent).toBe("11:00 Ada Event Room");
    expect(bar.getAttribute("aria-label")).toBe(
      "Ada, Event Room, 17/12/26 11:00 → 14:00, confirmed",
    );
  });

  it("hands the clicked booking over", () => {
    const { all, click, onPick } = mount([ADA]);
    click(all(".cal-bar")[0]);
    expect(onPick).toHaveBeenCalledExactlyOnceWith(ADA);
  });

  it("falls back to the address, then says there is no name", () => {
    const { all } = mount([
      { ...ADA, id: "1", fullName: undefined },
      { ...ADA, id: "2", fullName: undefined, email: undefined },
    ]);
    expect(all(".cal-bar strong").map((n) => n.textContent)).toEqual([
      "ada@example.com",
      "No name",
    ]);
  });

  it("pages only as far as something is booked, and back to today's week", () => {
    const { box, all, click, nav } = mount([
      { ...ADA, from: "2027-01-12", to: "2027-01-12" },
    ]);
    const [back, next] = ["Previous four weeks", "Next four weeks"].map(nav);
    expect([back.disabled, next.disabled]).toEqual([true, false]);
    expect(all(".cal-bar")).toEqual([]);

    click(next);
    expect(box.textContent).toContain("11 January - 7 February 2027");
    expect(all(".cal-bar")).toHaveLength(1);
    expect([back.disabled, next.disabled]).toEqual([false, true]);

    click(back);
    expect([back.disabled, next.disabled]).toEqual([true, false]);
  });

  it("folds a crowded week behind a count that opens and closes it", () => {
    const { all, click } = mount(
      Array.from({ length: MAX_ROWS + 1 }, (_, i) => ({ ...ADA, id: `${i}` })),
    );
    expect(all(".cal-bar")).toHaveLength(MAX_ROWS - 1);
    const [more] = all(".cal-more");
    expect(more.textContent).toBe("+2 more");
    expect(more.getAttribute("aria-label")).toBe("2 more on 17 Dec");

    click(more);
    expect(all(".cal-bar")).toHaveLength(MAX_ROWS + 1);
    click(all(".cal-more")[0]);
    expect(all(".cal-bar")).toHaveLength(MAX_ROWS - 1);
  });

  it("says so when nothing is booked", () => {
    const { box, all } = mount([]);
    expect(box.textContent).toContain("No upcoming bookings.");
    expect(all(".cal-week")).toEqual([]);
  });
});
