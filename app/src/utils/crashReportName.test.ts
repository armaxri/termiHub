import { describe, expect, it } from "vitest";
import { crashReportTime } from "./crashReportName";

describe("crashReportTime (#7020)", () => {
  it("reads the UTC time out of a crash report's file name", () => {
    expect(crashReportTime("crash-20260926T120102Z-4242.txt")).toBe("2026-09-26T12:01:02Z");
  });

  it("returns null for a name that is not a crash report", () => {
    expect(crashReportTime("notes.txt")).toBeNull();
    expect(crashReportTime("crash-2026-4242.txt")).toBeNull();
  });
});
