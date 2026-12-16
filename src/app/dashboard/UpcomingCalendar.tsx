import { useState } from "react";
import {
  formatDateRangeLong,
  formatDateRangeShort,
  formatDayMonth,
  timeOf,
} from "@/lib/datetime";
import { bookingTypeLabel } from "@/lib/templates";
import {
  calendarPage,
  foldWeek,
  type CalendarBar,
  type CalendarWeek,
  type Upcoming,
  type UpcomingBooking,
} from "@/lib/upcoming";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
// Every week keeps this many rows, so a quiet one still looks like a week.
const MIN_ROWS = 2;

/** The bookings ahead, four weeks at a time. A click on one hands it to `onPick`. */
export default function UpcomingCalendar({
  upcoming,
  onPick,
}: {
  upcoming: Upcoming;
  onPick: (booking: UpcomingBooking) => void;
}) {
  const [page, setPage] = useState(0);
  // Weeks opened past the fold, by their Monday.
  const [open, setOpen] = useState<Set<string>>(new Set());
  const { weeks, first, last, hasLater } = calendarPage(upcoming, page);

  function toggleWeek(monday: string) {
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(monday)) next.add(monday);
      return next;
    });
  }

  return (
    <section className="card cal" aria-labelledby="cal-title">
      <div className="cal-head">
        <h2 id="cal-title">Upcoming bookings</h2>
        <span className="badge new">New</span>
        <span className="badge confirmed">Confirmed</span>
        <div className="cal-nav">
          <span aria-live="polite">{formatDateRangeLong(first, last)}</span>
          <button
            type="button"
            className="page-btn"
            aria-label="Previous four weeks"
            disabled={page === 0}
            onClick={() => setPage(page - 1)}
          >
            ‹
          </button>
          <button
            type="button"
            className="page-btn"
            aria-label="Next four weeks"
            title={hasLater ? undefined : "Nothing is booked after these weeks"}
            disabled={!hasLater}
            onClick={() => setPage(page + 1)}
          >
            ›
          </button>
        </div>
      </div>

      {upcoming.bookings.length === 0 ? (
        <div className="empty">No upcoming bookings.</div>
      ) : (
        <>
          <div className="cal-weekdays" aria-hidden="true">
            {WEEKDAYS.map((d) => (
              <span key={d}>{d}</span>
            ))}
          </div>
          {weeks.map((week) => (
            <Week
              key={week.days[0].ymd}
              week={week}
              open={open.has(week.days[0].ymd)}
              onToggle={() => toggleWeek(week.days[0].ymd)}
              onPick={onPick}
            />
          ))}
        </>
      )}
    </section>
  );
}

function Week({
  week,
  open,
  onToggle,
  onPick,
}: {
  week: CalendarWeek;
  open: boolean;
  onToggle: () => void;
  onPick: (booking: UpcomingBooking) => void;
}) {
  const { shown, hidden } = foldWeek(week.bars);
  const folds = hidden.some((n) => n > 0);
  const bars = open ? week.bars : shown;
  // The bars' rows, then the one that opens or closes the fold.
  const rows = Math.max(
    MIN_ROWS,
    bars.reduce((n, b) => Math.max(n, b.row + 1), 0) + (folds ? 1 : 0),
  );
  const toggleRow = rows + 1;

  return (
    <div
      className="cal-week"
      style={{ gridTemplateRows: `30px repeat(${rows}, 26px) 6px` }}
    >
      {week.days.map(({ ymd, isToday, isPast }, i) => (
        <div
          key={ymd}
          className={`cal-day ${isToday ? "today" : ""} ${isPast ? "past" : ""}`}
          style={{ gridColumn: i + 1 }}
          aria-current={isToday ? "date" : undefined}
        >
          <time dateTime={ymd}>
            {i === 0 || ymd.endsWith("-01")
              ? formatDayMonth(ymd)
              : Number(ymd.slice(8))}
          </time>
        </div>
      ))}

      {bars.map((bar) => (
        <Bar key={bar.booking.id} bar={bar} onPick={onPick} />
      ))}

      {folds && open && (
        <button
          type="button"
          className="cal-more"
          style={{ gridColumn: "1 / -1", gridRow: toggleRow }}
          aria-expanded={true}
          onClick={onToggle}
        >
          Show less
        </button>
      )}
      {!open &&
        hidden.map((n, i) =>
          n > 0 ? (
            <button
              key={week.days[i].ymd}
              type="button"
              className="cal-more"
              style={{ gridColumn: i + 1, gridRow: toggleRow }}
              aria-expanded={false}
              aria-label={`${n} more on ${formatDayMonth(week.days[i].ymd)}`}
              onClick={onToggle}
            >
              +{n}
              <span className="cal-more-word"> more</span>
            </button>
          ) : null,
        )}
    </div>
  );
}

function Bar({
  bar: { booking, col, span, row, startsHere, endsHere },
  onPick,
}: {
  bar: CalendarBar;
  onPick: (booking: UpcomingBooking) => void;
}) {
  const name = booking.fullName || booking.email || "No name";
  const plan = bookingTypeLabel(booking);
  const time = startsHere ? timeOf(booking.from) : "";
  const label = `${name}, ${plan}, ${formatDateRangeShort(booking.from, booking.to)}, ${booking.status}`;
  return (
    <button
      type="button"
      className={`cal-bar ${booking.status} ${startsHere ? "starts" : ""} ${endsHere ? "ends" : ""}`}
      style={{ gridColumn: `${col + 1} / span ${span}`, gridRow: row + 2 }}
      title={label}
      aria-label={label}
      onClick={() => onPick(booking)}
    >
      {time && <span className="cal-time">{time} </span>}
      <strong>{name}</strong> <span className="cal-plan">{plan}</span>
    </button>
  );
}
