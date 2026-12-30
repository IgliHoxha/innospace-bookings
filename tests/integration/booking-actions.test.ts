import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadDb } from "../helpers/app";

// Resend is stubbed at the class level, so the real mailer runs up to the send.
const send = vi.fn().mockResolvedValue({ data: null, error: null });
vi.mock("resend", () => ({
  Resend: class {
    emails = { send };
  },
}));

type Db = Awaited<ReturnType<typeof loadDb>>;
type Actions = typeof import("@/lib/booking-actions");
let db: Db;
let actions: Actions;

beforeEach(async () => {
  db = await loadDb();
  actions = await import("@/lib/booking-actions");
  vi.stubEnv("RESEND_API_KEY", "re_test");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const seed = (email: string | undefined = "ada@example.com") =>
  db.createBooking({ fullName: "Ada", email, plan: "daily-pass" });

describe("changeBookingStatus", () => {
  it.each(["confirmed", "cancelled"] as const)(
    "stores %s and emails the guest",
    async (status) => {
      const b = await seed();
      const changed = await actions.changeBookingStatus(b.id, status);
      expect(changed?.booking).toEqual({ ...b, status });
      expect(changed?.emailed).toBe(true);
      expect((await db.getBooking(b.id))?.status).toBe(status);
      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.calls[0][0].to).toEqual(["ada@example.com"]);
    },
  );

  it.each(["deleted", "new"] as const)(
    "stores %s without emailing anyone",
    async (status) => {
      const b = await seed();
      await db.updateBookingStatus(b.id, "confirmed");
      const changed = await actions.changeBookingStatus(b.id, status);
      expect(changed?.booking.status).toBe(status);
      expect(changed?.emailed).toBe(false);
      expect(send).not.toHaveBeenCalled();
    },
  );

  it("ends a confirmation on a cancel link the stored booking's token opens", async () => {
    const { isCancelToken } = await import("@/lib/guest-cancel");
    const b = await seed();
    await actions.changeBookingStatus(b.id, "confirmed");
    const html = send.mock.calls[0][0].html as string;
    const token = new RegExp(`/cancel/${b.id}\\?t=([A-Za-z0-9_-]+)"`).exec(
      html,
    );
    expect(isCancelToken(b.id, token?.[1])).toBe(true);
  });

  it("attaches the stored booking's dates to a confirmation as a calendar file", async () => {
    const b = await db.createBooking({
      fullName: "Ada",
      email: "ada@example.com",
      plan: "weekly-pass",
      from: "2031-03-03",
      to: "2031-03-07",
    });
    await actions.changeBookingStatus(b.id, "confirmed");
    const [file] = send.mock.calls[0][0].attachments as {
      filename: string;
      content: Buffer;
    }[];
    expect(file.filename).toBe("booking.ics");
    const ics = file.content.toString("utf8");
    expect(ics).toContain(`UID:${b.id}@booking.innospacetirana.com`);
    expect(ics).toContain("DTSTART;VALUE=DATE:20310303");
    // The Friday is the last day, so the entry ends on the Saturday.
    expect(ics).toContain("DTEND;VALUE=DATE:20310308");
  });

  it("attaches nothing for a booking that gave no dates", async () => {
    const b = await seed();
    await actions.changeBookingStatus(b.id, "confirmed");
    expect(send.mock.calls[0][0].attachments).toBeUndefined();
  });

  it("puts no cancel link in a cancellation", async () => {
    const b = await seed();
    await actions.changeBookingStatus(b.id, "cancelled");
    expect(send.mock.calls[0][0].html).not.toContain("/cancel/");
  });

  it("sends an edited body in place of the template", async () => {
    const b = await seed();
    await actions.changeBookingStatus(b.id, "confirmed", "See you at nine.");
    expect(send.mock.calls[0][0].html).toContain("See you at nine.");
  });

  it("returns null for a missing booking and emails nobody", async () => {
    await seed();
    expect(await actions.changeBookingStatus("ghost", "confirmed")).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it("keeps the change and reports no email for a booking with no address", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const b = await db.createBooking({ fullName: "Walk In" });
    const changed = await actions.changeBookingStatus(b.id, "confirmed");
    expect(changed?.emailed).toBe(false);
    expect((await db.getBooking(b.id))?.status).toBe("confirmed");
  });

  it("keeps the change and reports no email while email is switched off", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("RESEND_API_KEY", "");
    const b = await seed();
    const changed = await actions.changeBookingStatus(b.id, "cancelled");
    expect(changed?.emailed).toBe(false);
    expect((await db.getBooking(b.id))?.status).toBe("cancelled");
  });

  it("keeps the change when Resend rejects the email or the send throws", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const b = await seed();

    send.mockResolvedValueOnce({ data: null, error: { message: "bounced" } });
    const rejected = await actions.changeBookingStatus(b.id, "confirmed");
    expect(rejected?.emailed).toBe(false);

    send.mockRejectedValueOnce(new Error("network down"));
    const thrown = await actions.changeBookingStatus(b.id, "cancelled");
    expect(thrown?.emailed).toBe(false);
    expect((await db.getBooking(b.id))?.status).toBe("cancelled");
    expect(log).toHaveBeenCalledTimes(2);
  });
});

describe("acknowledgeBooking", () => {
  it("emails the guest that the request is awaiting confirmation", async () => {
    const b = await seed();
    expect(await actions.acknowledgeBooking(b)).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    const mail = send.mock.calls[0][0];
    expect(mail.to).toEqual(["ada@example.com"]);
    expect(mail.subject).toContain("awaiting confirmation");
    // The booking is still new: this email decides nothing.
    expect((await db.getBooking(b.id))?.status).toBe("new");
  });

  it("carries a link the stored booking's own token opens", async () => {
    const { isCancelToken } = await import("@/lib/guest-cancel");
    const b = await seed();
    await actions.acknowledgeBooking(b);
    const html = send.mock.calls[0][0].html as string;
    const token = new RegExp(`/cancel/${b.id}\\?t=([A-Za-z0-9_-]+)"`).exec(
      html,
    );
    expect(isCancelToken(b.id, token?.[1])).toBe(true);
  });

  it("reports false for a booking with no address", async () => {
    const b = await db.createBooking({ fullName: "Walk In" });
    expect(await actions.acknowledgeBooking(b)).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it("reports false while email is switched off", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    expect(await actions.acknowledgeBooking(await seed())).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it("reports false instead of throwing when the send fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const b = await seed();

    send.mockResolvedValueOnce({ data: null, error: { message: "bounced" } });
    expect(await actions.acknowledgeBooking(b)).toBe(false);

    send.mockRejectedValueOnce(new Error("network down"));
    expect(await actions.acknowledgeBooking(b)).toBe(false);
    expect(log).toHaveBeenCalledTimes(2);
  });

  it("reports false instead of throwing when the config is incomplete", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("EMAIL_FROM", "");
    expect(await actions.acknowledgeBooking(await seed())).toBe(false);
    expect(log).toHaveBeenCalledTimes(1);
  });
});

describe("cancelByGuest", () => {
  // Monday 12 October 2026, 10:30 in Tirana.
  const NOW = new Date("2026-10-12T08:30:00Z");
  const booked = (from: string) =>
    db.createBooking({
      fullName: "Ada",
      email: "ada@example.com",
      plan: "daily-pass",
      from,
    });

  it.each(["new", "confirmed"] as const)(
    "cancels a %s booking and says what it was",
    async (was) => {
      const b = await booked("2026-10-14");
      await db.updateBookingStatus(b.id, was);
      const result = await actions.cancelByGuest(b.id, NOW);
      expect(result.state).toBe("cancelled");
      expect(result.changed).toEqual({
        booking: { ...b, status: "cancelled" },
        was,
        space: { kind: "skipped" },
      });
      expect((await db.getBooking(b.id))?.status).toBe("cancelled");
    },
  );

  it("emails nobody itself: the route sends the receipt behind its response", async () => {
    const b = await booked("2026-10-14");
    await actions.cancelByGuest(b.id, NOW);
    expect(send).not.toHaveBeenCalled();
  });

  it("reports a second request as cancelled, with nothing changed", async () => {
    const b = await booked("2026-10-14");
    await actions.cancelByGuest(b.id, NOW);
    expect(await actions.cancelByGuest(b.id, NOW)).toEqual({
      state: "cancelled",
    });
  });

  it("leaves a booking whose dates have passed as it was", async () => {
    const b = await booked("2026-10-09");
    await db.updateBookingStatus(b.id, "confirmed");
    expect(await actions.cancelByGuest(b.id, NOW)).toEqual({ state: "ended" });
    expect((await db.getBooking(b.id))?.status).toBe("confirmed");
  });

  it("reports a deleted or missing booking as gone", async () => {
    const b = await booked("2026-10-14");
    await db.updateBookingStatus(b.id, "deleted");
    expect(await actions.cancelByGuest(b.id, NOW)).toEqual({ state: "gone" });
    expect((await db.getBooking(b.id))?.status).toBe("deleted");
    expect(await actions.cancelByGuest("ghost", NOW)).toEqual({
      state: "gone",
    });
  });

  it("cancels a booking that gave no dates", async () => {
    const b = await seed();
    expect((await actions.cancelByGuest(b.id, NOW)).state).toBe("cancelled");
  });
});

describe("confirmCancel", () => {
  const cancelled = async () => {
    const b = await seed();
    return (await db.updateBookingStatus(b.id, "cancelled")) ?? b;
  };

  it("emails the guest a receipt and changes nothing", async () => {
    const b = await cancelled();
    expect(await actions.confirmCancel(b)).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    const mail = send.mock.calls[0][0];
    expect(mail.to).toEqual(["ada@example.com"]);
    expect(mail.subject).toBe("Your Day Pass booking is cancelled");
    expect(mail.html).not.toContain("/cancel/");
    expect((await db.getBooking(b.id))?.status).toBe("cancelled");
  });

  it("words it as an admin's cancel when told so", async () => {
    const b = await cancelled();
    expect(await actions.confirmCancel(b, "admin")).toBe(true);
    const html = send.mock.calls[0][0].html as string;
    expect(html).toContain("We are sorry to let you know");
    expect(html).not.toContain("As you asked");
  });

  it("reports false for a booking with no address", async () => {
    const b = await db.createBooking({ fullName: "Walk In" });
    expect(await actions.confirmCancel(b)).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it("reports false while email is switched off", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    expect(await actions.confirmCancel(await cancelled())).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it("reports false instead of throwing when the send fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const b = await cancelled();

    send.mockResolvedValueOnce({ data: null, error: { message: "bounced" } });
    expect(await actions.confirmCancel(b)).toBe(false);

    send.mockRejectedValueOnce(new Error("network down"));
    expect(await actions.confirmCancel(b)).toBe(false);
    expect(log).toHaveBeenCalledTimes(2);
  });

  it("reports false instead of throwing when the config is incomplete", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("EMAIL_FROM", "");
    expect(await actions.confirmCancel(await cancelled())).toBe(false);
    expect(log).toHaveBeenCalledTimes(1);
  });
});
