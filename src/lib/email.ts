import { Resend, type Attachment } from "resend";
import {
  calendarSpan,
  googleCalendarUrl,
  icsCalendar,
  sequenceOf,
  type CalendarEvent,
} from "./calendar";
import {
  appBaseUrl,
  getContactFromEnv,
  getPricingFromEnv,
  optionalEnv,
  requireEnv,
} from "./env-app";
import { cancelUrl, guestCancelState } from "./guest-cancel";
import type { Booking, ContactInfo } from "./types";
import {
  REVIEW_EMAIL_HEADING,
  reviewEmailPreheader,
  reviewEmailSubject,
  reviewEmailText,
} from "./review";
import {
  CALENDAR_FILE,
  CALENDAR_LABEL,
  CALENDAR_NOTE,
  CANCEL_LABEL,
  CANCEL_NOTE,
  RECEIVED_EMAIL_HEADING,
  WHATSAPP_LABEL,
  bookingSummary,
  calendarCopy,
  emailBodyText,
  emailHeading,
  emailPreheader,
  emailSubject,
  cancelNoticePreheader,
  cancelNoticeSubject,
  cancelNoticeText,
  receivedEmailPreheader,
  receivedEmailSubject,
  receivedEmailText,
  type CancelledBy,
  type EmailStatus,
} from "./templates";

const BRAND = "#25bdad";
// Neutral ink, not brand plum: dark-mode inversion keeps hue, so a plum-tinted grey comes back pink.
const INK = "#000000";
const RED = "#b91c1c";
// Label grey, and the status badge's two grounds: amber while pending, pale red once cancelled.
const GREY = "#6b7280";
const AMBER_BG = "#fef3c7";
const AMBER_INK = "#92400e";
const RED_BG = "#fee2e2";
// Fine print under a button and the footer's name: a neutral grey with the contrast 12px copy needs.
const MUTED = "#767676";
const DIVIDER = "#eee";

// A booking's hours are Tirana's wall clock; the server runs in UTC.
const ZONE = "Europe/Tirane";

// Gmail's image proxy caches per URL, so bump this whenever logo-mark.svg changes.
const LOGO_VERSION = "6";

function emailLogoUrl(): string {
  return `${appBaseUrl()}/logo-mark.svg?v=${LOGO_VERSION}`;
}

// A PNG, not the dashboard's inline SVG: most mail apps will not draw an SVG image.
const CREDIT_MARK_VERSION = "1";
const CREDIT_URL = "https://stackrover.tech";

function creditMarkUrl(): string {
  return `${appBaseUrl()}/stackrover-mark.png?v=${CREDIT_MARK_VERSION}`;
}

// The hub's "Created by" pill: floated right and small enough to share a phone's line with the name.
function creditPill(): string {
  return `<a href="${CREDIT_URL}" style="float:right;display:inline-block;margin-left:8px;padding:3px 10px 3px 5px;font-size:11px;line-height:18px;white-space:nowrap;border-radius:999px;background:#f2f2f2;border:1px solid #e0e0e0;color:${INK};text-decoration:none"><img src="${escapeHtml(creditMarkUrl())}" alt="" width="18" height="18" style="width:18px;height:18px;vertical-align:middle;border:0;margin-right:6px" />Created by <strong>stackrover.tech</strong></a>`;
}

// 329x308 artwork at 32px tall. Clients that ignore CSS need the width attribute or reserve the full size.
const MARK_HEIGHT = 32;
const MARK_WIDTH = 34;

const FONT_STACK =
  "'IBM Plex Sans',system-ui,Segoe UI,Arial,sans-serif" as const;

// Mark as image, wordmark as HTML text so dark mode can invert it. Flat spans: Gmail split the table version.
function logoLockup(org: string): string {
  return `<img src="${escapeHtml(emailLogoUrl())}" alt="${escapeHtml(org)}" width="${MARK_WIDTH}" height="${MARK_HEIGHT}" style="width:${MARK_WIDTH}px;height:${MARK_HEIGHT}px;vertical-align:middle;border:0" /><span style="display:inline-block;vertical-align:middle;padding-left:11px;font-family:${FONT_STACK}"><span style="display:block;font-size:23px;line-height:1;letter-spacing:-0.3px;color:${INK}"><span style="font-weight:700">inno</span><span style="font-weight:400">space</span></span><span style="display:block;font-size:9px;line-height:1;letter-spacing:2.1px;padding-top:4px;color:${BRAND}">TIRANA</span></span>`;
}

// Lazy singleton, built on first send. No RESEND_API_KEY skips email; a null is not cached, so a later key works.
let _resend: Resend | null = null;
function client(): Resend | null {
  if (_resend) return _resend;
  const apiKey = optionalEnv("RESEND_API_KEY");
  if (!apiKey) {
    console.warn("[email] RESEND_API_KEY not set: skipping email.");
    return null;
  }
  _resend = new Resend(apiKey);
  return _resend;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// URL first so it claims a URL holding "@" or "+"; phones need a leading "+" so years and prices never match.
const LINKABLE =
  /(https?:\/\/[^\s<]+)|([\w.+-]+@[\w-]+(?:\.[\w-]+)+)|(\+\d[\d\s().-]{7,}\d)/g;

// Plain text to safe HTML. Addresses and phones are linked here, or Gmail and iOS paint them their own blue.
function textToHtml(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((para) => {
      const safe = escapeHtml(para)
        .replace(/\n/g, "<br/>")
        .replace(
          LINKABLE,
          (
            match: string,
            url: string | undefined,
            mail: string | undefined,
            phone: string | undefined,
            at: number,
            line: string,
          ) => {
            const link = (href: string, label: string) =>
              `<a href="${href}" style="color:${BRAND}">${label}</a>`;
            if (url) return link(url, url);
            if (mail) return link(`mailto:${mail}`, mail);
            // The same number, opened in WhatsApp rather than dialled.
            if (phone && line.slice(0, at).endsWith(`${WHATSAPP_LABEL} `))
              return link(`https://wa.me/${phone.replace(/\D/g, "")}`, phone);
            // tel: wants digits only; the visible text keeps its spacing.
            if (phone)
              return link(`tel:${phone.replace(/[^\d+]/g, "")}`, phone);
            return match;
          },
        );
      return `<p style="margin:0 0 14px;color:${INK};font-size:14px;line-height:1.6">${safe}</p>`;
    })
    .join("");
}

// Divs only: a table made Gmail split the card.
function summaryHtml(rows: [string, string][], cancelled = false): string {
  const [ground, ink] = cancelled ? [RED_BG, RED] : [AMBER_BG, AMBER_INK];
  const row = ([label, value]: [string, string]) => {
    const shown =
      label === "Status"
        ? `<span style="display:inline-block;padding:1px 10px;border-radius:999px;background:${ground};color:${ink};font-size:12px;font-weight:600">${escapeHtml(value)}</span>`
        : `<strong>${escapeHtml(value)}</strong>`;
    return `<div><span style="color:${GREY}">${escapeHtml(label)}:</span> ${shown}</div>`;
  };
  return `<div style="margin:0 0 14px;padding:14px 16px;background:#f9fafb;border:1px solid #e5e7eb;border-radius:10px;color:${INK};font-size:14px;line-height:1.8">${rows.map(row).join("")}</div>`;
}

// Gmail's phone app darkens white text in dark mode and shifts a button's colour. The gradient is a
// ground Gmail leaves alone, and the two blend layers (styled in HEAD, for Gmail only) turn the label white again.
function filledButton(href: string, label: string, colour: string): string {
  return `<a href="${escapeHtml(href)}" style="display:inline-block;background:${colour};background-image:linear-gradient(${colour},${colour});color:#ffffff;text-decoration:none;border-radius:8px;font-weight:600;font-size:13px"><span class="gmail-blend-screen" style="display:block"><span class="gmail-blend-difference" style="display:block;padding:11px 19px">${escapeHtml(label)}</span></span></a>`;
}

// One closing section: a rule, a filled button, a line of fine print. Apart from the body, which the owner may have rewritten.
function actionBlock(
  href: string,
  label: string,
  colour: string,
  note: string,
): string {
  return `
    <div style="margin:26px 0 0;padding:18px 0 0;border-top:1px solid ${DIVIDER}">
      ${filledButton(href, label, colour)}
      <p style="margin:10px 0 0;color:${MUTED};font-size:12px">${escapeHtml(note)}</p>
    </div>`;
}

/** The cancel button, while its link can still cancel something. */
function cancelBlock(booking: Booking, now: Date): string {
  if (guestCancelState(booking, now) !== "open") return "";
  return actionBlock(cancelUrl(booking.id), CANCEL_LABEL, RED, CANCEL_NOTE);
}

/** The add-to-calendar button and its file, for a confirmed booking with dates still ahead. */
function calendarParts(
  booking: Booking,
  contact: ContactInfo,
  now: Date,
): { html: string; attachment: Attachment } | null {
  const span = calendarSpan(booking.from, booking.to);
  if (!span || guestCancelState(booking, now) !== "open") return null;

  const event: CalendarEvent = {
    // The app's host, so ids from another system can never collide with these.
    uid: `${booking.id}@${new URL(appBaseUrl()).hostname}`,
    span,
    ...calendarCopy(booking, contact),
    sequence: sequenceOf(now),
  };
  return {
    html: actionBlock(
      googleCalendarUrl(event, ZONE),
      CALENDAR_LABEL,
      BRAND,
      CALENDAR_NOTE,
    ),
    attachment: {
      filename: CALENDAR_FILE,
      content: Buffer.from(icsCalendar(event, ZONE, now), "utf8"),
      // A plain file, not text/calendar: that type is what makes Gmail treat it as an invitation.
      contentType: "application/ics",
    },
  };
}

// Stops a client scraping past the preheader. Zero-width characters only: Gmail showed real spaces as a gap.
const PREHEADER_PAD = "&#847;&#65279;".repeat(60);

// The notification snippet, hidden every way a client may respect: display:none, a zeroed box, mso-hide.
function preheaderHtml(text: string): string {
  return `<div style="display:none;font-size:0;line-height:0;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all">${escapeHtml(text)}${PREHEADER_PAD}</div>`;
}

// Only Gmail puts a <u> before the body, so no other app gets the black grounds these layers blend away.
// Gmail reads a style block from the head alone, which is why the email is a whole document.
const HEAD = `<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><style>u + .body .gmail-blend-screen{background:#000;mix-blend-mode:screen}u + .body .gmail-blend-difference{background:#000;mix-blend-mode:difference}</style></head>`;

function shell(opts: {
  accent: string;
  heading: string;
  bodyHtml: string;
  contact: ContactInfo;
  preheader: string;
}): string {
  const { accent, heading, bodyHtml, contact, preheader } = opts;
  // No border under the header: the accent rule closes it. The rule zeroes its type, or line-height fattens its 2px.
  return `<!DOCTYPE html>
<html lang="en">
${HEAD}
<body class="body">
  ${preheaderHtml(preheader)}
  <div style="background:#f4f6f8;padding:28px 12px;font-family:${FONT_STACK}">
    <div style="max-width:560px;margin:0 auto;background:#fff;border-radius:14px;overflow:hidden;border:1px solid #e5e7eb">
      <div style="padding:22px 28px">
        ${logoLockup(contact.org)}
      </div>
      <div style="height:2px;line-height:2px;font-size:0;background:${accent}">&nbsp;</div>
      <div style="padding:28px">
        <h1 style="margin:0 0 16px;color:${accent};font-size:22px">${heading}</h1>
        ${bodyHtml}
      </div>
      <div style="padding:14px 16px;background:#fafafa;border-top:1px solid ${DIVIDER};color:${MUTED};font-size:12px;line-height:26px;overflow:hidden">
        ${creditPill()}
        <span>${escapeHtml(contact.org)}</span>
      </div>
    </div>
  </div>
</body>
</html>`;
}

// What the inbox shows as the sender, in place of the bare address.
const SENDER_NAME = "Innospace Tirana Booking";

/** EMAIL_FROM with the app's name in front, unless it already carries a name of its own. */
function from(): string {
  const address = requireEnv("EMAIL_FROM").trim();
  return address.includes("<") ? address : `${SENDER_NAME} <${address}>`;
}

/** Hands one email to Resend. `what` names it in the log. True only when accepted. */
async function deliver(
  resend: Resend,
  what: string,
  mail: {
    to: string;
    subject: string;
    html: string;
    attachment?: Attachment;
  },
): Promise<boolean> {
  const { error } = await resend.emails.send({
    from: from(),
    to: [mail.to],
    // Where a reply lands instead of the sender; unset keeps the sender replyable.
    replyTo: optionalEnv("EMAIL_REPLY_TO"),
    subject: mail.subject,
    html: mail.html,
    ...(mail.attachment ? { attachments: [mail.attachment] } : {}),
  });
  if (error) {
    console.error(`[email] ${what} was rejected:`, error.message);
    return false;
  }
  return true;
}

/** Customer confirm/cancel email; customBody (a dashboard edit) replaces the template. True only when accepted. */
export async function sendCustomerStatusEmail(
  booking: Booking,
  status: EmailStatus,
  customBody?: string,
): Promise<boolean> {
  const resend = client();
  if (!resend) return false;
  if (!booking.email) {
    console.warn("[email] booking has no email: skipping customer email.");
    return false;
  }

  const contact = getContactFromEnv();
  const body = (
    customBody ?? emailBodyText(booking, status, getPricingFromEnv(), contact)
  ).trim();

  // Only a confirmation leaves something to put in a calendar or to cancel.
  const now = new Date();
  const confirmed = status === "confirmed" ? { ...booking, status } : null;
  const calendar = confirmed && calendarParts(confirmed, contact, now);
  const cancel = confirmed ? cancelBlock(confirmed, now) : "";

  return deliver(resend, "status email", {
    to: booking.email,
    subject: emailSubject(status, booking),
    html: shell({
      accent: status === "confirmed" ? BRAND : RED,
      heading: emailHeading(status),
      bodyHtml: textToHtml(body) + (calendar?.html ?? "") + cancel,
      contact,
      // Built from the booking, never from `body`: an edited body could open with anything.
      preheader: emailPreheader(booking, status, contact),
    }),
    attachment: calendar?.attachment,
  });
}

/** Tells the guest their request is not confirmed yet. True only when accepted. */
export async function sendBookingReceivedEmail(
  booking: Booking,
): Promise<boolean> {
  const to = booking.email?.trim();
  // Checked first: client() would warn on every booking while email is off.
  if (!to || !optionalEnv("RESEND_API_KEY")) return false;
  const resend = client();
  if (!resend) return false;

  const contact = getContactFromEnv();
  const text = receivedEmailText(booking, contact);

  return deliver(resend, "received email", {
    to,
    subject: receivedEmailSubject(booking),
    html: shell({
      accent: BRAND,
      heading: RECEIVED_EMAIL_HEADING,
      bodyHtml: [
        textToHtml(text.intro),
        summaryHtml(bookingSummary(booking)),
        textToHtml(text.outro),
        textToHtml(text.signOff),
        cancelBlock(booking, new Date()),
      ].join(""),
      contact,
      preheader: receivedEmailPreheader(booking, contact),
    }),
  });
}

/** Tells the guest a booking is cancelled, as their own act or an admin's: no button, nothing is left to cancel. True only when accepted. */
export async function sendCancelNoticeEmail(
  booking: Booking,
  by: CancelledBy = "guest",
): Promise<boolean> {
  const to = booking.email?.trim();
  // Checked first: client() would warn on every cancel while email is off.
  if (!to || !optionalEnv("RESEND_API_KEY")) return false;
  const resend = client();
  if (!resend) return false;

  const contact = getContactFromEnv();
  const text = cancelNoticeText(booking, contact, by);

  return deliver(resend, "cancel notice", {
    to,
    subject: cancelNoticeSubject(booking),
    html: shell({
      accent: RED,
      heading: emailHeading("cancelled"),
      bodyHtml: [
        textToHtml(text.intro),
        summaryHtml(bookingSummary(booking), true),
        textToHtml(text.outro),
        textToHtml(text.signOff),
      ].join(""),
      contact,
      preheader: cancelNoticePreheader(booking, contact, by),
    }),
  });
}

/** The automatic post-visit review request. True only when Resend accepted it. */
export async function sendReviewRequestEmail(
  booking: Booking,
): Promise<boolean> {
  const contact = getContactFromEnv();
  const body = reviewEmailText(booking, contact);
  const to = booking.email?.trim();
  if (!body || !to) return false;

  const resend = client();
  if (!resend) return false;

  return deliver(resend, "review request", {
    to,
    subject: reviewEmailSubject(contact),
    html: shell({
      accent: BRAND,
      heading: REVIEW_EMAIL_HEADING,
      bodyHtml: textToHtml(body),
      contact,
      preheader: reviewEmailPreheader(contact),
    }),
  });
}
