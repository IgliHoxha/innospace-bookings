import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import BookingsTable from "@/app/dashboard/BookingsTable";
import { INITIAL_SORT } from "@/lib/sort";
import type { Booking } from "@/lib/types";

const noop = () => {};

/** The pieces of the Dates cell that may not break, for one booking. */
function datePieces(from?: string, to?: string): string[] {
  const booking: Booking = {
    id: "b1",
    createdAt: "2026-12-01T10:00:00.000Z",
    status: "deleted",
    fullName: "Ada",
    plan: "event-room",
    from,
    to,
  };
  const html = renderToStaticMarkup(
    createElement(BookingsTable, {
      bookings: [booking],
      sort: INITIAL_SORT,
      onSort: noop,
      drafts: {},
      onDraftChange: noop,
      pricing: { currency: "EUR", plans: {} },
      contact: { org: "Innospace Tirana", url: "https://example.com" },
      onAction: noop,
      onReviewAsked: noop,
    }),
  );
  // The first such span is the Created at cell's.
  return [...html.matchAll(/<span class="dates">([^<]*)<\/span>/g)]
    .map((m) => m[1])
    .slice(1);
}

describe("BookingsTable (dates)", () => {
  it("lets a range break before its arrow and nowhere else", () => {
    expect(datePieces("2026-12-07", "2027-01-06")).toEqual([
      "07/12/26",
      "→ 06/01/27",
    ]);
    expect(datePieces("2026-12-17T11:00", "2026-12-17T14:00")).toEqual([
      "17/12/26 11:00",
      "→ 14:00",
    ]);
  });

  it("keeps a single day, or no dates at all, in one piece", () => {
    expect(datePieces("2026-12-16", "2026-12-16")).toEqual(["16/12/26"]);
    expect(datePieces()).toEqual(["-"]);
  });
});
