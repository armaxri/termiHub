import { afterEach, describe, it, expect, vi } from "vitest";
import {
  formatBytes,
  formatRate,
  formatElapsed,
  formatLatencyMs,
  formatRelativeAgo,
  formatRelativeTime,
  formatAbsoluteTime,
  formatCompactAge,
  formatBuildDate,
  formatDateTime,
  formatClockTime,
  formatLogTime,
  formatDayTime,
  formatRelativeDay,
  formatShortDate,
  formatCalendarDate,
  truncate,
} from "./formatters";
import * as locale from "./locale";

describe("formatLatencyMs (#4542)", () => {
  it("keeps sub-millisecond precision", () => {
    expect(formatLatencyMs(0.42)).toBe("0.42ms");
    expect(formatLatencyMs(0.2)).toBe("0.2ms");
    expect(formatLatencyMs(0.006)).toBe("0.01ms");
    expect(formatLatencyMs(3.456)).toBe("3.46ms");
  });

  it("scales precision down as latency grows", () => {
    expect(formatLatencyMs(12.34)).toBe("12.3ms");
    expect(formatLatencyMs(99.94)).toBe("99.9ms");
    expect(formatLatencyMs(238.6)).toBe("239ms");
    expect(formatLatencyMs(1234.4)).toBe("1,234ms");
  });

  it("shows whole milliseconds from an older agent unchanged", () => {
    expect(formatLatencyMs(12)).toBe("12ms");
    expect(formatLatencyMs(1)).toBe("1ms");
    expect(formatLatencyMs(0)).toBe("0ms");
  });

  it("never rounds a real reply down to zero", () => {
    expect(formatLatencyMs(0.004)).toBe("<0.01ms");
  });

  it("renders a dash for missing or invalid input", () => {
    expect(formatLatencyMs(null)).toBe("—");
    expect(formatLatencyMs(undefined)).toBe("—");
    expect(formatLatencyMs(Number.NaN)).toBe("—");
    expect(formatLatencyMs(-1)).toBe("—");
  });
});

describe("formatBytes", () => {
  it("formats real byte counts", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
    expect(formatBytes(3 * 1024 * 1024 * 1024)).toBe("3.0 GB");
  });

  it("caps at the requested max unit", () => {
    // maxUnit "MB" never scales up to GB — a 3 GiB value stays in MB.
    expect(formatBytes(3 * 1024 * 1024 * 1024, { maxUnit: "MB" })).toBe("3,072.0 MB");
    expect(formatBytes(512, { maxUnit: "MB" })).toBe("512 B");
    expect(formatBytes(1536, { maxUnit: "MB" })).toBe("1.5 KB");
  });

  it("applies locale digit grouping to the numeric part", () => {
    // Just under 1 MiB scales to ~1024 KB, which crosses the grouping threshold:
    // en-US groups thousands with a comma.
    expect(formatBytes(1000 * 1024)).toBe("1,000.0 KB");
  });

  it("returns an empty string for a missing or invalid size (no 'NaN GB') (#2798)", () => {
    expect(formatBytes(undefined)).toBe("");
    expect(formatBytes(null)).toBe("");
    expect(formatBytes(NaN)).toBe("");
    expect(formatBytes(Infinity)).toBe("");
    expect(formatBytes(-1)).toBe("");
  });
});

describe("formatRate", () => {
  it("formats bytes/sec into compact units, dropping trailing zeros", () => {
    expect(formatRate(512)).toBe("512 B/s");
    expect(formatRate(1024)).toBe("1 KB/s");
    expect(formatRate(23 * 1024)).toBe("23 KB/s");
    expect(formatRate(1536)).toBe("1.5 KB/s");
    expect(formatRate(2 * 1024 * 1024)).toBe("2 MB/s");
    // >= 100 in a scaled unit rounds to a whole number.
    expect(formatRate(112 * 1024)).toBe("112 KB/s");
  });

  it("returns an empty string for a missing or non-positive rate", () => {
    expect(formatRate(null)).toBe("");
    expect(formatRate(undefined)).toBe("");
    expect(formatRate(0)).toBe("");
    expect(formatRate(-5)).toBe("");
    expect(formatRate(NaN)).toBe("");
  });
});

describe("formatElapsed", () => {
  it("formats whole seconds as a compact readout", () => {
    expect(formatElapsed(5)).toBe("5s");
    expect(formatElapsed(59)).toBe("59s");
    expect(formatElapsed(65)).toBe("1m 05s");
    expect(formatElapsed(600)).toBe("10m 00s");
  });

  it("rolls over into an hours bucket instead of overflowing minutes (#2859)", () => {
    // The last minute before the hour still reads in minutes.
    expect(formatElapsed(3599)).toBe("59m 59s");
    // At/after an hour it switches to "Hh MMm" (seconds dropped at hour scale).
    expect(formatElapsed(3600)).toBe("1h 00m");
    expect(formatElapsed(3661)).toBe("1h 01m");
    // The bug: 7200s used to render "120m 00s"; now "2h 00m".
    expect(formatElapsed(7200)).toBe("2h 00m");
    expect(formatElapsed(3600 + 5 * 60 + 3)).toBe("1h 05m");
    // The last minute before a day still reads in hours.
    expect(formatElapsed(24 * 3600 - 1)).toBe("23h 59m");
  });

  it("rolls over into a days bucket at/after 24 hours (#2859)", () => {
    expect(formatElapsed(24 * 3600)).toBe("1d 00h");
    expect(formatElapsed(90000)).toBe("1d 01h");
    expect(formatElapsed(2 * 86400 + 3 * 3600)).toBe("2d 03h");
  });
});

describe("formatRelativeAgo", () => {
  it("uses minute resolution by default", () => {
    expect(formatRelativeAgo(30_000)).toBe("just now");
    expect(formatRelativeAgo(5 * 60_000)).toBe("5m ago");
    expect(formatRelativeAgo(2 * 3_600_000)).toBe("2h ago");
    expect(formatRelativeAgo(25 * 3_600_000)).toBe("1d ago");
  });

  it("adds second resolution when requested", () => {
    expect(formatRelativeAgo(500, { seconds: true })).toBe("just now");
    expect(formatRelativeAgo(5_000, { seconds: true })).toBe("5s ago");
    expect(formatRelativeAgo(3 * 60_000, { seconds: true })).toBe("3m ago");
  });

  it("clamps negative spans (clock skew) to 'just now'", () => {
    expect(formatRelativeAgo(-5_000)).toBe("just now");
    expect(formatRelativeAgo(-5_000, { seconds: true })).toBe("just now");
  });
});

describe("formatRelativeTime", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("shows a compact relative label for recent times", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-15T12:00:00Z"));
    expect(formatRelativeTime("2026-01-15T11:55:00Z")).toBe("5m ago");
    expect(formatRelativeTime("2026-01-13T12:00:00Z")).toBe("2d ago");
  });

  it("falls back to a locale-formatted absolute date beyond a week", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-15T12:00:00Z"));
    const out = formatRelativeTime("2026-01-01T12:00:00Z");
    expect(out).not.toContain("ago");
    expect(out).toContain("2026");
  });
});

describe("formatCompactAge (#5623)", () => {
  const NOW = new Date("2026-06-15T12:00:00Z").getTime();

  it("reads recent times as a bare number + unit, without 'ago'", () => {
    expect(formatCompactAge("2026-06-15T11:59:40Z", NOW)).toBe("now");
    expect(formatCompactAge("2026-06-15T11:55:00Z", NOW)).toBe("5m");
    expect(formatCompactAge("2026-06-15T09:00:00Z", NOW)).toBe("3h");
    expect(formatCompactAge("2026-06-13T12:00:00Z", NOW)).toBe("2d");
  });

  it("clamps a future time (clock skew) to 'now'", () => {
    expect(formatCompactAge("2026-06-15T12:30:00Z", NOW)).toBe("now");
  });

  it("shows month and day for an older date in the same year, month and year before that", () => {
    const sameYear = formatCompactAge("2026-02-03T12:00:00Z", NOW);
    expect(sameYear).not.toContain("2026");
    expect(sameYear).toMatch(/3/);
    const older = formatCompactAge("2024-02-03T12:00:00Z", NOW);
    expect(older).toContain("2024");
    expect(older).not.toBe("2024");
  });

  it("returns an empty string for a missing or unparseable date", () => {
    expect(formatCompactAge("", NOW)).toBe("");
    expect(formatCompactAge("not a date", NOW)).toBe("");
  });
});

// Decide by age, not by calendar year, like `ls -l` (#10045).
function monthDay(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}
function monthYear(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", year: "numeric" });
}

describe("formatCompactAge across the year boundary (#10045)", () => {
  const JAN_2 = new Date("2027-01-02T12:00:00Z").getTime();
  const originalLanguage = Object.getOwnPropertyDescriptor(navigator, "language");
  const originalLanguages = Object.getOwnPropertyDescriptor(navigator, "languages");

  afterEach(() => {
    if (originalLanguage) Object.defineProperty(navigator, "language", originalLanguage);
    if (originalLanguages) Object.defineProperty(navigator, "languages", originalLanguages);
  });

  function setLanguage(tag: string) {
    Object.defineProperty(navigator, "language", { configurable: true, get: () => tag });
    Object.defineProperty(navigator, "languages", { configurable: true, get: () => [tag] });
  }

  it("keeps month and day for a December file viewed in January", () => {
    setLanguage("en-US");
    expect(formatCompactAge("2026-12-20T12:00:00Z", JAN_2)).toBe("Dec 20");
    expect(formatCompactAge("2026-12-20T12:00:00Z", JAN_2)).not.toContain("2026");
  });

  it("still reads a same-day and a few-days-old file as a relative age", () => {
    setLanguage("en-US");
    expect(formatCompactAge("2027-01-02T08:00:00Z", JAN_2)).toBe("4h");
    expect(formatCompactAge("2026-12-30T12:00:00Z", JAN_2)).toBe("3d");
  });

  it("shows month and year for the same day of last year", () => {
    setLanguage("en-US");
    expect(formatCompactAge("2026-01-03T12:00:00Z", JAN_2)).toBe("Jan 2026");
    expect(formatCompactAge("2026-01-02T12:00:00Z", JAN_2)).toBe("Jan 2026");
  });

  it("switches to month and year past six months, like ls", () => {
    setLanguage("en-US");
    // Just inside six months: month and day.
    expect(formatCompactAge("2026-07-06T12:00:00Z", JAN_2)).toBe("Jul 6");
    // Exactly six months (half a mean Gregorian year) still counts as recent.
    const sixMonths = JAN_2 - (365.2425 / 2) * 24 * 60 * 60 * 1000;
    const exact = new Date(sixMonths).toISOString();
    expect(formatCompactAge(exact, JAN_2)).toBe(monthDay(exact));
    // A minute older, and seven months back: month and year.
    const older = new Date(sixMonths - 60_000).toISOString();
    expect(formatCompactAge(older, JAN_2)).toBe(monthYear(older));
    expect(formatCompactAge("2026-06-02T12:00:00Z", JAN_2)).toBe("Jun 2026");
  });

  it("keeps two old files of different months apart", () => {
    setLanguage("en-US");
    expect(formatCompactAge("2024-03-10T12:00:00Z", JAN_2)).toBe("Mar 2024");
    expect(formatCompactAge("2024-09-10T12:00:00Z", JAN_2)).toBe("Sep 2024");
  });

  it("reads a small clock skew as 'now' and a far-future date as month and year", () => {
    setLanguage("en-US");
    expect(formatCompactAge("2027-01-02T12:30:00Z", JAN_2)).toBe("now");
    expect(formatCompactAge("2030-05-01T12:00:00Z", JAN_2)).toBe("May 2030");
  });

  it("renders month names in the UI locale", () => {
    setLanguage("de-DE");
    const recent = formatCompactAge("2026-12-20T12:00:00Z", JAN_2);
    expect(recent).toBe(
      new Date("2026-12-20T12:00:00Z").toLocaleDateString("de-DE", {
        month: "short",
        day: "numeric",
      })
    );
    const old = formatCompactAge("2024-03-10T12:00:00Z", JAN_2);
    expect(old).toBe(
      new Date("2024-03-10T12:00:00Z").toLocaleDateString("de-DE", {
        month: "short",
        year: "numeric",
      })
    );
  });
});

describe("locale safety (C/POSIX guard, #2646)", () => {
  const originalLanguage = Object.getOwnPropertyDescriptor(navigator, "language");
  const originalLanguages = Object.getOwnPropertyDescriptor(navigator, "languages");

  afterEach(() => {
    if (originalLanguage) Object.defineProperty(navigator, "language", originalLanguage);
    if (originalLanguages) Object.defineProperty(navigator, "languages", originalLanguages);
    vi.restoreAllMocks();
  });

  /**
   * Force the environment to report only a raw POSIX locale, as WebKitGTK does
   * on a `C`-locale host — no valid tag anywhere in `navigator.language(s)`.
   */
  function setNavigatorLanguage(tag: string): void {
    Object.defineProperty(navigator, "language", { configurable: true, get: () => tag });
    Object.defineProperty(navigator, "languages", { configurable: true, get: () => [tag] });
  }

  it("resolveUiLocale sanitises a C/POSIX candidate to the default", () => {
    expect(locale.resolveUiLocale(["C"])).toBe(locale.DEFAULT_UI_LOCALE);
    expect(locale.resolveUiLocale(["POSIX"])).toBe(locale.DEFAULT_UI_LOCALE);
    // The default is a valid Intl tag, so constructing a formatter is safe.
    expect(() => new Intl.NumberFormat(locale.resolveUiLocale(["C"]))).not.toThrow();
  });

  it("numeric formatters never crash under a C locale, falling back to the default", () => {
    setNavigatorLanguage("C");
    // Under the raw "C" locale the safe-locale path resolves to en-US, so the
    // formatters must neither throw (the #2646 crash) nor change their output.
    expect(() => formatBytes(1536)).not.toThrow();
    expect(() => formatRate(23 * 1024)).not.toThrow();
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatRate(23 * 1024)).toBe("23 KB/s");
  });
});

describe("formatAbsoluteTime", () => {
  it("formats a valid timestamp to a localized string carrying the full year", () => {
    const out = formatAbsoluteTime("2026-01-15T10:30:00Z");
    expect(out).not.toBe("");
    expect(out).toContain("2026");
  });

  it("returns an empty string for a missing or unparseable input", () => {
    expect(formatAbsoluteTime(undefined)).toBe("");
    expect(formatAbsoluteTime(null)).toBe("");
    expect(formatAbsoluteTime("")).toBe("");
    expect(formatAbsoluteTime("not a date")).toBe("");
  });
});

describe("formatDateTime / formatBuildDate (#5652, #7040)", () => {
  const at = "2026-11-13T09:42:07Z";
  const expected = () =>
    new Intl.DateTimeFormat(locale.resolveUiLocale(), {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(at));

  it("formats date and time to the minute in the UI locale, the month as a word", () => {
    expect(formatDateTime(at)).toBe(expected());
    expect(formatDateTime(at)).toContain("2026");
    expect(formatDateTime(at)).toContain("Nov");
    expect(formatDateTime(at)).not.toMatch(/\d+\/\d+\/\d+/);
    expect(formatDateTime(new Date(at))).toBe(expected());
    expect(formatDateTime(Date.parse(at))).toBe(expected());
  });

  it("formats a build date exactly like any other time (one format, #7040)", () => {
    expect(formatBuildDate(at)).toBe(formatDateTime(at));
  });

  it("returns an empty string for a missing or unparseable input", () => {
    for (const f of [formatDateTime, formatBuildDate]) {
      expect(f(undefined)).toBe("");
      expect(f(null)).toBe("");
      expect(f("")).toBe("");
      expect(f("not a date")).toBe("");
    }
  });
});

describe("UI-locale date helpers (#4374)", () => {
  const originalLanguage = Object.getOwnPropertyDescriptor(navigator, "language");
  const originalLanguages = Object.getOwnPropertyDescriptor(navigator, "languages");
  afterEach(() => {
    if (originalLanguage) Object.defineProperty(navigator, "language", originalLanguage);
    if (originalLanguages) Object.defineProperty(navigator, "languages", originalLanguages);
  });
  function setLocale(tag: string): void {
    Object.defineProperty(navigator, "language", { configurable: true, get: () => tag });
    Object.defineProperty(navigator, "languages", { configurable: true, get: () => [tag] });
  }
  const at = new Date(2026, 5, 5, 18, 5, 7);

  it("formatClockTime uses the UI locale, not the engine default", () => {
    setLocale("de-DE");
    expect(formatClockTime(at)).toBe(at.toLocaleTimeString("de-DE"));
    expect(formatClockTime(at.toISOString())).toBe(at.toLocaleTimeString("de-DE"));
  });

  it("formatClockTime returns an empty string for an unparseable input", () => {
    expect(formatClockTime("not a date")).toBe("");
  });

  it("formatClockTime never throws under a C locale", () => {
    setLocale("C");
    expect(formatClockTime(at)).toBe(at.toLocaleTimeString(locale.DEFAULT_UI_LOCALE));
  });

  it("formatLogTime renders 24-hour time with milliseconds in the UI locale (#4536)", () => {
    const ms = new Date(2026, 5, 5, 18, 5, 7, 42);
    setLocale("en-US");
    expect(formatLogTime(ms)).toBe("18:05:07.042");
    expect(formatLogTime(ms.getTime())).toBe("18:05:07.042");
    setLocale("de-DE");
    expect(formatLogTime(ms.toISOString())).toBe(
      `${ms.toLocaleTimeString("de-DE", { hourCycle: "h23" })},042`
    );
  });

  it("formatLogTime returns an empty string for an unparseable input", () => {
    expect(formatLogTime("not a date")).toBe("");
  });

  describe("formatDayTime: one format for schedules and runs (#6024)", () => {
    const now = new Date(2026, 5, 1, 10, 0);
    const of = (...date: [number, number, number, number, number]) =>
      formatDayTime(new Date(...date).toISOString(), now);

    it("names the days around today, else the date, and always HH:MM", () => {
      setLocale("en-US");
      expect(of(2026, 5, 1, 18, 5)).toBe("today 18:05");
      expect(of(2026, 5, 2, 7, 0)).toBe("tomorrow 07:00");
      expect(of(2026, 4, 31, 2, 0)).toBe("yesterday 02:00");
      expect(of(2026, 5, 5, 9, 30)).toBe("Fri, Jun 5 09:30");
      expect(of(2026, 4, 30, 23, 59)).toBe("Sat, May 30 23:59");
      expect(formatDayTime("garbage", now)).toBe("");
    });

    it("adds the year when it is another one", () => {
      setLocale("en-US");
      expect(of(2025, 11, 24, 2, 0)).toBe("Dec 24, 2025 02:00");
    });

    it("adds seconds when asked, for times that share a minute (#6214)", () => {
      setLocale("en-US");
      const at = new Date(2026, 5, 1, 9, 30, 7);
      expect(formatDayTime(at, now, { seconds: true })).toBe("today 09:30:07");
      expect(formatDayTime(at, now)).toBe("today 09:30");
    });

    it("counts days, not 24 hours", () => {
      setLocale("en-US");
      const late = new Date(2026, 5, 1, 23, 59);
      expect(formatDayTime(new Date(2026, 5, 2, 0, 1), late)).toBe("tomorrow 00:01");
    });

    it("renders the relative day and the date in one locale (#4374)", () => {
      setLocale("de-DE");
      expect(of(2026, 5, 1, 18, 5)).toBe("heute 18:05");
      expect(of(2026, 5, 2, 7, 0)).toBe("morgen 07:00");
      expect(of(2026, 4, 31, 7, 0)).toBe("gestern 07:00");
      const later = new Date(2026, 5, 5, 9, 30);
      const date = new Intl.DateTimeFormat("de-DE", {
        weekday: "short",
        day: "numeric",
        month: "short",
      }).format(later);
      expect(of(2026, 5, 5, 9, 30)).toBe(`${date} 09:30`);
    });
  });

  it("formatRelativeDay names today/tomorrow in the UI locale", () => {
    setLocale("en-US");
    expect(formatRelativeDay(0)).toBe("today");
    expect(formatRelativeDay(1)).toBe("tomorrow");
    setLocale("de-DE");
    expect(formatRelativeDay(0)).toBe("heute");
    expect(formatRelativeDay(1)).toBe("morgen");
  });

  it("formatShortDate renders weekday, day and month in the UI locale", () => {
    setLocale("fr-FR");
    const expected = at.toLocaleDateString("fr-FR", {
      weekday: "short",
      day: "numeric",
      month: "short",
    });
    expect(formatShortDate(at)).toBe(expected);
  });

  it("formatCalendarDate renders day, month and year in the UI locale (#6968)", () => {
    setLocale("de-DE");
    const expected = at.toLocaleDateString("de-DE", {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
    expect(formatCalendarDate(at.toISOString())).toBe(expected);
    expect(formatCalendarDate(null)).toBe("");
    expect(formatCalendarDate("not a date")).toBe("");
  });

  it("formatAbsoluteTime uses the UI locale", () => {
    setLocale("de-DE");
    expect(formatAbsoluteTime(at.toISOString())).toBe(at.toLocaleString("de-DE"));
  });
});

describe("truncate", () => {
  it("returns the string unchanged when within the limit", () => {
    expect(truncate("hello", 10)).toBe("hello");
    expect(truncate("hello", 5)).toBe("hello");
  });

  it("truncates with an ellipsis when over the limit", () => {
    expect(truncate("hello world", 5)).toBe("hell…");
  });

  it("defaults to a max length of 60", () => {
    const long = "x".repeat(70);
    expect(truncate(long)).toBe("x".repeat(59) + "…");
    expect(truncate("x".repeat(60))).toBe("x".repeat(60));
  });
});
