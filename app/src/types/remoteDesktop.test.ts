import { describe, it, expect } from "vitest";
import {
  SCALE_MODE_LABELS,
  dynamicResolutionStaysPut,
  effectiveScaleMode,
  isFixedResolution,
  scaleModesFor,
} from "./remoteDesktop";

describe("remote-desktop resolution helpers", () => {
  it("treats only resolutionMode 'fixed' as a fixed resolution", () => {
    expect(isFixedResolution({ resolutionMode: "fixed" })).toBe(true);
    expect(isFixedResolution({ resolutionMode: " Fixed " })).toBe(true);
    expect(isFixedResolution({ resolutionMode: "dynamic" })).toBe(false);
    // A connection saved before the option existed is dynamic.
    expect(isFixedResolution({ host: "h" })).toBe(false);
    expect(isFixedResolution({ resolutionMode: 1 })).toBe(false);
    // VNC's "server default" mode (#3463) is not fixed: the remote keeps the
    // server's size, and the backend ignores tab resizes itself.
    expect(isFixedResolution({ resolutionMode: "server" })).toBe(false);
  });

  it("offers Match Window only to dynamic sessions", () => {
    expect(scaleModesFor(false)).toEqual(["fit", "pixel", "match"]);
    expect(scaleModesFor(true)).toEqual(["fit", "pixel"]);
  });

  it("falls back from Match Window to Fit for a fixed session", () => {
    expect(effectiveScaleMode("match", true)).toBe("fit");
    expect(effectiveScaleMode("pixel", true)).toBe("pixel");
    expect(effectiveScaleMode("match", false)).toBe("match");
  });

  it("names every scale mode by the tab (#9448)", () => {
    expect(SCALE_MODE_LABELS).toEqual({
      fit: "Fit to tab",
      pixel: "1:1 pixel",
      match: "Resize remote to tab",
    });
  });

  it("knows when a Dynamic resolution will never resize (#9448)", () => {
    expect(dynamicResolutionStaysPut({ resolutionMode: "dynamic", scaleMode: "fit" })).toBe(true);
    expect(dynamicResolutionStaysPut({ resolutionMode: "dynamic", scaleMode: "pixel" })).toBe(true);
    expect(dynamicResolutionStaysPut({ resolutionMode: "dynamic" })).toBe(true);
    expect(dynamicResolutionStaysPut({ resolutionMode: "dynamic", scaleMode: "match" })).toBe(
      false
    );
    expect(dynamicResolutionStaysPut({ resolutionMode: "fixed", scaleMode: "fit" })).toBe(false);
    expect(dynamicResolutionStaysPut({ resolutionMode: "server", scaleMode: "fit" })).toBe(false);
    expect(
      dynamicResolutionStaysPut({ resolutionMode: "dynamic", scaleMode: "fit", monitors: "custom" })
    ).toBe(false);
    expect(
      dynamicResolutionStaysPut({ resolutionMode: "dynamic", scaleMode: "fit", monitors: "single" })
    ).toBe(true);
  });
});
