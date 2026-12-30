import { describe, expect, it } from "vitest";
import * as t from "@/lib/templates";
import type { Booking, BookingPlan, ContactInfo, Pricing } from "@/lib/types";

const base: Booking = {
  id: "b1",
  createdAt: "2026-07-01T08:00:00.000Z",
  status: "new",
  fullName: "Ada Lovelace",
  email: "ada@example.com",
  plan: "daily-pass",
  from: "2026-07-01",
};

// The minimum a caller must supply: org + website, no optional detail lines.
const MINIMAL: ContactInfo = {
  org: "InnoSpace Tirana",
  url: "https://innospacetirana.com",
};

const FULL: ContactInfo = {
  ...MINIMAL,
  name: "Emi",
  address: "1 Test St",
  accessApt1: "Apt1: ring the bell",
  phone: "+355 1",
  email: "info@x.com",
};

const NO_PRICES: Pricing = { currency: "€", plans: {} };

// An hourly room booking as the website sends it: both ends carry a time.
const ROOM: Booking = {
  ...base,
  plan: "event-room",
  from: "2026-10-12T11:00",
  to: "2026-10-12T14:00",
};

describe("datesText", () => {
  it("falls back when the start date is missing or malformed", () => {
    expect(t.datesText({ ...base, from: undefined })).toBe(
      "your requested dates",
    );
    expect(t.datesText({ ...base, from: "not-a-date" })).toBe(
      "your requested dates",
    );
  });

  it("renders the booked range", () => {
    expect(t.datesText({ ...base, from: "2026-07-01", to: "2026-07-03" })).toBe(
      "1-3 July 2026",
    );
  });

  it("includes the hours of an event room booking", () => {
    expect(t.datesText(ROOM)).toBe("12 October 2026, 11:00-14:00");
  });
});

describe("an event room booking's hours in the email", () => {
  it("reach the subject and the preheader", () => {
    expect(t.emailSubject("confirmed", ROOM)).toBe(
      "Re: Event Room Booking Confirmation for 12 October 2026, 11:00-14:00",
    );
    expect(t.emailPreheader(ROOM, "confirmed", MINIMAL)).toContain(
      "Event Room for 12 October 2026, 11:00-14:00 at InnoSpace Tirana.",
    );
    expect(t.emailPreheader(ROOM, "cancelled", MINIMAL)).toContain(
      "Event Room for 12 October 2026, 11:00-14:00 at InnoSpace Tirana.",
    );
  });

  it("reach the confirmation body", () => {
    expect(t.emailBodyText(ROOM, "confirmed", NO_PRICES, MINIMAL)).toContain(
      "We confirm that the event room is available for 12 October 2026, 11:00-14:00.",
    );
  });

  it("stay out of a full-day booking, which has none", () => {
    const fullDay = { ...ROOM, from: "2026-10-12", to: "2026-10-12" };
    expect(t.emailSubject("confirmed", fullDay)).toBe(
      "Re: Event Room Booking Confirmation for 12 October 2026",
    );
  });
});

describe("labels + subjects", () => {
  it("bookingTypeLabel maps known plans, title-cases unknown, defaults when absent", () => {
    expect(t.bookingTypeLabel(base)).toBe("Day Pass");
    expect(t.bookingTypeLabel({ ...base, plan: undefined })).toBe("Booking");
    expect(
      t.bookingTypeLabel({ ...base, plan: "co-working" as BookingPlan }),
    ).toBe("Co Working");
  });

  it("emailSubject varies by status", () => {
    expect(t.emailSubject("cancelled")).toBe(
      "Update on your Innospace booking",
    );
    const confirmed = t.emailSubject("confirmed", base);
    expect(confirmed).toContain("Day Pass Booking Confirmation");
    expect(confirmed).toContain("1 July 2026");
  });

  it("emailSubject confirmed without a booking is generic", () => {
    expect(t.emailSubject("confirmed")).toBe(
      "Re: Booking Booking Confirmation",
    );
  });

  it("emailHeading varies by status", () => {
    expect(t.emailHeading("confirmed")).toBe("Booking confirmed");
    expect(t.emailHeading("cancelled")).toBe("Booking cancelled");
  });
});

describe("priceLineFor", () => {
  it("returns null without a plan, or when the plan has no amount", () => {
    expect(t.priceLineFor({ ...base, plan: undefined }, NO_PRICES)).toBeNull();
    expect(t.priceLineFor(base, NO_PRICES)).toBeNull();
  });

  it("prices a regular plan", () => {
    expect(
      t.priceLineFor(base, { currency: "€", plans: { "daily-pass": "15" } }),
    ).toBe("The Day Pass rate is 15€ per day.");
  });

  it("prices the interview room per hour", () => {
    const room: Booking = { ...base, plan: "interview-room" };
    expect(
      t.priceLineFor(room, {
        currency: "Lek",
        plans: { "interview-room": "1,500" },
      }),
    ).toBe("The Interview Room rate is 1,500 Lek per hour.");
  });

  it("prices the call booth per hour", () => {
    const booth: Booking = { ...base, plan: "call-booth" };
    expect(
      t.priceLineFor(booth, {
        currency: "Lek",
        plans: { "call-booth": "1,500" },
      }),
    ).toBe("The Call Booth rate is 1,500 Lek per hour.");
  });

  it("prices the event room by hour and/or day, else null", () => {
    const evt: Booking = { ...base, plan: "event-room" };
    expect(
      t.priceLineFor(evt, {
        ...NO_PRICES,
        eventRoom: { hour: "25", day: "170" },
      }),
    ).toBe(
      "The Event Room rate is 25€ per hour (minimum 3 hours) or 170€ per day.",
    );
    expect(t.priceLineFor(evt, { ...NO_PRICES, eventRoom: {} })).toBeNull();
    expect(t.priceLineFor(evt, NO_PRICES)).toBeNull(); // no eventRoom key
  });

  it("prices the event room in its own currency, half day included", () => {
    const evt: Booking = { ...base, plan: "event-room" };
    const lek: Pricing = {
      currency: "€",
      plans: { "daily-pass": "15" },
      eventRoom: {
        currency: "Lek",
        hour: "3,000",
        halfDay: "10,000",
        day: "18,000",
      },
    };
    expect(t.priceLineFor(evt, lek)).toBe(
      "The Event Room rate is 3,000 Lek per hour (minimum 3 hours), 10,000 Lek per half day or 18,000 Lek per day.",
    );
    // The room's currency never leaks into a pass.
    expect(t.priceLineFor(base, lek)).toBe("The Day Pass rate is 15€ per day.");
  });

  it("falls back to the shared currency when the room has none", () => {
    const evt: Booking = { ...base, plan: "event-room" };
    expect(
      t.priceLineFor(evt, {
        ...NO_PRICES,
        eventRoom: { halfDay: "90", day: "170" },
      }),
    ).toBe("The Event Room rate is 90€ per half day or 170€ per day.");
    expect(
      t.priceLineFor(evt, { ...NO_PRICES, eventRoom: { halfDay: "90" } }),
    ).toBe("The Event Room rate is 90€ per half day.");
    // A currency set with no amount still prices nothing.
    expect(
      t.priceLineFor(evt, { ...NO_PRICES, eventRoom: { currency: "Lek" } }),
    ).toBeNull();
  });

  it("puts a space before a currency word, never before a symbol", () => {
    const plans = { "daily-pass": "1,500" };
    expect(t.priceLineFor(base, { currency: "Lek", plans })).toBe(
      "The Day Pass rate is 1,500 Lek per day.",
    );
    expect(t.priceLineFor(base, { currency: "ALL", plans })).toBe(
      "The Day Pass rate is 1,500 ALL per day.",
    );
    expect(t.priceLineFor(base, { currency: "$", plans })).toBe(
      "The Day Pass rate is 1,500$ per day.",
    );
  });
});

describe("emailBodyText", () => {
  it("confirmed greets by first name and includes the dates", () => {
    const body = t.emailBodyText(base, "confirmed", NO_PRICES, MINIMAL);
    expect(body).toContain("Hi Ada,");
    expect(body).toContain("1 July 2026");
  });

  it("confirmed greets 'there' when no name, and includes the price line", () => {
    const body = t.emailBodyText(
      { ...base, fullName: undefined },
      "confirmed",
      { currency: "€", plans: { "daily-pass": "15" } },
      MINIMAL,
    );
    expect(body).toContain("Hi there,");
    expect(body).toContain("15€ per day");
  });

  it("cancelled greets by first name, or plainly when unset, and signs off as the org", () => {
    const body = t.emailBodyText(base, "cancelled", NO_PRICES, MINIMAL);
    expect(body).toContain("Hello Ada,");
    expect(body).toContain("InnoSpace Tirana");
    expect(
      t.emailBodyText(
        { ...base, fullName: undefined },
        "cancelled",
        NO_PRICES,
        MINIMAL,
      ),
    ).toContain("Hello,");
  });
});

describe("dailyLimitBody", () => {
  const BOOTH: Booking = {
    ...base,
    plan: "call-booth",
    from: "2026-10-13T15:00",
    to: "2026-10-13T16:00",
  };

  it("tells the guest the limit and the day it was reached", () => {
    expect(t.dailyLimitBody(BOOTH, MINIMAL, 2)).toBe(
      [
        "Hello Ada,",
        "",
        "Thank you for your request and your interest in InnoSpace Tirana.",
        "",
        "We are sorry, but we could not accept it: a guest can hold 2 call booth bookings a day, and you already have 2 for 13 October 2026.",
        "",
        "If you need more time, please contact us and we will gladly help.",
        "",
        "Best regards,",
        "InnoSpace Tirana",
      ].join("\n"),
    );
  });

  it("spells a limit of one out", () => {
    const body = t.dailyLimitBody(
      { ...BOOTH, plan: "interview-room" },
      MINIMAL,
      1,
    );
    expect(body).toContain(
      "a guest can hold one interview room booking a day, and you already have one for 13 October 2026.",
    );
  });

  it("closes on how to reach the space when that is configured", () => {
    const body = t.dailyLimitBody(BOOTH, FULL, 2);
    expect(
      body.endsWith("Phone: +355 1\nWhatsApp: +355 1\nEmail: info@x.com"),
    ).toBe(true);
  });

  it("greets a guest with no name and survives a missing day", () => {
    const body = t.dailyLimitBody(
      { ...BOOTH, fullName: undefined, from: undefined },
      MINIMAL,
      2,
    );
    expect(body.startsWith("Hello,\n")).toBe(true);
    expect(body).toContain("you already have 2 for that day.");
  });
});

describe("contact footer", () => {
  it("confirmed email includes only the contact fields provided", () => {
    const body = t.emailBodyText(base, "confirmed", NO_PRICES, FULL);
    expect(body).toContain("Emi");
    expect(body).toContain("1 Test St");
    expect(body).toContain("Important access instructions");
    expect(body).toContain("Apt1: ring the bell");
    expect(body).toContain("Phone: +355 1");
    expect(body).toContain("Email: info@x.com");
    expect(body).not.toContain("NID:"); // not provided
  });

  it("omits every optional line when only the org is configured", () => {
    const body = t.emailBodyText(base, "confirmed", NO_PRICES, MINIMAL);
    expect(body).toContain("InnoSpace Tirana"); // org always closes the email
    expect(body).not.toContain("Phone:");
    expect(body).not.toContain("access instructions");
  });
});

describe("guestStatusLabel", () => {
  it("puts each status in the guest's words", () => {
    expect(t.guestStatusLabel("new")).toBe("Awaiting confirmation");
    expect(t.guestStatusLabel("confirmed")).toBe("Confirmed");
    expect(t.guestStatusLabel("cancelled")).toBe("Cancelled");
    expect(t.guestStatusLabel("deleted")).toBe("Removed");
  });
});

describe("bookingSummary", () => {
  it("lists the plan, the dates and the status", () => {
    expect(t.bookingSummary(base)).toEqual([
      ["Booking", "Day Pass"],
      ["Dates", "1 July 2026"],
      ["Status", "Awaiting confirmation"],
    ]);
  });

  it("keeps the hours of a room booking", () => {
    expect(t.bookingSummary(ROOM)[1]).toEqual([
      "Dates",
      "12 October 2026, 11:00-14:00",
    ]);
  });

  it("leaves the dates out when none were given or they cannot be read", () => {
    const rows = (from?: string) =>
      t.bookingSummary({ ...base, from }).map(([label]) => label);
    expect(rows(undefined)).toEqual(["Booking", "Status"]);
    expect(rows("soon")).toEqual(["Booking", "Status"]);
  });

  it("follows the booking's status", () => {
    const status = (b: Booking) => t.bookingSummary(b).at(-1);
    expect(status({ ...base, status: "confirmed" })).toEqual([
      "Status",
      "Confirmed",
    ]);
    expect(status({ ...base, status: "cancelled" })).toEqual([
      "Status",
      "Cancelled",
    ]);
  });
});

describe("the received email's copy", () => {
  it("says in the subject that the request is not confirmed yet", () => {
    expect(t.receivedEmailSubject(base)).toBe(
      "Your Day Pass request for 1 July 2026 is awaiting confirmation",
    );
    expect(t.receivedEmailSubject(ROOM)).toBe(
      "Your Event Room request for 12 October 2026, 11:00-14:00 is awaiting confirmation",
    );
  });

  it("drops the dates from the subject when there are none", () => {
    expect(t.receivedEmailSubject({ ...base, from: undefined })).toBe(
      "Your Day Pass request is awaiting confirmation",
    );
  });

  it("never reads as a confirmation", () => {
    expect(t.receivedEmailSubject(base)).not.toMatch(/confirmed|Confirmation/);
    expect(t.RECEIVED_EMAIL_HEADING).toBe("Booking request received");
  });

  it("names the booking, the organisation and the wait in the preheader", () => {
    const preheader = t.receivedEmailPreheader(base, MINIMAL);
    expect(preheader).toContain(
      "Received: Day Pass for 1 July 2026 at InnoSpace Tirana.",
    );
    expect(preheader).toContain("not confirmed yet");
    // Long enough to fill a notification snippet without the padding.
    expect(preheader.length).toBeGreaterThanOrEqual(110);
  });

  it("greets by first name and says it is not confirmed yet", () => {
    const { intro } = t.receivedEmailText(base, MINIMAL);
    expect(intro.split("\n")[0]).toBe("Hi Ada,");
    expect(intro).toContain("booking request at InnoSpace Tirana");
    expect(intro).toContain("it is not confirmed yet");
  });

  it("greets 'there' when no name was given", () => {
    const { intro } = t.receivedEmailText(
      { ...base, fullName: undefined },
      MINIMAL,
    );
    expect(intro.split("\n")[0]).toBe("Hi there,");
  });

  it("promises a second email", () => {
    const { outro } = t.receivedEmailText(base, MINIMAL);
    expect(outro).toBe(
      "We will check availability and email you again as soon as your booking is confirmed.",
    );
  });

  it("signs off as the organisation, without the access details a confirmed guest gets", () => {
    const { intro, outro, signOff } = t.receivedEmailText(base, FULL);
    expect(signOff.split("\n")).toEqual([
      "Best regards,",
      "InnoSpace Tirana",
      "",
      "Phone: +355 1",
      "WhatsApp: +355 1",
      "Email: info@x.com",
    ]);
    const all = [intro, outro, signOff].join("\n");
    expect(all).not.toContain("access instructions");
    expect(all).not.toContain("1 Test St");
  });

  it("signs off with the organisation alone when no contact is configured", () => {
    expect(t.receivedEmailText(base, MINIMAL).signOff).toBe(
      "Best regards,\nInnoSpace Tirana",
    );
  });
});

describe("the contact rows", () => {
  it("offer the phone on WhatsApp too, right under it", () => {
    const lines = t
      .emailBodyText(base, "confirmed", NO_PRICES, FULL)
      .split("\n");
    const phone = lines.indexOf("Phone: +355 1");
    expect(phone).toBeGreaterThan(-1);
    expect(lines.slice(phone, phone + 3)).toEqual([
      "Phone: +355 1",
      "WhatsApp: +355 1",
      "Email: info@x.com",
    ]);
  });

  it("show no WhatsApp line without a phone", () => {
    const body = t.emailBodyText(base, "confirmed", NO_PRICES, {
      ...MINIMAL,
      email: "info@x.com",
    });
    expect(body).toContain("Email: info@x.com");
    expect(body).not.toContain("WhatsApp");
  });

  it("keep the NID last, on the confirmation only", () => {
    const withNid = { ...FULL, nid: "L00000000A" };
    const body = t.emailBodyText(base, "confirmed", NO_PRICES, withNid);
    expect(body.trimEnd().endsWith("NID: L00000000A")).toBe(true);
    expect(t.receivedEmailText(base, withNid).signOff).not.toContain("NID");
  });

  it("label the WhatsApp line as the mailer looks for it", () => {
    expect(t.WHATSAPP_LABEL).toBe("WhatsApp:");
  });
});

describe("the closing buttons' copy", () => {
  it("words the cancel button and its note for a booking", () => {
    expect(t.CANCEL_LABEL).toBe("Cancel this booking");
    expect(t.CANCEL_NOTE).toBe(
      "Only you have this link, and it stops working once the booking has passed.",
    );
  });

  it("names the attached file in the calendar note", () => {
    expect(t.CALENDAR_LABEL).toBe("Add to Google Calendar");
    expect(t.CALENDAR_FILE).toBe("booking.ics");
    expect(t.CALENDAR_NOTE).toBe(
      "For Apple Calendar, Outlook and others, open the attached booking.ics.",
    );
  });
});

describe("calendarCopy", () => {
  it("titles the entry with the plan and the organisation", () => {
    expect(t.calendarCopy(base, MINIMAL).title).toBe(
      "Day Pass at InnoSpace Tirana",
    );
    expect(t.calendarCopy(ROOM, MINIMAL).title).toBe(
      "Event Room at InnoSpace Tirana",
    );
  });

  it("locates it at the organisation, with the address when there is one", () => {
    expect(t.calendarCopy(base, MINIMAL).location).toBe("InnoSpace Tirana");
    expect(t.calendarCopy(base, FULL).location).toBe(
      "InnoSpace Tirana, 1 Test St",
    );
  });

  it("describes the booking, how to ask about it, and the website", () => {
    expect(t.calendarCopy(base, FULL).description.split("\n")).toEqual([
      "Your Day Pass booking at InnoSpace Tirana.",
      "Questions: +355 1, info@x.com",
      "https://innospacetirana.com",
    ]);
  });

  it("leaves the questions line out when no contact is configured", () => {
    expect(t.calendarCopy(base, MINIMAL).description.split("\n")).toEqual([
      "Your Day Pass booking at InnoSpace Tirana.",
      "https://innospacetirana.com",
    ]);
  });

  it("carries nothing the guest typed", () => {
    const copy = t.calendarCopy(
      { ...base, fullName: "Zed", note: "secret note" },
      FULL,
    );
    expect(JSON.stringify(copy)).not.toMatch(/Zed|secret note/);
  });
});

describe("the guest's own cancel receipt", () => {
  const cancelled: Booking = { ...base, status: "cancelled" };

  it("says in the subject what was cancelled, not 'Update'", () => {
    expect(t.cancelNoticeSubject(cancelled)).toBe(
      "Your Day Pass booking for 1 July 2026 is cancelled",
    );
    expect(t.cancelNoticeSubject({ ...ROOM, status: "cancelled" })).toBe(
      "Your Event Room booking for 12 October 2026, 11:00-14:00 is cancelled",
    );
    expect(t.cancelNoticeSubject(cancelled)).not.toBe(
      t.emailSubject("cancelled", cancelled),
    );
  });

  it("drops the dates from the subject when there are none", () => {
    expect(t.cancelNoticeSubject({ ...cancelled, from: undefined })).toBe(
      "Your Day Pass booking is cancelled",
    );
  });

  it("names the booking and the organisation in the preheader, as the guest's own act", () => {
    const preheader = t.cancelNoticePreheader(cancelled, MINIMAL);
    expect(preheader).toContain(
      "Cancelled: Day Pass for 1 July 2026 at InnoSpace Tirana.",
    );
    expect(preheader).toContain("You cancelled this booking yourself");
    expect(preheader).not.toContain("not able to confirm");
    // Long enough to fill a notification snippet without the padding.
    expect(preheader.length).toBeGreaterThanOrEqual(110);
  });

  it("greets by first name, or 'there' without one", () => {
    const first = (b: Booking) =>
      t.cancelNoticeText(b, MINIMAL).intro.split("\n")[0];
    expect(first(cancelled)).toBe("Hi Ada,");
    expect(first({ ...cancelled, fullName: undefined })).toBe("Hi there,");
  });

  it("reads as a receipt: their own act, with no apology and nothing about being full", () => {
    const { intro, outro, signOff } = t.cancelNoticeText(cancelled, MINIMAL);
    expect(intro).toContain(
      "As you asked, your booking at InnoSpace Tirana is cancelled:",
    );
    expect(outro).toBe(
      "If that was a mistake or you would like another time, you are welcome to book again, or contact us and we will gladly help.",
    );
    expect([intro, outro, signOff].join("\n")).not.toMatch(
      /sorry|apolog|fully booked/i,
    );
  });

  it("signs off like the received email: the organisation and how to reach it", () => {
    expect(t.cancelNoticeText(cancelled, MINIMAL).signOff).toBe(
      "Best regards,\nInnoSpace Tirana",
    );
    expect(t.cancelNoticeText(cancelled, FULL).signOff).toBe(
      t.receivedEmailText(base, FULL).signOff,
    );
    expect(t.cancelNoticeText(cancelled, FULL).signOff).not.toContain(
      "access instructions",
    );
  });
});

describe("the notice of a cancel an admin made on the scheduler", () => {
  const cancelled: Booking = { ...base, status: "cancelled" };

  it("keeps the subject, which names what was cancelled either way", () => {
    expect(t.cancelNoticeSubject(cancelled)).toBe(
      "Your Day Pass booking for 1 July 2026 is cancelled",
    );
  });

  it("says sorry in the preheader and never that the guest did it", () => {
    const preheader = t.cancelNoticePreheader(cancelled, MINIMAL, "admin");
    expect(preheader).toContain(
      "Cancelled: Day Pass for 1 July 2026 at InnoSpace Tirana.",
    );
    expect(preheader).toContain("We are sorry that we had to cancel");
    expect(preheader).not.toContain("yourself");
    expect(preheader.length).toBeGreaterThanOrEqual(110);
  });

  it("apologises, without 'As you asked' and without claiming to be full", () => {
    const { intro, outro, signOff } = t.cancelNoticeText(
      cancelled,
      FULL,
      "admin",
    );
    expect(intro.split("\n")).toEqual([
      "Hi Ada,",
      "",
      "We are sorry to let you know that your booking at InnoSpace Tirana has been cancelled:",
    ]);
    expect(outro).toBe(
      "We apologise for the inconvenience. You are welcome to book another time, or contact us and we will gladly help.",
    );
    expect([intro, outro].join("\n")).not.toMatch(/As you asked|fully booked/);
    expect(signOff).toBe(t.cancelNoticeText(cancelled, FULL).signOff);
  });

  it("is the guest's receipt unless told otherwise", () => {
    expect(t.cancelNoticeText(cancelled, MINIMAL)).toEqual(
      t.cancelNoticeText(cancelled, MINIMAL, "guest"),
    );
    expect(t.cancelNoticePreheader(cancelled, MINIMAL)).toBe(
      t.cancelNoticePreheader(cancelled, MINIMAL, "guest"),
    );
  });
});
