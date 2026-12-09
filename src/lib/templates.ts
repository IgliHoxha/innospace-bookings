// Pure email-template helpers shared by the mailer and the dashboard preview. No env access, so client-safe.
import { formatDateRangeLong } from "./datetime";
import type {
  Booking,
  BookingPlan,
  BookingStatus,
  ContactInfo,
  Pricing,
} from "./types";

export type EmailStatus = Extract<BookingStatus, "confirmed" | "cancelled">;

// Display label + billing period for each plan slug.
const PLAN_META: Record<BookingPlan, { label: string; period: string }> = {
  "daily-pass": { label: "Day Pass", period: "day" },
  "weekly-pass": { label: "Weekly Pass", period: "week" },
  "monthly-pass": { label: "Monthly Pass", period: "month" },
  "event-room": { label: "Event Room", period: "booking" },
  "interview-room": {
    label: "Interview Room",
    period: "booking of up to 3 hours",
  },
};

// Sign-off and contact block for the confirmation email: only configured details appear, the org name closes it.
function signOff(contact: ContactInfo): string[] {
  const lines: string[] = [];
  if (contact.name) lines.push(contact.name);
  lines.push("", contact.org);
  if (contact.address) lines.push(contact.address);
  const access = [contact.accessApt1, contact.accessApt2].filter(
    (a): a is string => !!a,
  );
  if (access.length) {
    lines.push("", "⚠️ Important access instructions:");
    for (const a of access) lines.push("", a);
  }
  if (contact.mapsUrl)
    lines.push("", `View on Google Maps: ${contact.mapsUrl}`);
  const rows: string[] = [];
  if (contact.phone) rows.push(`Phone: ${contact.phone}`);
  if (contact.email) rows.push(`Email: ${contact.email}`);
  if (contact.nid) rows.push(`NID: ${contact.nid}`);
  if (rows.length) lines.push("", ...rows);
  return lines;
}

// A currency written as a word ("Lek") takes a space; a symbol ("€") does not.
function money(amount: string, currency: string): string {
  return /^[a-z]/i.test(currency)
    ? `${amount} ${currency}`
    : `${amount}${currency}`;
}

// "a", "a or b", "a, b or c".
function anyOf(parts: string[]): string {
  if (parts.length < 3) return parts.join(" or ");
  return `${parts.slice(0, -1).join(", ")} or ${parts[parts.length - 1]}`;
}

/** The rate sentence for a booking's plan, or null when it isn't priced. */
export function priceLineFor(
  booking: Booking,
  pricing: Pricing,
): string | null {
  if (!booking.plan) return null;
  const cur = pricing.currency;

  if (booking.plan === "event-room") {
    const { hour, halfDay, day } = pricing.eventRoom ?? {};
    const roomCur = pricing.eventRoom?.currency ?? cur;
    const parts: string[] = [];
    if (hour) parts.push(`${money(hour, roomCur)} per hour (minimum 3 hours)`);
    if (halfDay) parts.push(`${money(halfDay, roomCur)} per half day`);
    if (day) parts.push(`${money(day, roomCur)} per day`);
    return parts.length ? `The Event Room rate is ${anyOf(parts)}.` : null;
  }

  const meta = PLAN_META[booking.plan];
  const amount = pricing.plans[booking.plan];
  if (!meta || !amount) return null;
  const planCur = pricing.planCurrencies?.[booking.plan] ?? cur;
  return `The ${meta.label} rate is ${money(amount, planCur)} per ${meta.period}.`;
}

function titleCase(s: string): string {
  return s
    .replace(/[-/]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\w\S*/g, (w) => w.charAt(0).toUpperCase() + w.slice(1));
}

export function bookingTypeLabel(booking: Booking): string {
  if (!booking.plan) return "Booking";
  return PLAN_META[booking.plan]?.label ?? titleCase(booking.plan);
}

/** The booked dates as email copy, e.g. "1-3 July 2026". */
export function datesText(booking: Booking): string {
  return (
    formatDateRangeLong(booking.from, booking.to) ?? "your requested dates"
  );
}

export function emailSubject(status: EmailStatus, booking?: Booking): string {
  if (status === "cancelled") return "Update on your Innospace booking";
  const type = booking ? bookingTypeLabel(booking) : "Booking";
  const dates = booking ? datesText(booking) : "";
  return `Re: ${type} Booking Confirmation${dates ? ` for ${dates}` : ""}`;
}

export function emailHeading(status: EmailStatus): string {
  return status === "confirmed" ? "Booking confirmed" : "Booking cancelled";
}

/** The snippet under the subject. Without one, clients scrape the wordmark and show "innospaceTIRANA". */
export function emailPreheader(
  booking: Booking,
  status: EmailStatus,
  contact: ContactInfo,
): string {
  const what = `${bookingTypeLabel(booking)} for ${datesText(booking)} at ${contact.org}.`;
  // Long enough to fill the snippet alone: padding cannot be relied on.
  return status === "cancelled"
    ? `Cancelled: ${what} We were not able to confirm these dates, and we would gladly look at another time whenever suits you.`
    : `Confirmed: ${what} Everything we have for your visit is below, and you can reply to this email if anything needs changing.`;
}

export function firstName(booking: Booking): string {
  return booking.fullName?.trim() ? booking.fullName.trim().split(" ")[0] : "";
}

function confirmedBody(
  booking: Booking,
  pricing: Pricing,
  contact: ContactInfo,
): string {
  const type = bookingTypeLabel(booking).toLowerCase();
  const dates = datesText(booking);
  const priceLine = priceLineFor(booking, pricing);
  const lines = [
    `Hi ${firstName(booking) || "there"},`,
    "",
    `Thank you for your message and your interest in our ${type}.`,
    "",
    `We confirm that the ${type} is available for ${dates}.`,
  ];
  if (priceLine) lines.push("", priceLine);
  lines.push("", "Looking forward to your visit.", "", "Best regards,");
  lines.push(...signOff(contact));
  return lines.join("\n");
}

function cancelledBody(booking: Booking, contact: ContactInfo): string {
  const first = firstName(booking);
  return [
    first ? `Hello ${first},` : "Hello,",
    "",
    `Thank you for your request and your interest in ${contact.org}.`,
    "",
    "We are very sorry to inform you that, at the moment, we are fully booked and unfortunately unable to confirm your workspace reservation for the requested date.",
    "",
    "We sincerely apologize for the inconvenience and hope to have the opportunity to welcome you on another occasion.",
    "",
    "Thank you for your understanding.",
    "",
    "Best regards,",
    contact.org,
  ].join("\n");
}

// A status in the guest's words: "new" means nothing to them.
const GUEST_STATUS: Record<BookingStatus, string> = {
  new: "Awaiting confirmation",
  confirmed: "Confirmed",
  cancelled: "Cancelled",
  deleted: "Removed",
};

export function guestStatusLabel(status: BookingStatus): string {
  return GUEST_STATUS[status];
}

/** What was asked for and where it stands, as label and value rows. A row with nothing to say is left out. */
export function bookingSummary(booking: Booking): [string, string][] {
  const rows: [string, string][] = [["Booking", bookingTypeLabel(booking)]];
  const dates = formatDateRangeLong(booking.from, booking.to);
  if (dates) rows.push(["Dates", dates]);
  rows.push(["Status", guestStatusLabel(booking.status)]);
  return rows;
}

/** The line above the cancel button the mailer puts under a confirmation, whatever its body was edited to. */
export const CONFIRMED_CANCEL_HINT =
  "If your plans change, you can cancel your booking here:";

export const RECEIVED_EMAIL_HEADING = "Booking request received";

export function receivedEmailSubject(booking: Booking): string {
  const dates = formatDateRangeLong(booking.from, booking.to);
  return `Your ${bookingTypeLabel(booking)} request${dates ? ` for ${dates}` : ""} is awaiting confirmation`;
}

/** Long enough to fill a notification snippet by itself, like the status emails. */
export function receivedEmailPreheader(
  booking: Booking,
  contact: ContactInfo,
): string {
  return `Received: ${bookingTypeLabel(booking)} for ${datesText(booking)} at ${contact.org}. It is not confirmed yet, and we will email you again as soon as it is.`;
}

/** The received email's copy in the order it is laid out: the summary sits under `intro`, the cancel button under `outro`. */
export function receivedEmailText(
  booking: Booking,
  contact: ContactInfo,
): { intro: string; outro: string; signOff: string } {
  return {
    intro: [
      `Hi ${firstName(booking) || "there"},`,
      "",
      `Thank you for your booking request at ${contact.org}. We have received it, but it is not confirmed yet.`,
    ].join("\n"),
    outro: [
      "We will check availability and email you again as soon as your booking is confirmed.",
      "",
      "If your plans change, you can cancel the request here:",
    ].join("\n"),
    signOff: ["Best regards,", contact.org].join("\n"),
  };
}

// Editable body shown in the dashboard textarea; subject/shell added by the mailer.
export function emailBodyText(
  booking: Booking,
  status: EmailStatus,
  pricing: Pricing,
  contact: ContactInfo,
): string {
  if (status === "confirmed") return confirmedBody(booking, pricing, contact);
  return cancelledBody(booking, contact);
}
