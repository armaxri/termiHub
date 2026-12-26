import { describe, it, expect } from "vitest";
import {
  broadcastLabelOf,
  commandStateLabels,
  loggingLabelOf,
  maximizeLabelOf,
  pinLabelOf,
  recordLabelOf,
  runAutomationLabelOf,
  type CommandToggleState,
} from "./commandStateLabels";

const IDLE: CommandToggleState = {
  recording: false,
  runTarget: null,
  broadcasting: false,
  lastBroadcastScope: "all",
  logging: false,
  runningAutomation: null,
  pinned: false,
  maximized: false,
};

describe("recordLabelOf", () => {
  it("says what the record command does now", () => {
    expect(recordLabelOf(true, "bash")).toBe("Stop recording");
    expect(recordLabelOf(false, null)).toBe("Open a terminal and record");
    expect(recordLabelOf(false, "bash")).toBe("Start recording in bash");
  });
});

describe("broadcastLabelOf (#8734)", () => {
  it("names the scope a new broadcast starts with", () => {
    expect(broadcastLabelOf(false, "all")).toBe("Start broadcasting to all terminals");
    expect(broadcastLabelOf(false, "panel")).toBe("Start broadcasting to this panel");
  });

  it("asks for the scope instead of widening a remembered custom selection", () => {
    expect(broadcastLabelOf(false, "custom")).toBe("Start broadcasting input…");
  });

  it("says stop while broadcasting, whatever the scope", () => {
    expect(broadcastLabelOf(true, "all")).toBe("Stop broadcasting input");
    expect(broadcastLabelOf(true, "custom")).toBe("Stop broadcasting input");
  });
});

describe("loggingLabelOf (#8734)", () => {
  it("uses the toolbar menu's words", () => {
    expect(loggingLabelOf(false)).toBe("Log session output");
    expect(loggingLabelOf(true)).toBe("Stop logging output");
  });
});

describe("runAutomationLabelOf (#8734)", () => {
  it("opens the picker, or names the run it stops as its chip does", () => {
    expect(runAutomationLabelOf(null)).toBe("Run automation…");
    expect(runAutomationLabelOf("Stop “Deploy” (50 % typed)")).toBe("Stop “Deploy” (50 % typed)");
  });
});

describe("pinLabelOf (#8734)", () => {
  it("pins or unpins", () => {
    expect(pinLabelOf(false)).toBe("Pin tab");
    expect(pinLabelOf(true)).toBe("Unpin tab");
  });
});

describe("maximizeLabelOf (#8864)", () => {
  it("maximizes, or restores while maximized, and never says close", () => {
    expect(maximizeLabelOf(false)).toBe("Maximize panel");
    expect(maximizeLabelOf(true)).toBe("Restore panel");
    expect(maximizeLabelOf(true)).not.toMatch(/close/i);
  });
});

describe("commandStateLabels (#8734)", () => {
  it("labels every toggle command by its action id", () => {
    expect(commandStateLabels(IDLE)).toEqual({
      "toggle-macro-recording": "Open a terminal and record",
      "toggle-broadcast": "Start broadcasting to all terminals",
      "toggle-session-logging": "Log session output",
      "play-macro": "Run automation…",
      "toggle-pin-tab": "Pin tab",
      "zoom-panel": "Maximize panel",
    });
  });

  it("follows each toggle's state", () => {
    expect(
      commandStateLabels({
        recording: true,
        runTarget: "bash",
        broadcasting: true,
        lastBroadcastScope: "custom",
        logging: true,
        runningAutomation: "Stop “Health check” (step 2 of 3)",
        pinned: true,
        maximized: true,
      })
    ).toEqual({
      "toggle-macro-recording": "Stop recording",
      "toggle-broadcast": "Stop broadcasting input",
      "toggle-session-logging": "Stop logging output",
      "play-macro": "Stop “Health check” (step 2 of 3)",
      "toggle-pin-tab": "Unpin tab",
      "zoom-panel": "Restore panel",
    });
  });
});
