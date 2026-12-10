import { describe, expect, it } from "vitest";
import {
  calendarSpan,
  escapeIcsText,
  foldIcsLine,
  googleCalendarUrl,
  icsCalendar,
  sequenceOf,
  zonedEpochMs,
  type CalendarEvent,
} from "@/lib/calendar";

const ZONE = "Europe/Tirane";
const STAMP = new Date("2026-10-01T08:00:00Z");

const DAY: CalendarEvent = {
  uid: "bk_1@booking.example.test",
  span: { kind: "days", start: "20261014", end: "20261015" },
  title: "Day Pass at Test Org",
  location: "Test Org, 1 Test St",
  description: "Your Day Pass booking at Test Org.\nhttps://example.test",
  sequence: 7,
};

const ROOM: CalendarEvent = {
  ...DAY,
  span: { kind: "timed", start: "2026-10-12T11:00", end: "2026-10-12T14:00" },
  title: "Event Room at Test Org",
};

const linesOf = (ics: string) => ics.split("\r\n");

describe("calendarSpan", () => {
  it("covers a single bare date as one whole day", () => {
    expect(calendarSpan("2026-10-14", undefined)).toEqual({
      kind: "days",
      start: "20261014",
      end: "20261015",
    });
    expect(calendarSpan("2026-10-14", "2026-10-14")).toEqual({
      kind: "days",
      start: "20261014",
      end: "20261015",
    });
  });

  it("covers a pass's range through its last day", () => {
    expect(calendarSpan("2026-10-12", "2026-10-16")).toEqual({
      kind: "days",
      start: "20261012",
      end: "20261017",
    });
  });

  it("rolls the day after the last one over a month and a year", () => {
    expect(calendarSpan("2026-10-31", undefined)?.end).toBe("20261101");
    expect(calendarSpan("2026-12-28", "2026-12-31")?.end).toBe("20270101");
    expect(calendarSpan("2028-02-28", "2028-02-29")?.end).toBe("20280301");
  });

  it("keeps the hours when both ends carry a time", () => {
    expect(calendarSpan("2026-10-12T11:00", "2026-10-12T14:00")).toEqual({
      kind: "timed",
      start: "2026-10-12T11:00",
      end: "2026-10-12T14:00",
    });
  });

  it("keeps a timed stretch that runs past midnight", () => {
    expect(calendarSpan("2026-10-12T20:00", "2026-10-13T01:00")).toEqual({
      kind: "timed",
      start: "2026-10-12T20:00",
      end: "2026-10-13T01:00",
    });
  });

  it("falls back to the whole day when only one end says when", () => {
    expect(calendarSpan("2026-10-12T11:00", undefined)?.kind).toBe("days");
    expect(calendarSpan("2026-10-12T11:00", "2026-10-12")?.kind).toBe("days");
    expect(calendarSpan("2026-10-12", "2026-10-12T14:00")?.kind).toBe("days");
  });

  it("falls back to the whole day when the hours do not run forwards", () => {
    expect(calendarSpan("2026-10-12T14:00", "2026-10-12T11:00")).toEqual({
      kind: "days",
      start: "20261012",
      end: "20261013",
    });
    expect(calendarSpan("2026-10-12T11:00", "2026-10-12T11:00")?.kind).toBe(
      "days",
    );
  });

  it("ignores an end before the start", () => {
    expect(calendarSpan("2026-10-14", "2026-10-01")).toEqual({
      kind: "days",
      start: "20261014",
      end: "20261015",
    });
  });

  it("ignores an end it cannot read", () => {
    expect(calendarSpan("2026-10-14", "later")?.end).toBe("20261015");
  });

  it("is null without a start it can read", () => {
    expect(calendarSpan(undefined, undefined)).toBeNull();
    expect(calendarSpan("", "2026-10-14")).toBeNull();
    expect(calendarSpan("soon", undefined)).toBeNull();
    // Not a real day: Date would roll it into May.
    expect(calendarSpan("2026-04-31", undefined)).toBeNull();
    expect(calendarSpan("2026-13-01", undefined)).toBeNull();
  });
});

describe("zonedEpochMs", () => {
  const utc = (wall: string) =>
    new Date(zonedEpochMs(wall, ZONE)).toISOString();

  it("reads summer time two hours ahead of UTC", () => {
    expect(utc("2026-07-16T09:30")).toBe("2026-07-16T07:30:00.000Z");
  });

  it("reads winter time one hour ahead of UTC", () => {
    expect(utc("2026-12-15T11:00")).toBe("2026-12-15T10:00:00.000Z");
  });

  it("lands on the right side of the autumn clock change", () => {
    // Clocks go back at 03:00 on 25 October 2026.
    expect(utc("2026-10-24T23:30")).toBe("2026-10-24T21:30:00.000Z");
    expect(utc("2026-10-25T09:00")).toBe("2026-10-25T08:00:00.000Z");
  });

  it("lands on the right side of the spring clock change", () => {
    // Clocks go forward at 02:00 on 29 March 2026.
    expect(utc("2026-03-29T00:30")).toBe("2026-03-28T23:30:00.000Z");
    expect(utc("2026-03-29T09:00")).toBe("2026-03-29T07:00:00.000Z");
  });

  it("follows the zone it is given", () => {
    expect(
      new Date(zonedEpochMs("2026-07-16T09:30", "UTC")).toISOString(),
    ).toBe("2026-07-16T09:30:00.000Z");
  });
});

describe("sequenceOf", () => {
  it("counts seconds from the start of 2026", () => {
    expect(sequenceOf(new Date("2026-01-01T00:00:00Z"))).toBe(0);
    expect(sequenceOf(new Date("2026-01-01T00:01:00Z"))).toBe(60);
  });

  it("rises with each later send", () => {
    const first = sequenceOf(new Date("2026-10-12T08:00:00Z"));
    const second = sequenceOf(new Date("2026-10-12T08:00:05Z"));
    expect(second).toBeGreaterThan(first);
  });

  it("never goes below zero or off the scale", () => {
    expect(sequenceOf(new Date("2025-06-01T00:00:00Z"))).toBe(0);
    expect(sequenceOf(new Date(NaN))).toBe(0);
    expect(sequenceOf(new Date("2060-01-01T00:00:00Z"))).toBeLessThan(2 ** 31);
  });
});

describe("escapeIcsText", () => {
  it("escapes the characters RFC 5545 reserves", () => {
    expect(escapeIcsText("a;b,c\\d")).toBe("a\\;b\\,c\\\\d");
  });

  it("turns a line break of either kind into \\n", () => {
    expect(escapeIcsText("one\ntwo\r\nthree")).toBe("one\\ntwo\\nthree");
  });

  it("leaves ordinary text alone", () => {
    expect(escapeIcsText("Day Pass at Test Org")).toBe("Day Pass at Test Org");
  });
});

describe("foldIcsLine", () => {
  const bytes = (s: string) => new TextEncoder().encode(s).length;

  it("leaves a line of 75 octets whole", () => {
    const line = "x".repeat(75);
    expect(foldIcsLine(line)).toBe(line);
  });

  it("continues a longer line on lines opening with a space, none over 75 octets", () => {
    const folded = foldIcsLine(`DESCRIPTION:${"x".repeat(300)}`).split("\r\n");
    expect(folded.length).toBeGreaterThan(1);
    for (const part of folded) expect(bytes(part)).toBeLessThanOrEqual(75);
    for (const part of folded.slice(1)) expect(part.startsWith(" ")).toBe(true);
    expect(folded.map((p, i) => (i ? p.slice(1) : p)).join("")).toBe(
      `DESCRIPTION:${"x".repeat(300)}`,
    );
  });

  it("never splits a multi-byte character across lines", () => {
    const line = `SUMMARY:${"ë".repeat(120)}`;
    const folded = foldIcsLine(line).split("\r\n");
    for (const part of folded) {
      expect(bytes(part)).toBeLessThanOrEqual(75);
      expect(part).not.toContain("�");
    }
    expect(folded.map((p, i) => (i ? p.slice(1) : p)).join("")).toBe(line);
  });
});

describe("icsCalendar", () => {
  it("publishes one event, never an invitation", () => {
    const lines = linesOf(icsCalendar(DAY, ZONE, STAMP));
    expect(lines[0]).toBe("BEGIN:VCALENDAR");
    expect(lines).toContain("VERSION:2.0");
    expect(lines).toContain("PRODID:-//Innospace//Bookings//EN");
    expect(lines).toContain("METHOD:PUBLISH");
    expect(lines.filter((l) => l === "BEGIN:VEVENT")).toHaveLength(1);
    expect(lines).toContain("STATUS:CONFIRMED");
    expect(lines.at(-2)).toBe("END:VCALENDAR");
    // Every line, the last included, ends in CRLF.
    expect(lines.at(-1)).toBe("");
  });

  it("carries the id, the sequence and when it was written", () => {
    const lines = linesOf(icsCalendar(DAY, ZONE, STAMP));
    expect(lines).toContain("UID:bk_1@booking.example.test");
    expect(lines).toContain("SEQUENCE:7");
    expect(lines).toContain("DTSTAMP:20261001T080000Z");
  });

  it("writes whole days as dates that leave the day free", () => {
    const lines = linesOf(icsCalendar(DAY, ZONE, STAMP));
    expect(lines).toContain("DTSTART;VALUE=DATE:20261014");
    expect(lines).toContain("DTEND;VALUE=DATE:20261015");
    expect(lines).toContain("TRANSP:TRANSPARENT");
  });

  it("writes a timed booking in UTC, read from the zone's wall clock, as busy", () => {
    const lines = linesOf(icsCalendar(ROOM, ZONE, STAMP));
    expect(lines).toContain("DTSTART:20261012T090000Z");
    expect(lines).toContain("DTEND:20261012T120000Z");
    expect(lines).toContain("TRANSP:OPAQUE");
  });

  it("shifts by one hour less in winter", () => {
    const winter: CalendarEvent = {
      ...ROOM,
      span: {
        kind: "timed",
        start: "2026-12-15T11:00",
        end: "2026-12-15T14:00",
      },
    };
    expect(icsCalendar(winter, ZONE, STAMP)).toContain(
      "DTSTART:20261215T100000Z",
    );
  });

  it("escapes the text it is given", () => {
    const ics = icsCalendar(
      { ...DAY, title: "Pass; desk, window", location: "A\\B" },
      ZONE,
      STAMP,
    );
    expect(ics).toContain("SUMMARY:Pass\\; desk\\, window");
    expect(ics).toContain("LOCATION:A\\\\B");
    expect(ics).toContain(
      "DESCRIPTION:Your Day Pass booking at Test Org.\\nhttps://example.test",
    );
  });

  it("folds a long description instead of sending an over-long line", () => {
    const ics = icsCalendar(
      { ...DAY, description: "word ".repeat(80) },
      ZONE,
      STAMP,
    );
    for (const line of linesOf(ics)) {
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    }
  });
});

describe("googleCalendarUrl", () => {
  const params = (e: CalendarEvent) =>
    new URL(googleCalendarUrl(e, ZONE)).searchParams;

  it("opens Google's add-event page", () => {
    const url = new URL(googleCalendarUrl(DAY, ZONE));
    expect(url.origin + url.pathname).toBe(
      "https://calendar.google.com/calendar/render",
    );
    expect(url.searchParams.get("action")).toBe("TEMPLATE");
  });

  it("names the event, its place and its details", () => {
    expect(params(DAY).get("text")).toBe("Day Pass at Test Org");
    expect(params(DAY).get("location")).toBe("Test Org, 1 Test St");
    expect(params(DAY).get("details")).toBe(DAY.description);
  });

  it("gives whole days as dates, the end exclusive", () => {
    expect(params(DAY).get("dates")).toBe("20261014/20261015");
  });

  it("gives a timed booking as wall-clock stamps in the named zone", () => {
    expect(params(ROOM).get("dates")).toBe("20261012T110000/20261012T140000");
    expect(params(ROOM).get("ctz")).toBe("Europe/Tirane");
  });

  it("encodes text that would break out of the query", () => {
    const url = googleCalendarUrl({ ...DAY, title: "A&B=C #1" }, ZONE);
    expect(url).not.toContain("A&B=C #1");
    expect(new URL(url).searchParams.get("text")).toBe("A&B=C #1");
  });
});
