/** The Disk reading names the filesystem it measures (#9209). */
import { describe, it, expect } from "vitest";
import { diskLabel, diskMountName } from "./diskMount";

describe("diskMountName (#9209)", () => {
  it.each([
    ["/", "/"],
    ["/System/Volumes/Data", "Data"],
    ["C:\\", "C:"],
    ["d:/", "D:"],
    ["/home", "/home"],
  ])("names %s as %s", (mount, expected) => {
    expect(diskMountName(mount)).toBe(expected);
  });

  it("reads a missing mount (an older agent) as /", () => {
    expect(diskMountName(undefined)).toBe("/");
    expect(diskMountName(null)).toBe("/");
    expect(diskMountName("  ")).toBe("/");
  });

  it("labels the disk with its mount", () => {
    expect(diskLabel("/")).toBe("Disk (/)");
    expect(diskLabel("/System/Volumes/Data")).toBe("Disk (Data)");
  });
});
