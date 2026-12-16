import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadDb } from "../helpers/app";
import { INITIAL_FILTER, PAGE_SIZE } from "@/lib/pagination";
import { INITIAL_SORT } from "@/lib/sort";
import type { BookingInput } from "@/lib/types";

type Db = Awaited<ReturnType<typeof loadDb>>;
let db: Db;

const input = (over: Partial<BookingInput> = {}): BookingInput => ({
  fullName: "Ada",
  email: "ada@example.com",
  plan: "daily-pass",
  from: "2026-07-01",
  ...over,
});

beforeEach(async () => {
  db = await loadDb();
});

describe("schema migrations", () => {
  it("stamps the DB's user_version once the schema is applied", async () => {
    await db.createBooking(input()); // opens the connection, running migrations
    const Database = (await import("better-sqlite3")).default;
    const file = process.env.DATA_FILE as string;
    const raw = new Database(file, { readonly: true });
    try {
      expect(raw.pragma("user_version", { simple: true })).toBe(
        db.SCHEMA_VERSION,
      );
    } finally {
      raw.close();
    }
  });

  it("is idempotent: re-opening an already migrated file is a no-op", async () => {
    const b = await db.createBooking(input());
    // A fresh module instance against the same file re-runs migrate().
    vi.resetModules();
    const again = await import("@/lib/db");
    expect((await again.listBookings()).map((r) => r.id)).toEqual([b.id]);
  });

  it("upgrades a version 1 file in place, keeping its rows", async () => {
    // The table as version 1 shipped it, before reviewAskedAt existed.
    const Database = (await import("better-sqlite3")).default;
    const file = process.env.DATA_FILE as string;
    const old = new Database(file);
    old.exec(
      `CREATE TABLE bookings (
         id TEXT PRIMARY KEY, createdAt TEXT NOT NULL, status TEXT NOT NULL,
         source TEXT, fullName TEXT, email TEXT, phoneNumber TEXT, plan TEXT,
         "from" TEXT, "to" TEXT, note TEXT
       );
       INSERT INTO bookings (id, createdAt, status, fullName)
         VALUES ('old-1', '2026-07-01T08:00:00.000Z', 'confirmed', 'Ada');`,
    );
    old.pragma("user_version = 1");
    old.close();

    const [row] = await db.listBookings();
    expect(row).toMatchObject({ id: "old-1", status: "confirmed" });
    expect(row.reviewAskedAt).toBeUndefined();
    expect(
      (await db.setReviewAsked("old-1", true))?.reviewAskedAt,
    ).toBeTruthy();

    const raw = new Database(file, { readonly: true });
    try {
      expect(raw.pragma("user_version", { simple: true })).toBe(
        db.SCHEMA_VERSION,
      );
    } finally {
      raw.close();
    }
  });
});

describe("schema migration 3", () => {
  it("upgrades a version 2 file in place, keeping its rows and review stamps", async () => {
    // The table as version 2 shipped it, before reviewEmailedAt existed.
    const Database = (await import("better-sqlite3")).default;
    const file = process.env.DATA_FILE as string;
    const old = new Database(file);
    old.exec(
      `CREATE TABLE bookings (
         id TEXT PRIMARY KEY, createdAt TEXT NOT NULL, status TEXT NOT NULL,
         source TEXT, fullName TEXT, email TEXT, phoneNumber TEXT, plan TEXT,
         "from" TEXT, "to" TEXT, note TEXT, reviewAskedAt TEXT
       );
       INSERT INTO bookings (id, createdAt, status, fullName, reviewAskedAt)
         VALUES ('old-2', '2026-07-01T08:00:00.000Z', 'confirmed', 'Ada',
                 '2026-07-02T09:00:00.000Z');`,
    );
    old.pragma("user_version = 2");
    old.close();

    const [row] = await db.listBookings();
    expect(row).toMatchObject({
      id: "old-2",
      reviewAskedAt: "2026-07-02T09:00:00.000Z",
    });
    expect(row.reviewEmailedAt).toBeUndefined();

    const raw = new Database(file, { readonly: true });
    try {
      expect(raw.pragma("user_version", { simple: true })).toBe(
        db.SCHEMA_VERSION,
      );
    } finally {
      raw.close();
    }
  });
});

describe("createBooking", () => {
  it("stamps a new website booking and returns it", async () => {
    const b = await db.createBooking(input());
    expect(b.id).toBeTruthy();
    expect(b.status).toBe("new");
    expect(b.source).toBe("website");
    expect(b.fullName).toBe("Ada");
    expect(await db.listBookings()).toHaveLength(1);
  });
});

describe("list ordering", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["Date"] }));
  afterEach(() => vi.useRealTimers());

  // Each booking is requested an hour after the one before it.
  let hour = 0;
  const book = (over: Partial<BookingInput>) => {
    vi.setSystemTime(new Date(Date.UTC(2026, 5, 1, hour++)));
    return db.createBooking(input(over));
  };
  const names = (list: { fullName?: string }[]) => list.map((b) => b.fullName);

  it("puts the newest request first, whatever dates the bookings are for", async () => {
    await book({ fullName: "First", from: "2026-09-01" });
    await book({ fullName: "Second", from: "2026-07-01" });
    await book({ fullName: "Third", from: "2026-08-01" });
    await book({ fullName: "Fourth", from: undefined });

    const expected = ["Fourth", "Third", "Second", "First"];
    expect(names(await db.listBookings())).toEqual(expected);
    expect(names((await db.queryBookings()).bookings)).toEqual(expected);
  });

  it("opens the dashboard on every booking but the deleted, newest request first", async () => {
    const first = await book({ fullName: "First", from: "2026-09-01" });
    const second = await book({ fullName: "Second", from: "2026-07-01" });
    const third = await book({ fullName: "Third", from: "2026-08-01" });
    const fourth = await book({ fullName: "Fourth", from: undefined });
    await db.updateBookingStatus(first.id, "confirmed");
    await db.updateBookingStatus(second.id, "cancelled");
    await db.updateBookingStatus(third.id, "deleted");
    await db.updateBookingStatus(fourth.id, "confirmed");

    const opening = await db.queryBookings({
      filter: INITIAL_FILTER,
      sort: INITIAL_SORT.key,
      dir: INITIAL_SORT.dir,
      page: 1,
      pageSize: PAGE_SIZE,
    });
    expect(names(opening.bookings)).toEqual(["Fourth", "Second", "First"]);
    expect(opening.total).toBe(3);
    // Every request is answered, which is when a "new" opening tab sat empty.
    expect((await db.queryBookings({ filter: "new" })).total).toBe(0);
  });

  it("orders by the moment of the request, across a year boundary", async () => {
    vi.setSystemTime(new Date("2027-01-01T00:00:01Z"));
    await db.createBooking(input({ fullName: "January" }));
    vi.setSystemTime(new Date("2026-12-31T23:59:59Z"));
    await db.createBooking(input({ fullName: "December" }));
    vi.setSystemTime(new Date("2026-02-03T10:00:00Z"));
    await db.createBooking(input({ fullName: "February" }));

    expect(names((await db.queryBookings()).bookings)).toEqual([
      "January",
      "December",
      "February",
    ]);
  });

  it("keeps the order on every status filter", async () => {
    const statuses = ["new", "confirmed", "cancelled", "deleted"] as const;
    for (const status of statuses) {
      const made = [
        await book({ fullName: `${status} 1st`, from: "2026-09-01" }),
        await book({ fullName: `${status} 2nd`, from: "2026-07-01" }),
        await book({ fullName: `${status} 3rd`, from: "2026-08-01" }),
      ];
      for (const b of made) await db.updateBookingStatus(b.id, status);
    }

    for (const status of statuses) {
      const page = await db.queryBookings({ filter: status });
      expect(names(page.bookings)).toEqual([
        `${status} 3rd`,
        `${status} 2nd`,
        `${status} 1st`,
      ]);
    }

    // "all" interleaves the statuses by request time and leaves the deleted out.
    expect(names((await db.queryBookings({ filter: "all" })).bookings)).toEqual(
      [
        "cancelled 3rd",
        "cancelled 2nd",
        "cancelled 1st",
        "confirmed 3rd",
        "confirmed 2nd",
        "confirmed 1st",
        "new 3rd",
        "new 2nd",
        "new 1st",
      ],
    );
  });

  it("is not reshuffled when a booking's status changes", async () => {
    const first = await book({ fullName: "First" });
    await book({ fullName: "Second" });
    await book({ fullName: "Third" });
    await db.updateBookingStatus(first.id, "confirmed");

    expect(names((await db.queryBookings({ filter: "all" })).bookings)).toEqual(
      ["Third", "Second", "First"],
    );
  });

  it("keeps the order under a search", async () => {
    await book({ fullName: "Ada One", from: "2026-12-01" });
    await book({
      fullName: "Bob",
      email: "bob@example.com",
      from: "2026-10-01",
    });
    await book({ fullName: "Ada Two", from: "2026-07-01" });

    expect(names((await db.queryBookings({ search: "ada" })).bookings)).toEqual(
      ["Ada Two", "Ada One"],
    );
  });

  it("carries the order across pages", async () => {
    await book({ fullName: "First", from: "2026-08-01" });
    await book({ fullName: "Second", from: undefined });
    await book({ fullName: "Third", from: "2026-09-01" });
    await book({ fullName: "Fourth", from: "2026-07-01" });

    const page = (n: number) => db.queryBookings({ page: n, pageSize: 2 });
    expect(names((await page(1)).bookings)).toEqual(["Fourth", "Third"]);
    expect(names((await page(2)).bookings)).toEqual(["Second", "First"]);
  });

  describe("by column", () => {
    type Query = NonNullable<Parameters<Db["queryBookings"]>[0]>;
    const sorted = async (q: Query) =>
      names((await db.queryBookings(q)).bookings);

    // Mixed case on purpose: a byte-order sort would put "bea" after "Cy".
    const seed = async () => {
      const bea = await book({
        fullName: "bea",
        plan: "weekly-pass",
        from: "2026-08-01",
        note: "Zebra",
      });
      const ada = await book({
        fullName: "Ada",
        plan: "event-room",
        from: "2026-09-01",
        note: "apple",
      });
      await book({
        fullName: "Cy",
        plan: "daily-pass",
        from: "2026-07-01",
        note: "Mango",
      });
      await db.updateBookingStatus(bea.id, "confirmed");
      await db.updateBookingStatus(ada.id, "cancelled");
    };

    it.each([
      ["createdAt", ["bea", "Ada", "Cy"]],
      ["guest", ["Ada", "bea", "Cy"]],
      ["plan", ["Cy", "Ada", "bea"]],
      ["dates", ["Cy", "bea", "Ada"]],
      ["note", ["Ada", "Cy", "bea"]],
      ["status", ["Ada", "bea", "Cy"]],
    ] as const)("sorts by %s in both directions", async (sort, ascending) => {
      await seed();
      expect(await sorted({ sort, dir: "asc" })).toEqual(ascending);
      expect(await sorted({ sort, dir: "desc" })).toEqual(
        [...ascending].reverse(),
      );
    });

    it("sorts dates across a year boundary, and a multi-day booking by its first day", async () => {
      await book({ fullName: "January", from: "2027-01-02" });
      await book({ fullName: "December", from: "2026-12-31" });
      await book({ fullName: "Long", from: "2026-07-01", to: "2026-07-30" });
      await book({ fullName: "Short", from: "2026-07-15" });

      expect(await sorted({ sort: "dates", dir: "desc" })).toEqual([
        "January",
        "December",
        "Short",
        "Long",
      ]);
    });

    it("sorts by date whatever order the requests came in", async () => {
      await book({ fullName: "Mid", from: "2026-08-01" });
      await book({ fullName: "Late", from: "2026-09-01" });
      await book({ fullName: "Early", from: "2026-07-01" });

      expect(await sorted({ sort: "dates", dir: "desc" })).toEqual([
        "Late",
        "Mid",
        "Early",
      ]);
      expect(await sorted({ sort: "dates", dir: "asc" })).toEqual([
        "Early",
        "Mid",
        "Late",
      ]);
    });

    it("sorts descending when only the column is given", async () => {
      await seed();
      expect(await sorted({ sort: "guest" })).toEqual(["Cy", "bea", "Ada"]);
    });

    it.each(["guest", "plan", "dates", "note"] as const)(
      "keeps a booking with no %s at the bottom in both directions",
      async (sort) => {
        await seed();
        vi.setSystemTime(new Date(Date.UTC(2026, 5, 2)));
        await db.createBooking({ email: "blank@example.com" });

        for (const dir of ["asc", "desc"] as const) {
          const list = await sorted({ sort, dir });
          expect(list).toHaveLength(4);
          expect(list.at(-1)).toBeUndefined();
        }
      },
    );

    it("puts the newest request first among rows the column cannot separate", async () => {
      await book({ fullName: "First", from: "2026-08-01" });
      await book({ fullName: "Second", from: "2026-09-01" });
      await book({ fullName: "Third", from: "2026-09-01" });
      await book({ fullName: "Fourth", from: "2026-07-01" });

      // One plan and one status throughout, so either direction leaves the ties.
      const newest = ["Fourth", "Third", "Second", "First"];
      for (const sort of ["plan", "status"] as const) {
        expect(await sorted({ sort, dir: "asc" })).toEqual(newest);
        expect(await sorted({ sort, dir: "desc" })).toEqual(newest);
      }
      // Two bookings share a day: the later request leads in either direction.
      expect(await sorted({ sort: "dates", dir: "desc" })).toEqual([
        "Third",
        "Second",
        "First",
        "Fourth",
      ]);
      expect(await sorted({ sort: "dates", dir: "asc" })).toEqual([
        "Fourth",
        "First",
        "Third",
        "Second",
      ]);
    });

    it("falls back to the default order for a column it does not know", async () => {
      await seed();
      for (const sort of [
        "email",
        "constructor",
        "createdAt; DROP TABLE bookings",
      ]) {
        expect(
          await sorted({ sort: sort as Query["sort"], dir: "asc" }),
        ).toEqual(["Cy", "Ada", "bea"]);
      }
      expect(await db.listBookings()).toHaveLength(3);
    });

    it("treats an unknown direction as descending", async () => {
      await seed();
      expect(
        await sorted({ sort: "guest", dir: "ASC; --" as Query["dir"] }),
      ).toEqual(["Cy", "bea", "Ada"]);
    });

    it("sorts within a filter and a search, across pages", async () => {
      await seed();
      await book({ fullName: "Dee", email: "dee@other.test" });
      await book({ fullName: "abe" });

      // "example.com" leaves Dee out; "new" leaves bea and Ada out.
      expect(
        await sorted({ sort: "guest", dir: "asc", search: "example.com" }),
      ).toEqual(["abe", "Ada", "bea", "Cy"]);
      expect(
        await sorted({ sort: "guest", dir: "asc", filter: "new" }),
      ).toEqual(["abe", "Cy", "Dee"]);

      const page = (n: number) =>
        sorted({ sort: "guest", dir: "asc", page: n, pageSize: 2 });
      expect(await page(1)).toEqual(["abe", "Ada"]);
      expect(await page(2)).toEqual(["bea", "Cy"]);
      expect(await page(3)).toEqual(["Dee"]);
    });
  });
});

describe("queryBookings", () => {
  it("filters, searches, paginates and tallies counts", async () => {
    const b1 = await db.createBooking(input({ fullName: "Ada" }));
    const b2 = await db.createBooking(input({ fullName: "Bob" }));
    const b3 = await db.createBooking(input({ fullName: "Cy" }));
    await db.updateBookingStatus(b2.id, "confirmed");
    await db.updateBookingStatus(b3.id, "deleted");

    const all = await db.queryBookings();
    expect(all.total).toBe(2); // "all" hides the deleted row
    expect(all.counts).toMatchObject({
      total: 2,
      new: 1,
      confirmed: 1,
      cancelled: 0,
      deleted: 1,
    });
    expect(all.bookings.map((b) => b.id)).not.toContain(b3.id);
    expect(b1.id).toBeTruthy();

    expect((await db.queryBookings({ filter: "deleted" })).total).toBe(1);
    expect((await db.queryBookings({ filter: "new" })).total).toBe(1);
    expect((await db.queryBookings({ search: "bob" })).total).toBe(1);
  });

  it("totals a tab the same with and without a search that matches it all", async () => {
    const made = [];
    for (const status of [
      "new",
      "confirmed",
      "cancelled",
      "deleted",
    ] as const) {
      for (
        let i = 0;
        i <= ["new", "confirmed", "cancelled", "deleted"].indexOf(status);
        i++
      ) {
        const b = await db.createBooking(input({ note: "shared note" }));
        await db.updateBookingStatus(b.id, status);
        made.push(b);
      }
    }

    // 1 new, 2 confirmed, 3 cancelled, 4 deleted: "all" leaves the deleted out.
    const expected = { all: 6, new: 1, confirmed: 2, cancelled: 3, deleted: 4 };
    for (const [filter, total] of Object.entries(expected)) {
      const f = filter as keyof typeof expected;
      expect((await db.queryBookings({ filter: f })).total).toBe(total);
      expect(
        (await db.queryBookings({ filter: f, search: "shared note" })).total,
      ).toBe(total);
      expect(
        (await db.queryBookings({ filter: f, search: "no such thing" })).total,
      ).toBe(0);
    }
    expect(made).toHaveLength(10);
  });

  it("finds a booking by its guest's email address", async () => {
    await db.createBooking(
      input({ fullName: "Ada", email: "ada@example.com" }),
    );
    const grace = await db.createBooking(
      input({ fullName: "Grace", email: "Hopper@Navy.example" }),
    );
    await db.createBooking(input({ fullName: "Nobody", email: undefined }));

    const found = await db.queryBookings({ search: "hopper@navy" });
    expect(found.total).toBe(1);
    expect(found.bookings.map((b) => b.id)).toEqual([grace.id]);
  });

  it("clamps page and pageSize to sane bounds", async () => {
    for (let i = 0; i < 3; i++) await db.createBooking(input());
    const page = await db.queryBookings({ page: 0, pageSize: 2 });
    expect(page.page).toBe(1); // 0 clamped up
    expect(page.pageSize).toBe(2);
    expect(page.bookings).toHaveLength(2);
    expect(page.total).toBe(3);
  });
});

describe("createBooking with sparse input", () => {
  it("stores nulls for the fields the form left out", async () => {
    const b = await db.createBooking({ email: "only@example.com" });
    expect(b.fullName).toBeUndefined();
    expect(b.phoneNumber).toBeUndefined();
    expect(b.plan).toBeUndefined();
    expect(b.source).toBe("website");
    const round = (await db.listBookings())[0];
    expect(round.email).toBe("only@example.com");
    expect(round.note).toBeUndefined();
  });
});

describe("getBooking", () => {
  it("returns one booking with its guest's address, or null for a missing id", async () => {
    const b = await db.createBooking(input());
    await db.createBooking(
      input({ fullName: "Other", email: "o@example.com" }),
    );
    expect(await db.getBooking(b.id)).toEqual(b);
    expect((await db.getBooking(b.id))?.email).toBe(input().email);
    expect(await db.getBooking("ghost")).toBeNull();
    expect(await db.getBooking("")).toBeNull();
  });

  it("still finds a soft-deleted booking, but not one removed for good", async () => {
    const b = await db.createBooking(input());
    await db.updateBookingStatus(b.id, "deleted");
    expect((await db.getBooking(b.id))?.status).toBe("deleted");
    await db.deleteBookings([b.id]);
    expect(await db.getBooking(b.id)).toBeNull();
  });
});

describe("updateBookingStatus", () => {
  it("updates and returns the row, or null for a missing id", async () => {
    const b = await db.createBooking(input());
    const updated = await db.updateBookingStatus(b.id, "confirmed");
    expect(updated?.status).toBe("confirmed");
    expect(await db.updateBookingStatus("ghost", "confirmed")).toBeNull();
  });
});

describe("cancelOpenBooking", () => {
  it.each(["new", "confirmed"] as const)(
    "cancels a %s booking and returns it",
    async (status) => {
      const b = await db.createBooking(input());
      await db.updateBookingStatus(b.id, status);
      const cancelled = await db.cancelOpenBooking(b.id);
      expect(cancelled).toEqual({ ...b, status: "cancelled" });
      expect((await db.getBooking(b.id))?.status).toBe("cancelled");
    },
  );

  it.each(["cancelled", "deleted"] as const)(
    "leaves a %s booking as it is and returns null",
    async (status) => {
      const b = await db.createBooking(input());
      await db.updateBookingStatus(b.id, status);
      expect(await db.cancelOpenBooking(b.id)).toBeNull();
      expect((await db.getBooking(b.id))?.status).toBe(status);
    },
  );

  it("returns null for a missing id", async () => {
    await db.createBooking(input());
    expect(await db.cancelOpenBooking("ghost")).toBeNull();
  });

  it("touches no other booking, even one by the same guest", async () => {
    const mine = await db.createBooking(input());
    const other = await db.createBooking(input({ from: "2026-07-02" }));
    await db.cancelOpenBooking(mine.id);
    expect((await db.getBooking(other.id))?.status).toBe("new");
  });

  it("moves the booking from one tab's tally to the other", async () => {
    const b = await db.createBooking(input());
    await db.cancelOpenBooking(b.id);
    const { counts } = await db.queryBookings();
    expect(counts.new).toBe(0);
    expect(counts.cancelled).toBe(1);
  });
});

describe("setReviewAsked", () => {
  afterEach(() => vi.useRealTimers());

  it("starts unset on a new booking", async () => {
    await db.createBooking(input());
    expect((await db.listBookings())[0].reviewAskedAt).toBeUndefined();
  });

  it("stamps the time, persists it and leaves the status alone", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-07-02T09:30:00Z"));
    const b = await db.createBooking(input());
    await db.updateBookingStatus(b.id, "confirmed");

    const asked = await db.setReviewAsked(b.id, true);
    expect(asked?.reviewAskedAt).toBe("2026-07-02T09:30:00.000Z");
    expect(asked?.status).toBe("confirmed");
    expect((await db.listBookings())[0].reviewAskedAt).toBe(
      "2026-07-02T09:30:00.000Z",
    );
  });

  it("clears the stamp again", async () => {
    const b = await db.createBooking(input());
    await db.setReviewAsked(b.id, true);
    expect(
      (await db.setReviewAsked(b.id, false))?.reviewAskedAt,
    ).toBeUndefined();
    expect((await db.listBookings())[0].reviewAskedAt).toBeUndefined();
  });

  it("survives a later status change", async () => {
    const b = await db.createBooking(input());
    await db.setReviewAsked(b.id, true);
    expect(
      (await db.updateBookingStatus(b.id, "confirmed"))?.reviewAskedAt,
    ).toBeTruthy();
  });

  it("returns null for a missing id", async () => {
    expect(await db.setReviewAsked("ghost", true)).toBeNull();
    expect(await db.setReviewAsked("ghost", false)).toBeNull();
  });
});

describe("review email queue", () => {
  const AT = "2026-07-02T09:30:00.000Z";

  const confirmed = async (over: Partial<BookingInput> = {}) => {
    const b = await db.createBooking(input(over));
    await db.updateBookingStatus(b.id, "confirmed");
    return b;
  };
  const candidateIds = async () =>
    (await db.listReviewCandidates()).map((b) => b.id);
  const stored = async (id: string) =>
    (await db.listBookings()).find((b) => b.id === id);

  it("lists confirmed bookings that have an email address, oldest first", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-07-01T08:00:00Z"));
    const first = await confirmed({ email: "ada@example.com" });
    vi.setSystemTime(new Date("2026-07-01T09:00:00Z"));
    const second = await confirmed({ email: "grace@example.com" });
    await db.createBooking(input({ email: "new@example.com" }));
    const cancelled = await db.createBooking(input({ email: "c@example.com" }));
    await db.updateBookingStatus(cancelled.id, "cancelled");
    await confirmed({ email: undefined });
    await confirmed({ email: "   " });
    vi.useRealTimers();

    expect(await candidateIds()).toEqual([first.id, second.id]);
  });

  it("leaves out a guest already asked by hand", async () => {
    const b = await confirmed();
    await db.setReviewAsked(b.id, true);
    expect(await candidateIds()).toEqual([]);
  });

  it("leaves out every booking of a guest asked on another one, whatever the casing", async () => {
    const asked = await confirmed({ email: "Ada@Example.com" });
    await confirmed({ email: " ada@example.com " });
    const other = await confirmed({ email: "grace@example.com" });
    await db.setReviewAsked(asked.id, true);
    expect(await candidateIds()).toEqual([other.id]);
  });

  it("claims a booking by stamping both review fields with the given time", async () => {
    const b = await confirmed();
    expect(await db.claimReviewEmail(b.id, AT)).toBe(true);
    expect(await stored(b.id)).toMatchObject({
      reviewAskedAt: AT,
      reviewEmailedAt: AT,
      status: "confirmed",
    });
    expect(await candidateIds()).toEqual([]);
  });

  it("refuses a second claim, so overlapping runs cannot both send", async () => {
    const b = await confirmed();
    expect(await db.claimReviewEmail(b.id, AT)).toBe(true);
    expect(await db.claimReviewEmail(b.id, "2026-07-03T09:30:00.000Z")).toBe(
      false,
    );
    expect((await stored(b.id))?.reviewEmailedAt).toBe(AT);
  });

  it("refuses a second booking by the same person once the first is claimed", async () => {
    const first = await confirmed({ email: "ada@example.com" });
    const second = await confirmed({ email: "ADA@example.com" });
    expect(await db.claimReviewEmail(first.id, AT)).toBe(true);
    expect(
      await db.claimReviewEmail(second.id, "2026-07-03T09:30:00.000Z"),
    ).toBe(false);
    // One guest, one stamp: the second booking shows the first one's claim.
    expect((await stored(second.id))?.reviewEmailedAt).toBe(AT);
  });

  it("refuses a booking that is not confirmed, already asked or unknown", async () => {
    const fresh = await db.createBooking(input());
    expect(await db.claimReviewEmail(fresh.id, AT)).toBe(false);

    const asked = await confirmed({ email: "grace@example.com" });
    await db.setReviewAsked(asked.id, true);
    expect(await db.claimReviewEmail(asked.id, AT)).toBe(false);
    expect((await stored(asked.id))?.reviewEmailedAt).toBeUndefined();

    expect(await db.claimReviewEmail("ghost", AT)).toBe(false);
  });

  it("releases a claim, putting the booking back in the queue", async () => {
    const b = await confirmed();
    await db.claimReviewEmail(b.id, AT);
    await db.releaseReviewEmail(b.id);
    const row = await stored(b.id);
    expect(row?.reviewAskedAt).toBeUndefined();
    expect(row?.reviewEmailedAt).toBeUndefined();
    expect(await candidateIds()).toEqual([b.id]);
  });

  it("keeps the email stamp when the marker is undone, so nobody is mailed twice", async () => {
    const b = await confirmed();
    await db.claimReviewEmail(b.id, AT);
    const undone = await db.setReviewAsked(b.id, false);
    expect(undone?.reviewAskedAt).toBeUndefined();
    expect(undone?.reviewEmailedAt).toBe(AT);
    expect(await candidateIds()).toEqual([]);
    expect(await db.claimReviewEmail(b.id, AT)).toBe(false);
  });
});

describe("deleteBookings", () => {
  it("hard-deletes only soft-deleted rows", async () => {
    const live = await db.createBooking(input());
    expect(await db.deleteBookings([live.id])).toBe(0); // not soft-deleted yet
    expect(await db.deleteBookings([])).toBe(0); // nothing to do

    await db.updateBookingStatus(live.id, "deleted");
    expect(await db.deleteBookings([live.id])).toBe(1);
    expect((await db.queryBookings({ filter: "deleted" })).total).toBe(0);
  });
});

describe("queryBookings (search in Albanian)", () => {
  it.each(["Çelik", "çelik", "ÇELIK", "celik", "ënder", "Ender"])(
    "finds Çelik Ënder by %j",
    async (search) => {
      await db.createBooking(input({ fullName: "Çelik Ënder" }));
      await db.createBooking(input({ fullName: "Bob", email: undefined }));
      const { bookings, total } = await db.queryBookings({ search });
      expect(bookings.map((b) => b.fullName)).toEqual(["Çelik Ënder"]);
      expect(total).toBe(1);
    },
  );

  it("finds a plain spelling by an accented one, and an accent in a note", async () => {
    await db.createBooking(input({ fullName: "Celik", note: "DËSHIRA" }));
    expect((await db.queryBookings({ search: "çelik" })).total).toBe(1);
    expect((await db.queryBookings({ search: "dëshira" })).total).toBe(1);
    expect((await db.queryBookings({ search: "çelo" })).total).toBe(0);
  });
});

describe("queryBookings (upcoming)", () => {
  afterEach(() => vi.useRealTimers());

  const at = (iso: string) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(iso));
  };
  const upcoming = async (q = {}) => (await db.queryBookings(q)).upcoming;
  const names = async (q = {}) =>
    (await upcoming(q)).bookings.map((b) => b.fullName);

  it("holds what has not ended yet, by start, whatever the booking's length", async () => {
    at("2026-12-16T09:00:00Z");
    for (const [fullName, from, to] of [
      ["Later", "2026-12-20T11:00", "2026-12-20T14:00"],
      ["Ended", "2026-12-14", "2026-12-15"],
      ["Last day today", "2026-12-10", "2026-12-16"],
      ["Earlier today", "2026-12-16T08:00", "2026-12-16T09:00"],
      ["No end", "2026-12-17", undefined],
      ["No dates", undefined, undefined],
    ] as const) {
      await db.createBooking(input({ fullName, from, to }));
    }
    expect(await names()).toEqual([
      "Last day today",
      "Earlier today",
      "No end",
      "Later",
    ]);
  });

  it("holds new and confirmed bookings only", async () => {
    at("2026-12-16T09:00:00Z");
    for (const status of [
      "new",
      "confirmed",
      "cancelled",
      "deleted",
    ] as const) {
      const { id } = await db.createBooking(
        input({ fullName: status, from: "2026-12-17" }),
      );
      await db.updateBookingStatus(id, status);
    }
    expect((await names()).sort()).toEqual(["confirmed", "new"]);
  });

  it("is the same on every tab, page and search of the list", async () => {
    at("2026-12-16T09:00:00Z");
    await db.createBooking(input({ from: "2026-12-17" }));
    expect(await names({ filter: "deleted" })).toEqual(["Ada"]);
    expect(await names({ search: "nobody" })).toEqual(["Ada"]);
    expect(await names({ page: 9, pageSize: 1 })).toEqual(["Ada"]);
  });

  it("turns the day at midnight in Tirana, not in UTC", async () => {
    at("2026-12-16T22:59:00Z");
    await db.createBooking(input({ from: "2026-12-16" }));
    expect(await upcoming()).toMatchObject({
      today: "2026-12-16",
      bookings: [{ fullName: "Ada" }],
    });
    vi.setSystemTime(new Date("2026-12-16T23:00:00Z"));
    expect(await upcoming()).toEqual({ today: "2026-12-17", bookings: [] });
  });

  it("carries what the calendar draws, not the note or the phone", async () => {
    at("2026-12-16T09:00:00Z");
    const { id } = await db.createBooking(
      input({ from: "2026-12-17", note: "private", phoneNumber: "+355" }),
    );
    expect((await upcoming()).bookings).toEqual([
      {
        id,
        status: "new",
        fullName: "Ada",
        email: "ada@example.com",
        plan: "daily-pass",
        from: "2026-12-17",
        to: undefined,
      },
    ]);
  });
});
