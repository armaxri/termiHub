/** The transfer view's pane switch keys (#7175). */
import { describe, it, expect } from "vitest";
import { paneSwitchTarget } from "./paneSwitch";

describe("paneSwitchTarget (#7175)", () => {
  const ev = (
    key: string,
    mods: Partial<Record<"ctrlKey" | "metaKey" | "altKey" | "shiftKey", boolean>> = {}
  ) => ({
    key,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    ...mods,
  });

  it("maps plain ← to the local pane and → to the remote pane", () => {
    expect(paneSwitchTarget(ev("ArrowRight"), "local")).toBe("remote");
    expect(paneSwitchTarget(ev("ArrowLeft"), "remote")).toBe("local");
  });

  it("returns null for the pane itself, other keys and modified arrows", () => {
    expect(paneSwitchTarget(ev("ArrowLeft"), "local")).toBeNull();
    expect(paneSwitchTarget(ev("ArrowRight"), "remote")).toBeNull();
    expect(paneSwitchTarget(ev("ArrowDown"), "local")).toBeNull();
    for (const mod of ["ctrlKey", "metaKey", "altKey", "shiftKey"] as const) {
      expect(paneSwitchTarget(ev("ArrowRight", { [mod]: true }), "local")).toBeNull();
    }
  });
});
