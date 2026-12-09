import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Booking } from "@/lib/types";
import { emailPreheader } from "@/lib/templates";
import { getContactFromEnv } from "@/lib/env-app";

// Resend is stubbed at the class level; `send` is shared across instances so the lazy singleton stays observable.
const send = vi.fn().mockResolvedValue({ data: null, error: null });
vi.mock("resend", () => ({
  Resend: class {
    emails = { send };
  },
}));

type Email = typeof import("@/lib/email");
let email: Email;

const BOOKING: Booking = {
  id: "bk_1",
  fullName: "Ada",
  email: "ada@example.com",
  plan: "daily-pass",
  from: "2026-07-01",
  status: "new",
  createdAt: "2026-06-01T10:00:00.000Z",
};

const htmlOf = (call: number = 0) => send.mock.calls[call][0].html as string;

async function sentHtml(): Promise<string> {
  await email.sendCustomerStatusEmail(BOOKING, "confirmed");
  return htmlOf();
}

beforeEach(async () => {
  vi.resetModules();
  vi.stubEnv("RESEND_API_KEY", "re_test");
  email = await import("@/lib/email");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("email logo", () => {
  it("points at the versioned email asset, not the site logo", async () => {
    const html = await sentHtml();
    expect(html).toContain(
      '<img src="https://booking.innospacetirana.com/logo-mark.svg?v=6"',
    );
    // Gmail caches per source URL, so the version must survive any edit here.
    expect(html).not.toContain('/logo.svg"');
  });

  it("uses APP_BASE_URL when set, without doubling the slash", async () => {
    vi.stubEnv("APP_BASE_URL", "https://staging.example.com/");
    expect(await sentHtml()).toContain(
      'src="https://staging.example.com/logo-mark.svg?v=6"',
    );
  });

  it("carries width/height attributes so CSS-stripping clients size it", async () => {
    const html = await sentHtml();
    expect(html).toContain('width="34" height="32"');
    expect(html).toContain("width:34px;height:32px");
  });

  it("falls back to the org name as alt text where the image is blocked", async () => {
    vi.stubEnv("BUSINESS_NAME", "Innospace Tirana");
    expect(await sentHtml()).toContain('alt="Innospace Tirana"');
  });

  // Gmail can recolour HTML but not an image, so only the teal mark ships as artwork.
  it("ships a teal-only mark asset with no wordmark and no media query", () => {
    const svg = readFileSync(
      join(process.cwd(), "public", "logo-mark.svg"),
      "utf8",
    );
    expect(svg).toContain(".cls-1{fill:#25bdad;}");
    expect(svg).not.toContain("cls-2");
    expect(svg).not.toContain("prefers-color-scheme");
  });

  // The wordmark is neutral-ink HTML text so dark mode inverts it. Inline spans only: a <table> made Gmail split the card.
  it("builds the header without a table, so the card is not split", async () => {
    const html = await sentHtml();
    expect(html).not.toContain("<table");
    expect(html).toContain("display:inline-block;vertical-align:middle");
  });

  it("renders the wordmark as HTML text in neutral ink, not as artwork", async () => {
    const html = await sentHtml();
    expect(html).toContain('<span style="font-weight:700">inno</span>');
    expect(html).toContain('<span style="font-weight:400">space</span>');
    expect(html).toContain("color:#000000");
    expect(html).toContain(">TIRANA<");
  });

  // The site asset stays tight and transparent: no panel, no adaptive rule.
  it("keeps the site logo a plain black wordmark", () => {
    const svg = readFileSync(join(process.cwd(), "public", "logo.svg"), "utf8");
    expect(svg).toContain(".cls-2{fill:#000;}");
    expect(svg).not.toContain("prefers-color-scheme");
    expect(svg).not.toContain('class="bg"');
  });

  it("pins the site to a light colour scheme so native controls stay light", () => {
    const css = readFileSync(
      join(process.cwd(), "src", "app", "globals.css"),
      "utf8",
    );
    expect(css).toMatch(/color-scheme:\s*light/);
  });
});

describe("body copy colour", () => {
  // Dark-mode inversion keeps hue, so the old plum ink (#524552) came back pink. Neutral ink only.
  it("inks paragraphs with a neutral black, never the brand plum", async () => {
    const html = await sentHtml();
    expect(html).toContain("color:#000000;font-size:14px");
    expect(html).not.toContain("#524552");
  });

  it("keeps the saturated brand colour on links, which inverts cleanly", async () => {
    await email.sendCustomerStatusEmail(
      { ...BOOKING, fullName: "Ada" },
      "confirmed",
      "See https://example.com for details",
    );
    expect(htmlOf()).toContain(
      '<a href="https://example.com" style="color:#25bdad"',
    );
  });
});

describe("sendCustomerStatusEmail", () => {
  it("skips sending when RESEND_API_KEY is unset", async () => {
    vi.resetModules();
    vi.stubEnv("RESEND_API_KEY", "");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const mod = await import("@/lib/email");
    expect(await mod.sendCustomerStatusEmail(BOOKING, "confirmed")).toBe(false);
    expect(send).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("skips a booking with no email address", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(
      await email.sendCustomerStatusEmail(
        { ...BOOKING, email: undefined },
        "cancelled",
      ),
    ).toBe(false);
    expect(send).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("resolves true once Resend has accepted the email", async () => {
    expect(await email.sendCustomerStatusEmail(BOOKING, "confirmed")).toBe(
      true,
    );
    expect(await email.sendCustomerStatusEmail(BOOKING, "cancelled")).toBe(
      true,
    );
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("resolves false and logs the reason when Resend rejects it", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    send.mockResolvedValueOnce({
      data: null,
      error: { message: "domain not verified" },
    });
    expect(await email.sendCustomerStatusEmail(BOOKING, "confirmed")).toBe(
      false,
    );
    expect(log).toHaveBeenCalledWith(
      "[email] status email was rejected:",
      "domain not verified",
    );
    log.mockRestore();
  });

  it("quotes the event room in its own currency and a pass in the shared one", async () => {
    vi.stubEnv("PRICE_DAILY_PASS", "15");
    vi.stubEnv("PRICE_EVENT_ROOM_CURRENCY", "Lek");
    vi.stubEnv("PRICE_EVENT_ROOM_HOUR", "3,000");
    vi.stubEnv("PRICE_EVENT_ROOM_HALF_DAY", "10,000");
    vi.stubEnv("PRICE_EVENT_ROOM_DAY", "18,000");
    await email.sendCustomerStatusEmail(
      { ...BOOKING, plan: "event-room" },
      "confirmed",
    );
    await email.sendCustomerStatusEmail(BOOKING, "confirmed");
    expect(htmlOf(0)).toContain(
      "The Event Room rate is 3,000 Lek per hour (minimum 3 hours), 10,000 Lek per half day or 18,000 Lek per day.",
    );
    expect(htmlOf(1)).toContain("The Day Pass rate is 15€ per day.");
    expect(htmlOf(1)).not.toContain("Lek");
  });

  it("quotes a pass in its own currency when it has one", async () => {
    vi.stubEnv("PRICE_DAILY_PASS", "1,500");
    vi.stubEnv("PRICE_DAILY_PASS_CURRENCY", "Lek");
    vi.stubEnv("PRICE_WEEKLY_PASS", "60");
    await email.sendCustomerStatusEmail(BOOKING, "confirmed");
    await email.sendCustomerStatusEmail(
      { ...BOOKING, plan: "weekly-pass" },
      "confirmed",
    );
    expect(htmlOf(0)).toContain("The Day Pass rate is 1,500 Lek per day.");
    expect(htmlOf(1)).toContain("The Weekly Pass rate is 60€ per week.");
  });

  it("tells the guest the hours of an event room booking", async () => {
    await email.sendCustomerStatusEmail(
      {
        ...BOOKING,
        plan: "event-room",
        from: "2026-10-12T11:00",
        to: "2026-10-12T14:00",
      },
      "confirmed",
    );
    expect(send.mock.calls[0][0].subject).toBe(
      "Re: Event Room Booking Confirmation for 12 October 2026, 11:00-14:00",
    );
    expect(htmlOf()).toContain(
      "the event room is available for 12 October 2026, 11:00-14:00.",
    );
  });
});

describe("linkified body", () => {
  it("links a bare email address in the brand colour, not Gmail's blue", async () => {
    await email.sendCustomerStatusEmail(
      BOOKING,
      "confirmed",
      "Email: info@innospacetirana.com",
    );
    expect(htmlOf()).toContain(
      '<a href="mailto:info@innospacetirana.com" style="color:#25bdad">info@innospacetirana.com</a>',
    );
  });

  it("gives URLs and addresses the same colour", async () => {
    await email.sendCustomerStatusEmail(
      BOOKING,
      "confirmed",
      "See https://maps.google.com/?q=x or mail info@innospacetirana.com",
    );
    const html = htmlOf();
    const colours = [
      ...html.matchAll(/<a href="[^"]*" style="color:(#[0-9a-f]{6})"/g),
    ].map((m) => m[1]);
    expect(colours.length).toBe(2);
    expect(new Set(colours).size).toBe(1);
  });

  it("leaves trailing sentence punctuation outside the link", async () => {
    await email.sendCustomerStatusEmail(
      BOOKING,
      "confirmed",
      "Write to info@innospacetirana.com.",
    );
    expect(htmlOf()).toContain(">info@innospacetirana.com</a>.");
  });

  it("links a phone number as tel: in the brand colour, not the client's blue", async () => {
    await email.sendCustomerStatusEmail(
      BOOKING,
      "confirmed",
      "Phone: +355 69 219 2666",
    );
    expect(htmlOf()).toContain(
      '<a href="tel:+355692192666" style="color:#25bdad">+355 69 219 2666</a>',
    );
  });

  it("leaves years, prices and street numbers alone", async () => {
    await email.sendCustomerStatusEmail(
      BOOKING,
      "confirmed",
      "15 EUR per day on 4 August 2026 at Nd 10, H 5, Apt 1",
    );
    expect(htmlOf()).not.toContain("tel:");
  });

  it("does not mistake the + separators in a maps URL for a phone number", async () => {
    await email.sendCustomerStatusEmail(
      BOOKING,
      "confirmed",
      "https://maps.google.com/?q=Rr.+Pjeter+Bogdani+Tirana",
    );
    const html = htmlOf();
    expect(html).not.toContain("tel:");
    expect(html).toContain(
      'href="https://maps.google.com/?q=Rr.+Pjeter+Bogdani+Tirana"',
    );
  });

  it("treats a URL containing an @ as one URL, not a stray address", async () => {
    await email.sendCustomerStatusEmail(
      BOOKING,
      "confirmed",
      "Open https://example.com/p?e=a@b.com now",
    );
    const html = htmlOf();
    expect(html).toContain('href="https://example.com/p?e=a@b.com"');
    expect(html).not.toContain("mailto:");
  });
});

// Gmail builds its snippet from the first body text, which used to be the wordmark: "innospaceTIRANA".
describe("the preheader", () => {
  it("comes before the logo lockup, or the client scrapes the wordmark instead", async () => {
    const html = await sentHtml();
    expect(html.indexOf("Confirmed:")).toBeGreaterThan(-1);
    expect(html.indexOf("Confirmed:")).toBeLessThan(html.indexOf(">inno<"));
  });

  it("names the booking and the organisation", async () => {
    expect(await sentHtml()).toContain(
      "Confirmed: Day Pass for 1 July 2026 at Test Org.",
    );
  });

  it("is hidden every way a client might respect", async () => {
    const div =
      /<div style="display:none;[^"]*">/.exec(await sentHtml())?.[0] ?? "";
    for (const rule of [
      "display:none",
      "font-size:0",
      "line-height:0",
      "max-height:0",
      "max-width:0",
      "opacity:0",
      "overflow:hidden",
      "mso-hide:all",
    ]) {
      expect(div).toContain(rule);
    }
  });

  // Without the filler the client runs out of preheader and reads on into the logo.
  it("pads past the length a snippet reads", async () => {
    expect(await sentHtml()).toContain("&#847;&#65279;".repeat(60));
  });

  // The usual U+2007 padding is a real space: Gmail drew thirty of them as a gap in the notification.
  it("pads with zero-width characters only, so it leaves no visible gap", async () => {
    const hidden =
      /<div style="display:none;[^"]*">([\s\S]*?)<\/div>/.exec(
        await sentHtml(),
      )?.[1] ?? "";
    expect(hidden).not.toContain("&#8199;");
    expect(hidden).not.toContain("&nbsp;");
    expect(hidden).not.toMatch(/\u2007|\u00a0/);
  });

  // The pad may count for nothing, so the copy has to fill the snippet alone.
  it("is long enough to fill a snippet without leaning on the pad", async () => {
    const text = emailPreheader(BOOKING, "confirmed", getContactFromEnv());
    expect(text.length).toBeGreaterThan(140);
    expect(
      emailPreheader(BOOKING, "cancelled", getContactFromEnv()).length,
    ).toBeGreaterThan(140);
  });

  it("describes a cancellation as cancelled, since its subject only says 'Update'", async () => {
    await email.sendCustomerStatusEmail(BOOKING, "cancelled");
    expect(htmlOf()).toContain("Cancelled: Day Pass for 1 July 2026");
  });

  // An admin can rewrite the body, so the snippet must not be taken from it.
  it("ignores a custom body and keeps describing the booking", async () => {
    await email.sendCustomerStatusEmail(
      BOOKING,
      "confirmed",
      "<script>x</script> hi",
    );
    expect(htmlOf()).toContain("Confirmed: Day Pass");
  });

  // The org is env copy: an angle bracket in it would close the hidden div and spill the preheader.
  it("escapes the text it is given, so no markup can break out of the hidden div", async () => {
    vi.stubEnv("BUSINESS_NAME", "</div><b>Sale!</b>");
    const hidden =
      /<div style="display:none;[^"]*">([\s\S]*?)<\/div>/.exec(
        await sentHtml(),
      )?.[1] ?? "";
    expect(hidden).toContain("&lt;/div&gt;&lt;b&gt;Sale!&lt;/b&gt;");
    expect(hidden).not.toContain("<b>");
  });
});

// Env copy reaches the HTML verbatim, so "&", "<" and quotes in a business name must be escaped.
describe("escaping the env-supplied copy", () => {
  it("escapes the org in the footer and in the logo's alt text", async () => {
    vi.stubEnv("BUSINESS_NAME", 'Smith & Sons <"Tirana">');
    const html = await sentHtml();
    expect(html).toContain('alt="Smith &amp; Sons &lt;&quot;Tirana&quot;&gt;"');
    expect(html).toContain("Smith &amp; Sons &lt;&quot;Tirana&quot;&gt; · <a");
    expect(html).not.toContain("Smith & Sons");
  });

  // A quote in the URL would end the href and let the rest become attributes.
  it("escapes the website URL in both the href and the visible text", async () => {
    vi.stubEnv(
      "BUSINESS_WEBSITE_URL",
      'https://x.test/?a=1&b=2"onclick="evil()',
    );
    const html = await sentHtml();
    expect(html).toContain(
      'href="https://x.test/?a=1&amp;b=2&quot;onclick=&quot;evil()"',
    );
    expect(html).not.toContain('"onclick="evil()');
  });

  it("escapes the logo src, which carries the base URL from env", async () => {
    vi.stubEnv("APP_BASE_URL", 'https://x.test/"onerror="evil()');
    const html = await sentHtml();
    expect(html).toContain("&quot;onerror=&quot;evil()/logo-mark.svg");
    expect(html).not.toContain('"onerror="evil()');
  });

  it("leaves ordinary copy untouched", async () => {
    vi.stubEnv("BUSINESS_NAME", "Innospace Tirana");
    const html = await sentHtml();
    expect(html).toContain('alt="Innospace Tirana"');
    expect(html).not.toContain("&amp;");
  });
});

describe("the accent rule under the header", () => {
  it("is a 2px band in the status colour", async () => {
    expect(await sentHtml()).toContain(
      'style="height:2px;line-height:2px;font-size:0;background:#25bdad"',
    );
  });

  // An empty div still gets a line box, so a client's line-height would thicken the 2px rule.
  it("pins its line-height and font-size so no client can fatten it", async () => {
    const rule =
      /<div style="height:2px;[^"]*">.*?<\/div>/.exec(await sentHtml())?.[0] ??
      "";
    expect(rule).toContain("line-height:2px");
    expect(rule).toContain("font-size:0");
    // Outlook drops a truly empty box, so the rule carries a space it cannot see.
    expect(rule).toContain("&nbsp;");
  });

  it("takes the colour of the status, so a cancellation reads red", async () => {
    await email.sendCustomerStatusEmail(BOOKING, "cancelled");
    expect(htmlOf()).toContain(
      "height:2px;line-height:2px;font-size:0;background:#b91c1c",
    );
  });

  // Two lines a pixel apart read as one furred edge.
  it("is the only thing closing the header, which carries no border of its own", async () => {
    const html = await sentHtml();
    expect(html).toContain('<div style="padding:22px 28px">');
    expect(html).not.toContain("padding:22px 28px;border-bottom");
  });
});

// A reply follows Reply-To, so the sender mailbox never has to be read.
describe("the reply address", () => {
  const sentReplyTo = (call: number = 0) =>
    send.mock.calls[call][0].replyTo as string | undefined;

  it("sends both statuses with EMAIL_REPLY_TO as the Reply-To, from EMAIL_FROM unchanged", async () => {
    vi.stubEnv("EMAIL_REPLY_TO", "info@example.test");
    for (const status of ["confirmed", "cancelled"] as const) {
      send.mockClear();
      await email.sendCustomerStatusEmail(BOOKING, status);
      expect(sentReplyTo()).toBe("info@example.test");
      expect(send.mock.calls[0][0].from).toBe("onboarding@resend.dev");
    }
  });

  it("puts it on the review request too", async () => {
    vi.stubEnv("EMAIL_REPLY_TO", "info@example.test");
    vi.stubEnv("BUSINESS_REVIEW_URL", "https://g.page/r/fixture/review");
    await email.sendReviewRequestEmail({ ...BOOKING, status: "confirmed" });
    expect(sentReplyTo()).toBe("info@example.test");
  });

  // The display name is what tells a shared inbox which app a reply answers.
  it("passes a display name through untouched", async () => {
    vi.stubEnv("EMAIL_REPLY_TO", "Innospace Bookings <info@example.test>");
    await email.sendCustomerStatusEmail(BOOKING, "confirmed");
    expect(sentReplyTo()).toBe("Innospace Bookings <info@example.test>");
  });

  it("sets no Reply-To while EMAIL_REPLY_TO is unset, so replies reach the sender", async () => {
    await email.sendCustomerStatusEmail(BOOKING, "confirmed");
    expect(sentReplyTo()).toBeUndefined();
  });

  it("treats a blank EMAIL_REPLY_TO as unset", async () => {
    vi.stubEnv("EMAIL_REPLY_TO", "   ");
    await email.sendCustomerStatusEmail(BOOKING, "confirmed");
    expect(sentReplyTo()).toBeUndefined();
  });

  it("reads the value at send time, so a change needs no restart of the client", async () => {
    await email.sendCustomerStatusEmail(BOOKING, "confirmed");
    vi.stubEnv("EMAIL_REPLY_TO", "info@example.test");
    await email.sendCustomerStatusEmail(BOOKING, "confirmed");
    expect(sentReplyTo(0)).toBeUndefined();
    expect(sentReplyTo(1)).toBe("info@example.test");
  });
});

describe("sendReviewRequestEmail", () => {
  const REVIEW_URL = "https://g.page/r/fixture/review";
  const VISITED: Booking = { ...BOOKING, status: "confirmed" };

  beforeEach(() => {
    vi.stubEnv("BUSINESS_REVIEW_URL", REVIEW_URL);
  });

  it("sends the neutral request to the guest and reports it sent", async () => {
    expect(await email.sendReviewRequestEmail(VISITED)).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    const mail = send.mock.calls[0][0];
    expect(mail.from).toBe("onboarding@resend.dev");
    expect(mail.to).toEqual(["ada@example.com"]);
    expect(mail.subject).toBe("How was your time at Test Org?");
    expect(mail.html).toContain(`<a href="${REVIEW_URL}"`);
    expect(mail.html).toContain("Hi Ada, thank you for choosing Test Org.");
    expect(mail.html).toContain("We will not send it again.");
    expect(mail.html).toContain("Thank you for visiting");
  });

  it("carries a preview line of its own", async () => {
    await email.sendReviewRequestEmail(VISITED);
    expect(htmlOf()).toContain("Thank you for working from Test Org.");
  });

  it("trims the address it sends to", async () => {
    await email.sendReviewRequestEmail({
      ...VISITED,
      email: "  ada@example.com ",
    });
    expect(send.mock.calls[0][0].to).toEqual(["ada@example.com"]);
  });

  it("sends nothing and says so when there is no review link", async () => {
    vi.stubEnv("BUSINESS_REVIEW_URL", "");
    expect(await email.sendReviewRequestEmail(VISITED)).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it("sends nothing when the booking has no email address", async () => {
    expect(
      await email.sendReviewRequestEmail({ ...VISITED, email: undefined }),
    ).toBe(false);
    expect(
      await email.sendReviewRequestEmail({ ...VISITED, email: "   " }),
    ).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it("sends nothing when the mail key is unset", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await email.sendReviewRequestEmail(VISITED)).toBe(false);
    expect(send).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("reports a request Resend rejected as not sent", async () => {
    send.mockResolvedValueOnce({
      data: null,
      error: { name: "validation_error", message: "bad address" },
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await email.sendReviewRequestEmail(VISITED)).toBe(false);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});

describe("sendBookingReceivedEmail", () => {
  // The link the button carries: this app's cancel page, signed for this booking.
  const CANCEL_LINK =
    /<a href="(https:\/\/booking\.innospacetirana\.com\/cancel\/bk_1\?t=[A-Za-z0-9_-]{43})"/;

  it("tells the guest their request arrived and is awaiting confirmation", async () => {
    expect(await email.sendBookingReceivedEmail(BOOKING)).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    const mail = send.mock.calls[0][0];
    expect(mail.from).toBe("onboarding@resend.dev");
    expect(mail.to).toEqual(["ada@example.com"]);
    expect(mail.subject).toBe(
      "Your Day Pass request for 1 July 2026 is awaiting confirmation",
    );
    expect(mail.html).toContain("Booking request received");
    expect(mail.html).toContain("Hi Ada,");
    expect(mail.html).toContain("it is not confirmed yet");
  });

  it("shows what was booked and its status", async () => {
    await email.sendBookingReceivedEmail(BOOKING);
    const html = htmlOf();
    expect(html).toContain("Booking:</span> <strong>Day Pass</strong>");
    expect(html).toContain("Dates:</span> <strong>1 July 2026</strong>");
    expect(html).toMatch(/Status:<\/span> <span [^>]*>Awaiting confirmation</);
  });

  it("leaves the dates row out of a request that gave none", async () => {
    await email.sendBookingReceivedEmail({ ...BOOKING, from: undefined });
    expect(htmlOf()).not.toContain("Dates:");
    expect(htmlOf()).toContain("Status:");
  });

  it("carries a cancel button that opens this booking's signed cancel page", async () => {
    const { cancelUrl } = await import("@/lib/guest-cancel");
    await email.sendBookingReceivedEmail(BOOKING);
    const link = CANCEL_LINK.exec(htmlOf());
    expect(link?.[1]).toBe(cancelUrl("bk_1"));
    expect(htmlOf()).toMatch(
      /<a href="[^"]*\/cancel\/[^>]*>Cancel booking<\/a>/,
    );
  });

  it("puts the button under the status and above the sign-off", async () => {
    await email.sendBookingReceivedEmail(BOOKING);
    const html = htmlOf();
    const at = (text: string) => html.indexOf(text);
    expect(at("Status:")).toBeGreaterThan(-1);
    expect(at("Status:")).toBeLessThan(at("Cancel booking"));
    expect(at("Cancel booking")).toBeLessThan(at("Best regards,"));
  });

  it("sends the cancel link to APP_BASE_URL when one is set", async () => {
    vi.stubEnv("APP_BASE_URL", "https://staging.example.com/");
    await email.sendBookingReceivedEmail(BOOKING);
    expect(htmlOf()).toContain(
      '<a href="https://staging.example.com/cancel/bk_1?t=',
    );
  });

  // A <table> made Gmail split the card, so the summary and the button are divs and a link.
  it("builds the summary and the button without a table", async () => {
    await email.sendBookingReceivedEmail(BOOKING);
    expect(htmlOf()).not.toContain("<table");
  });

  it("carries a preview line saying it is not confirmed yet", async () => {
    await email.sendBookingReceivedEmail(BOOKING);
    const html = htmlOf();
    expect(html).toContain("Received: Day Pass for 1 July 2026 at Test Org.");
    expect(html.indexOf("Received:")).toBeLessThan(html.indexOf(">inno<"));
  });

  it("escapes what the guest typed", async () => {
    await email.sendBookingReceivedEmail({
      ...BOOKING,
      fullName: '<img src=x onerror="alert(1)">',
    });
    expect(htmlOf()).not.toContain("<img src=x");
    expect(htmlOf()).toContain("Hi &lt;img,");
  });

  it("uses the brand accent, not the cancellation's red, for the heading", async () => {
    await email.sendBookingReceivedEmail(BOOKING);
    expect(htmlOf()).toContain("color:#25bdad;font-size:22px");
  });

  it("carries EMAIL_REPLY_TO like every other email", async () => {
    vi.stubEnv("EMAIL_REPLY_TO", "info@example.test");
    await email.sendBookingReceivedEmail(BOOKING);
    expect(send.mock.calls[0][0].replyTo).toBe("info@example.test");
  });

  it("trims the address it sends to", async () => {
    await email.sendBookingReceivedEmail({
      ...BOOKING,
      email: "  ada@example.com ",
    });
    expect(send.mock.calls[0][0].to).toEqual(["ada@example.com"]);
  });

  it("sends nothing, quietly, when the booking has no email address", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(
      await email.sendBookingReceivedEmail({ ...BOOKING, email: undefined }),
    ).toBe(false);
    expect(
      await email.sendBookingReceivedEmail({ ...BOOKING, email: "  " }),
    ).toBe(false);
    expect(send).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("sends nothing, quietly, while the mail key is unset", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await email.sendBookingReceivedEmail(BOOKING)).toBe(false);
    expect(send).not.toHaveBeenCalled();
    // It runs on every booking, so a machine with email off must not log each one.
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("reports an email Resend rejected as not sent, and logs why", async () => {
    send.mockResolvedValueOnce({
      data: null,
      error: { message: "domain not verified" },
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await email.sendBookingReceivedEmail(BOOKING)).toBe(false);
    expect(log).toHaveBeenCalledWith(
      "[email] received email was rejected:",
      "domain not verified",
    );
    log.mockRestore();
  });
});

describe("the cancel button under a confirmation", () => {
  const LINK =
    /<a href="(https:\/\/booking\.innospacetirana\.com\/cancel\/bk_1\?t=[A-Za-z0-9_-]{43})"[^>]*>Cancel booking<\/a>/;

  it("carries this booking's signed cancel link", async () => {
    const { cancelUrl } = await import("@/lib/guest-cancel");
    await email.sendCustomerStatusEmail(BOOKING, "confirmed");
    expect(LINK.exec(htmlOf())?.[1]).toBe(cancelUrl("bk_1"));
  });

  it("says what the button is for, right above it", async () => {
    const html = await sentHtml();
    const hint = html.indexOf(
      "If your plans change, you can cancel your booking here:",
    );
    expect(hint).toBeGreaterThan(-1);
    expect(hint).toBeLessThan(html.indexOf("Cancel booking"));
  });

  it("closes the email, under the sign-off and above the footer", async () => {
    vi.stubEnv("BUSINESS_PHONE", "+355 69 219 2666");
    const html = await sentHtml();
    const at = (text: string) => html.indexOf(text);
    expect(at("Best regards,")).toBeLessThan(at("Cancel booking"));
    expect(at("Phone:")).toBeLessThan(at("Cancel booking"));
    expect(at("Cancel booking")).toBeLessThan(at("background:#fafafa"));
  });

  it("is there once, however the owner rewrote the body", async () => {
    await email.sendCustomerStatusEmail(
      BOOKING,
      "confirmed",
      "See you at nine.",
    );
    const html = htmlOf();
    expect(html).toContain("See you at nine.");
    expect(html.match(/>Cancel booking</g)).toHaveLength(1);
    expect(LINK.test(html)).toBe(true);
  });

  it("is left off a cancellation, which leaves nothing to cancel", async () => {
    await email.sendCustomerStatusEmail(BOOKING, "cancelled");
    expect(htmlOf()).not.toContain("Cancel booking");
    expect(htmlOf()).not.toContain("/cancel/");
  });

  it("follows APP_BASE_URL", async () => {
    vi.stubEnv("APP_BASE_URL", "https://staging.example.com/");
    expect(await sentHtml()).toContain(
      '<a href="https://staging.example.com/cancel/bk_1?t=',
    );
  });

  it("adds no table and keeps the red off the confirmation's accent", async () => {
    const html = await sentHtml();
    expect(html).not.toContain("<table");
    expect(html).toContain("color:#25bdad;font-size:22px");
    expect(html).toContain("background:#25bdad");
  });
});
