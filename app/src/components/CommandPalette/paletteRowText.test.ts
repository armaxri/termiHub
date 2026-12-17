import { describe, it, expect } from "vitest";
import type { OpenTabPlace } from "@/store/openTabPlaces";
import type { Automation } from "@/types/generated/Automation";
import type { PaletteEntry } from "./paletteEntry";
import { automationTargetText, openTabHint, tabPlaceText } from "./paletteRowText";

const place = (where: string, current: boolean) => ({ where, current }) as OpenTabPlace;

type AutomationEntry = Extract<PaletteEntry, { kind: "automation" }>;

function automation(overrides: Partial<AutomationEntry> = {}, local = false): AutomationEntry {
  const steps = [{ kind: local ? "run-local-process" : "send-text" }];
  return {
    kind: "automation",
    key: "automation:a",
    label: "deploy",
    aliases: [],
    automationId: "a",
    automation: { steps } as unknown as Automation,
    triggersOff: false,
    blocked: null,
    blockedShort: null,
    notice: null,
    ...overrides,
  };
}

describe("tabPlaceText / openTabHint (#7930)", () => {
  it("says where an open tab is", () => {
    expect(tabPlaceText(place("Lab", false))).toBe("Lab");
    expect(tabPlaceText(place("Lab", true))).toBe("Current tab · Lab");
    expect(tabPlaceText(place("", true))).toBe("Current tab");
  });

  it("says what Enter does on a connection with an open tab", () => {
    expect(openTabHint(place("Lab", false))).toBe("Go to open tab · Lab");
    expect(openTabHint(place("", false))).toBe("Go to open tab");
    expect(openTabHint(place("Lab", true))).toBe("Open in the current tab");
  });
});

describe("automationTargetText (#6700)", () => {
  it("says where it runs", () => {
    expect(automationTargetText(automation(), "bash", true)).toBe("Run in bash");
    expect(automationTargetText(automation({}, true), "bash", true)).toBe("Run on this computer");
    expect(automationTargetText(automation(), null, true)).toBe("Run: asks where");
    expect(automationTargetText(automation(), null, false)).toBe("open a terminal first");
  });

  it("says why it cannot run, a notice and triggers off", () => {
    expect(
      automationTargetText(
        automation({ blocked: "long", blockedShort: "short", notice: "n", triggersOff: true }),
        "bash",
        true
      )
    ).toBe("Cannot run: short · triggers off");
    expect(automationTargetText(automation({ notice: "stops at x" }), "bash", true)).toBe(
      "Run in bash · stops at x"
    );
  });
});
