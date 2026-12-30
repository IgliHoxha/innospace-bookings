// The dashboard's calendar of upcoming bookings as plain data: four weeks at a time, from the week of today.
import { timeOf } from "./datetime";
import type { Booking } from "./types";

/** What the calendar needs of a booking; the rest stays in the list. */
export type UpcomingBooking = Pick<
  Booking,
  "id" | "status" | "fullName" | "email" | "plan" | "from" | "to"
>;

export interface Upcoming {
  today: string; // "YYYY-MM-DD" on the space's clock
  bookings: UpcomingBooking[]; // new or confirmed, the last day today or later
}

export const WEEKS_SHOWN = 4;
/** Rows a week takes before it folds: one more and the last row counts what is hidden. */
export const MAX_ROWS = 5;

export interface CalendarDay {
  ymd: string;
  isToday: boolean;
  isPast: boolean;
}

/** One booking's stretch within one week. */
export interface CalendarBar {
  booking: UpcomingBooking;
  col: number; // 0 = Monday
  span: number; // days
  row: number; // 0 = topmost; bars that overlap never share one
  startsHere: boolean;
  endsHere: boolean;
}

export interface CalendarWeek {
  days: CalendarDay[];
  bars: CalendarBar[];
}

export interface CalendarPage {
  weeks: CalendarWeek[];
  first: string;
  last: string;
  /** Whether any booking reaches past the last day shown. */
  hasLater: boolean;
}

const DAY_MS = 86_400_000;
const ROOMS = ["event-room", "interview-room", "call-booth"];

/** Days since 1970 of a "YYYY-MM-DD..." value, or null when it names no real day. */
function dayNumber(value: string | undefined): number | null {
  const ymd = /^\d{4}-\d{2}-\d{2}/.exec(value ?? "")?.[0];
  if (!ymd) return null;
  const n = Date.parse(`${ymd}T00:00:00Z`) / DAY_MS;
  // Some engines roll 31 April into May, so a day that does not read back is not real.
  return Number.isInteger(n) && ymdOf(n) === ymd ? n : null;
}

const ymdOf = (n: number): string =>
  new Date(n * DAY_MS).toISOString().slice(0, 10);

/** The Monday on or before a day (day 0 was a Thursday). */
const mondayOf = (n: number): number => n - ((n + 3) % 7);

type Placed = { booking: UpcomingBooking; start: number; end: number };

/** Rooms, then the shortest stays: what a fold hides should be the long passes, which show again every week. */
function inRowOrder(a: Placed, b: Placed): number {
  const room = (p: Placed) => (ROOMS.includes(p.booking.plan ?? "") ? 0 : 1);
  return (
    room(a) - room(b) ||
    a.end - a.start - (b.end - b.start) ||
    a.start - b.start ||
    timeOf(a.booking.from).localeCompare(timeOf(b.booking.from))
  );
}

function barsOf(placed: Placed[], monday: number): CalendarBar[] {
  const taken: boolean[][] = []; // row -> its seven days
  const bars: CalendarBar[] = [];
  for (const { booking, start, end } of placed) {
    const col = Math.max(start, monday) - monday;
    const until = Math.min(end, monday + 6) - monday;
    if (col > 6 || until < 0) continue;
    let row = 0;
    while (taken[row]?.slice(col, until + 1).some(Boolean)) row++;
    taken[row] ??= Array<boolean>(7).fill(false);
    taken[row].fill(true, col, until + 1);
    bars.push({
      booking,
      col,
      span: until - col + 1,
      row,
      startsHere: start >= monday,
      endsHere: end <= monday + 6,
    });
  }
  return bars;
}

/** Page 0 opens on the week of today; each page after it is the next four weeks. */
export function calendarPage(
  { today, bookings }: Upcoming,
  page = 0,
): CalendarPage {
  const now = dayNumber(today) ?? 0;
  const first = mondayOf(now) + page * WEEKS_SHOWN * 7;
  const last = first + WEEKS_SHOWN * 7 - 1;

  const placed = bookings
    .flatMap((booking): Placed[] => {
      const start = dayNumber(booking.from);
      if (start === null) return [];
      const end = Math.max(start, dayNumber(booking.to) ?? start);
      return [{ booking, start, end }];
    })
    .sort(inRowOrder);

  const weeks = Array.from({ length: WEEKS_SHOWN }, (_, w): CalendarWeek => {
    const monday = first + w * 7;
    const days = Array.from({ length: 7 }, (_, d) => ({
      ymd: ymdOf(monday + d),
      isToday: monday + d === now,
      isPast: monday + d < now,
    }));
    return { days, bars: barsOf(placed, monday) };
  });

  return {
    weeks,
    first: ymdOf(first),
    last: ymdOf(last),
    hasLater: placed.some((p) => p.end > last),
  };
}

/** A week cut to MAX_ROWS: the bars that stay, and how many each day hides. */
export function foldWeek(bars: CalendarBar[]): {
  shown: CalendarBar[];
  hidden: number[];
} {
  const hidden = Array<number>(7).fill(0);
  if (bars.every((b) => b.row < MAX_ROWS)) return { shown: bars, hidden };
  // The last row goes to the counts.
  const shown = bars.filter((b) => b.row < MAX_ROWS - 1);
  for (const b of bars) {
    if (b.row < MAX_ROWS - 1) continue;
    for (let d = b.col; d < b.col + b.span; d++) hidden[d]++;
  }
  return { shown, hidden };
}
