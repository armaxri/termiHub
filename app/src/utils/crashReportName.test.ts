import { describe, expect, it } from "vitest";
import {
  crashReportBuild,
  crashReportCause,
  crashReportLabel,
  crashReportMeta,
  crashReportTime,
} from "./crashReportName";

describe("crashReportTime (#7020)", () => {
  it("reads the UTC time out of a crash report's file name", () => {
    expect(crashReportTime("crash-20260926T120102Z-4242.txt")).toBe("2026-09-26T12:01:02Z");
  });

  it("returns null for a name that is not a crash report", () => {
    expect(crashReportTime("notes.txt")).toBeNull();
    expect(crashReportTime("crash-2026-4242.txt")).toBeNull();
  });
});

const REPORT = [
  "termiHub crash report",
  "=====================",
  "app:       termihub",
  "version:   0.1.0",
  "commit:    1a2b3c4d5e6f7a8b",
  "os:        macos (unix, aarch64)",
  "time:      2026-12-24T18:02:11Z",
  "thread:    main",
  "",
  "message:",
  "version: 9.9.9 (in the panic message, not the header)",
].join("\n");

describe("crashReportMeta (#8573)", () => {
  it("reads the time and build from the report's header", () => {
    expect(crashReportMeta("other.txt", REPORT)).toEqual({
      time: "2026-12-24T18:02:11Z",
      version: "0.1.0",
      commit: "1a2b3c4d5e6f7a8b",
      os: "macos (unix, aarch64)",
    });
  });

  it("falls back to the file name's time while the text is not read", () => {
    expect(crashReportMeta("crash-20260926T120102Z-4242.txt", null)).toEqual({
      time: "2026-09-26T12:01:02Z",
      version: null,
      commit: null,
      os: null,
    });
  });

  it("treats 'unknown' and unparseable values as missing", () => {
    const text = "version:   0.1.0\ncommit:    unknown\ntime:      not a time\n";
    const meta = crashReportMeta("crash-20260926T120102Z-1.txt", text);
    expect(meta.commit).toBeNull();
    expect(meta.time).toBe("2026-09-26T12:01:02Z");
  });

  it("names a report by its local date and time, or its file name", () => {
    const meta = crashReportMeta("x.txt", REPORT);
    expect(crashReportLabel("x.txt", meta)).toMatch(/2026/);
    expect(crashReportLabel("x.txt", meta)).not.toBe("x.txt");
    expect(crashReportLabel("x.txt", crashReportMeta("x.txt", null))).toBe("x.txt");
  });

  it("sums up the build in one line", () => {
    expect(crashReportBuild(crashReportMeta("x.txt", REPORT))).toBe(
      "Version 0.1.0 · build 1a2b3c4d5 · macos (unix, aarch64)"
    );
    expect(crashReportBuild(crashReportMeta("x.txt", null))).toBeNull();
  });
});

describe("crashReportCause (#10197)", () => {
  const FULL = [
    "termiHub crash report",
    "=====================",
    "version:   0.1.0",
    "thread:    main",
    "location:  src/lib.rs:42:9",
    "image:     unknown",
    "",
    "message:",
    "called `Option::unwrap()` on a `None` value",
    "",
    "backtrace:",
    "   0: termihub::main",
  ].join("\n");

  it("reads where the crash happened and its message", () => {
    expect(crashReportCause(FULL)).toEqual({
      location: "src/lib.rs:42:9",
      message: "called `Option::unwrap()` on a `None` value",
    });
  });

  it("keeps a long message short", () => {
    const long = ["message:", ...Array.from({ length: 20 }, (_, i) => `line ${i}`), ""].join("\n");
    const message = crashReportCause(long).message ?? "";
    expect(message.split("\n").length).toBeLessThanOrEqual(6);
    expect(message).toContain("line 0");
    expect(message.endsWith("…")).toBe(true);
  });

  it("says nothing it does not know", () => {
    expect(crashReportCause("location:  unknown\n")).toEqual({ location: null, message: null });
  });
});
