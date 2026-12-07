import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { formatDate, formatDateTime, formatRelative } from "./dates";

// Node re-reads process.env.TZ on assignment, so each describe pins the zone it needs.
const originalTz = process.env.TZ;
afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

const NOW = new Date("2026-12-06T12:00:00Z"); // a fixed instant; day-level cases run in UTC

describe.each(["UTC", "America/Los_Angeles", "Pacific/Auckland"])("in %s", (tz) => {
  beforeAll(() => {
    process.env.TZ = tz;
  });

  test("date-only strings never shift a day", () => {
    expect(formatDate("2026-11-06", NOW)).toBe("Nov 6");
    expect(formatDate("2026-01-01", NOW)).toBe("Jan 1");
    expect(formatDate("2025-12-31", NOW)).toBe("Dec 31, 2025");
  });

  test("datetimes format in local time", () => {
    const local = new Date(2026, 10, 6, 15, 45);
    expect(formatDateTime(local.toISOString(), NOW)).toBe("Nov 6, 3:45 PM");
    expect(formatDate(local.toISOString(), NOW)).toBe("Nov 6");
  });
});

describe("formatDate", () => {
  beforeAll(() => {
    process.env.TZ = "UTC";
  });

  test("omits the year only for the current year", () => {
    expect(formatDate("2026-11-06", NOW)).toBe("Nov 6");
    expect(formatDate("2027-01-02", NOW)).toBe("Jan 2, 2027");
    expect(formatDate("2025-11-06", NOW)).toBe("Nov 6, 2025");
  });

  test.each([null, undefined, "", "nope", "2026-13-40", "2026-02-30", new Date("x")])("returns Unknown for %s", (v) => {
    expect(formatDate(v as string | null, NOW)).toBe("Unknown");
  });
});

describe("formatDateTime", () => {
  beforeAll(() => {
    process.env.TZ = "UTC";
  });

  test("formats time and handles noon, midnight and prior years", () => {
    expect(formatDateTime("2026-11-06T00:05:00Z", NOW)).toBe("Nov 6, 12:05 AM");
    expect(formatDateTime("2026-11-06T12:00:00Z", NOW)).toBe("Nov 6, 12:00 PM");
    expect(formatDateTime("2025-11-06T23:59:00Z", NOW)).toBe("Nov 6, 2025, 11:59 PM");
  });

  test("a date-only value has no time to show", () => {
    expect(formatDateTime("2026-11-06", NOW)).toBe("Nov 6");
  });

  test.each([null, undefined, "", "nope"])("returns Unknown for %s", (v) => {
    expect(formatDateTime(v as string | null, NOW)).toBe("Unknown");
  });
});

describe("formatRelative", () => {
  beforeAll(() => {
    process.env.TZ = "UTC";
  });
  const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
  const MIN = 60_000;
  const HOUR = 60 * MIN;

  test("buckets minutes and hours", () => {
    expect(formatRelative(ago(0), NOW)).toBe("just now");
    expect(formatRelative(ago(59_999), NOW)).toBe("just now");
    expect(formatRelative(ago(MIN), NOW)).toBe("1 min ago");
    expect(formatRelative(ago(3 * MIN), NOW)).toBe("3 min ago");
    expect(formatRelative(ago(59 * MIN), NOW)).toBe("59 min ago");
    expect(formatRelative(ago(HOUR), NOW)).toBe("1 hr ago");
    expect(formatRelative(ago(11 * HOUR + 59 * MIN), NOW)).toBe("11 hr ago");
  });

  test("uses calendar days beyond the same day", () => {
    expect(formatRelative("2026-12-05T23:59:00Z", NOW)).toBe("yesterday");
    expect(formatRelative("2026-12-05T00:00:00Z", NOW)).toBe("yesterday");
    expect(formatRelative("2026-12-04T23:59:00Z", NOW)).toBe("Dec 4");
    expect(formatRelative("2026-11-27T10:00:00Z", NOW)).toBe("Nov 27");
    expect(formatRelative("2025-11-27T10:00:00Z", NOW)).toBe("Nov 27, 2025");
  });

  test("earlier the same calendar day stays in hours", () => {
    expect(formatRelative("2026-12-06T00:30:00Z", NOW)).toBe("11 hr ago");
  });

  test("date-only values are calendar days", () => {
    expect(formatRelative("2026-12-05", NOW)).toBe("yesterday");
    expect(formatRelative("2026-12-06", NOW)).toBe("today");
    expect(formatRelative("2026-11-27", NOW)).toBe("Nov 27");
  });

  test("future timestamps fall back to the date", () => {
    expect(formatRelative("2026-12-06T12:00:30Z", NOW)).toBe("just now");
    expect(formatRelative("2026-12-08T12:00:00Z", NOW)).toBe("Dec 8");
  });

  test.each([null, undefined, "", "nope"])("returns Unknown for %s", (v) => {
    expect(formatRelative(v as string | null, NOW)).toBe("Unknown");
  });
});
