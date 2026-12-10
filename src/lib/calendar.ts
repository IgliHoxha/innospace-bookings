// A confirmed booking as a calendar file and a Google Calendar link; published, never an invitation.
import { pad2, zonedStamp } from "./datetime";

/** Whole days ("YYYYMMDD", the end exclusive) or a timed stretch on the space's wall clock ("YYYY-MM-DDTHH:mm"). */
export type CalendarSpan =
  | { kind: "days"; start: string; end: string }
  | { kind: "timed"; start: string; end: string };

export interface CalendarEvent {
  /** Stable per booking, so a later file updates the same entry. */
  uid: string;
  span: CalendarSpan;
  title: string;
  location: string;
  description: string;
  /** Rises with every send, so a newer file replaces an older one. */
  sequence: number;
}

type Moment = { y: number; mo: number; d: number; time: string };

function parse(value: string | undefined): Moment | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}:\d{2}))?/.exec(value ?? "");
  if (!m) return null;
  const [y, mo, d] = [+m[1], +m[2], +m[3]];
  // Date.UTC rolls 31 April into May, so a date that does not read back is not real.
  const real = new Date(Date.UTC(y, mo - 1, d));
  if (real.getUTCMonth() !== mo - 1 || real.getUTCDate() !== d) return null;
  return { y, mo, d, time: m[4] ?? "" };
}

const ymd = (p: Moment): string => `${p.y}${pad2(p.mo)}${pad2(p.d)}`;
const wall = (p: Moment): string =>
  `${p.y}-${pad2(p.mo)}-${pad2(p.d)}T${p.time}`;

/** What a booking's `from` and `to` cover, or null without a readable start. */
export function calendarSpan(
  from: string | undefined,
  to: string | undefined,
): CalendarSpan | null {
  const first = parse(from);
  if (!first) return null;
  const end = parse(to);
  const last = end && ymd(end) >= ymd(first) ? end : first;

  // Timed only when both ends say when: a start alone has no length.
  if (first.time && end?.time && wall(end) > wall(first)) {
    return { kind: "timed", start: wall(first), end: wall(end) };
  }
  // A whole-day entry ends on the morning after its last day.
  const after = new Date(Date.UTC(last.y, last.mo - 1, last.d + 1));
  return {
    kind: "days",
    start: ymd(first),
    end: after.toISOString().slice(0, 10).replace(/-/g, ""),
  };
}

// Counted from here, so the number stays small enough for every client's integer.
const SEQUENCE_EPOCH_MS = Date.UTC(2026, 0, 1);

/** Seconds since 2026: each later send carries a higher one. */
export function sequenceOf(at: Date): number {
  const ms = at.getTime();
  if (!Number.isFinite(ms)) return 0;
  return Math.max(0, Math.floor((ms - SEQUENCE_EPOCH_MS) / 1000));
}

/** "20260716T073000Z", the UTC form every calendar reads the same way. */
function utcStamp(ms: number): string {
  return new Date(ms)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
}

/** The instant a wall clock ("YYYY-MM-DDTHH:mm") names in `zone`. */
export function zonedEpochMs(wallClock: string, zone: string): number {
  const asUtc = Date.parse(`${wallClock}:00Z`);
  // What the zone's clock reads at an instant gives its offset there.
  const offsetAt = (ms: number) =>
    Date.parse(`${zonedStamp(new Date(ms), zone)}:00Z`) - ms;
  // Twice, so an hour next to a clock change lands on the right side of it.
  return asUtc - offsetAt(asUtc - offsetAt(asUtc));
}

/** RFC 5545 text: backslash, semicolon and comma are escaped, a line break becomes \n. */
export function escapeIcsText(s: string): string {
  return s
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r?\n/g, "\\n");
}

const encoder = new TextEncoder();

/** Lines are capped at 75 octets; the rest continues on lines opening with one space. */
export function foldIcsLine(line: string): string {
  const parts: string[] = [];
  let current = "";
  let bytes = 0;
  let limit = 75;
  // By code point, so a multi-byte character is never split across lines.
  for (const ch of line) {
    const size = encoder.encode(ch).length;
    if (bytes + size > limit) {
      parts.push(current);
      current = "";
      bytes = 0;
      // The leading space of a continuation counts towards its 75.
      limit = 74;
    }
    current += ch;
    bytes += size;
  }
  parts.push(current);
  return parts.join("\r\n ");
}

function whenLines(span: CalendarSpan, zone: string): string[] {
  if (span.kind === "days") {
    return [
      `DTSTART;VALUE=DATE:${span.start}`,
      `DTEND;VALUE=DATE:${span.end}`,
      // A pass covers the day without blocking it.
      "TRANSP:TRANSPARENT",
    ];
  }
  return [
    `DTSTART:${utcStamp(zonedEpochMs(span.start, zone))}`,
    `DTEND:${utcStamp(zonedEpochMs(span.end, zone))}`,
    "TRANSP:OPAQUE",
  ];
}

/** One VCALENDAR holding the event; `zone` is where its wall clock is read. */
export function icsCalendar(
  e: CalendarEvent,
  zone: string,
  stamp: Date,
): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Innospace//Bookings//EN",
    "CALSCALE:GREGORIAN",
    // Published, not an invitation: an invitation from an unknown sender makes Gmail offer "Report spam".
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${e.uid}`,
    `SEQUENCE:${e.sequence}`,
    `DTSTAMP:${utcStamp(stamp.getTime())}`,
    ...whenLines(e.span, zone),
    `SUMMARY:${escapeIcsText(e.title)}`,
    `LOCATION:${escapeIcsText(e.location)}`,
    `DESCRIPTION:${escapeIcsText(e.description)}`,
    "STATUS:CONFIRMED",
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return `${lines.map(foldIcsLine).join("\r\n")}\r\n`;
}

/** Google's own "add event" page for the event. */
export function googleCalendarUrl(e: CalendarEvent, zone: string): string {
  // Google reads a timed stamp in the zone the link names.
  const stamp = (wallClock: string) => `${wallClock.replace(/[-:]/g, "")}00`;
  const dates =
    e.span.kind === "days"
      ? `${e.span.start}/${e.span.end}`
      : `${stamp(e.span.start)}/${stamp(e.span.end)}`;
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: e.title,
    dates,
    ctz: zone,
    details: e.description,
    location: e.location,
  });
  return `https://calendar.google.com/calendar/render?${params}`;
}
