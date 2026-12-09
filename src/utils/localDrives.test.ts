import { describe, expect, it } from "vitest";
import type { LocalDrive } from "@/types/generated/LocalDrive";
import { driveKindName, driveMenuLabel, pathDriveLetter } from "./localDrives";

function drive(letter: string, over: Partial<LocalDrive> = {}): LocalDrive {
  return { path: `${letter}/`, letter, label: null, kind: "fixed", ...over };
}

describe("driveMenuLabel", () => {
  it("shows the volume label and the letter, like Explorer", () => {
    expect(driveMenuLabel(drive("C:", { label: "Windows" }))).toBe("Windows (C:)");
  });

  it("names the kind when the drive has no label", () => {
    expect(driveMenuLabel(drive("C:"))).toBe("Local Disk (C:)");
    expect(driveMenuLabel(drive("E:", { kind: "removable" }))).toBe("Removable Disk (E:)");
    expect(driveMenuLabel(drive("Z:", { kind: "network" }))).toBe("Network Drive (Z:)");
    expect(driveMenuLabel(drive("D:", { kind: "optical", label: "  " }))).toBe("CD/DVD Drive (D:)");
  });

  it("has a name for every kind", () => {
    for (const kind of [
      "fixed",
      "removable",
      "network",
      "optical",
      "ramDisk",
      "unknown",
    ] as const) {
      expect(driveKindName(kind)).not.toBe("");
    }
  });
});

describe("pathDriveLetter", () => {
  it("reads the drive of a local Windows path in either separator", () => {
    expect(pathDriveLetter("C:/Users/me")).toBe("C:");
    expect(pathDriveLetter("d:\\data")).toBe("D:");
    expect(pathDriveLetter("E:/")).toBe("E:");
    expect(pathDriveLetter("F:")).toBe("F:");
  });

  it("is null for UNC shares and POSIX paths", () => {
    expect(pathDriveLetter("//wsl$/Ubuntu/home")).toBeNull();
    expect(pathDriveLetter("/home/me")).toBeNull();
    expect(pathDriveLetter("C:foo")).toBeNull();
    expect(pathDriveLetter("")).toBeNull();
  });
});
