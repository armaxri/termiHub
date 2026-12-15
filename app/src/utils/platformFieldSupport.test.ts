import { describe, it, expect } from "vitest";
import { fieldPlatformLimitation } from "./platformFieldSupport";

describe("fieldPlatformLimitation", () => {
  // The rdp-sidecar plays rdpsnd audio on Linux through ALSA (#1772), so the
  // audio toggle is no longer blocked there (#6293).
  it("reports no limitation for RDP audio on any platform", () => {
    expect(fieldPlatformLimitation("audioRedirection", "linux")).toBeNull();
    expect(fieldPlatformLimitation("audioRedirection", "macos")).toBeNull();
    expect(fieldPlatformLimitation("audioRedirection", "windows")).toBeNull();
  });

  it("reports no limitation for unrelated fields on any platform", () => {
    expect(fieldPlatformLimitation("driveRedirection", "linux")).toBeNull();
    expect(fieldPlatformLimitation("host", "linux")).toBeNull();
  });

  it("ignores inherited object keys", () => {
    expect(fieldPlatformLimitation("constructor", "linux")).toBeNull();
    expect(fieldPlatformLimitation("__proto__", "linux")).toBeNull();
  });
});
