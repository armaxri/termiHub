import { afterEach, describe, expect, it } from "vitest";
import { actionLabel, actionMenuEntry, actionTitle } from "./actionLabel";
import { clearOverrides, getDefaultBindings, setOverride } from "./keybindings";
import { buildCommands } from "./commands";
import { shortcutSearchText } from "@/components/Settings/shortcutSearch";

afterEach(() => clearOverrides());

describe("actionLabel (#8735)", () => {
  it("names each action of the review once, verb first", () => {
    expect(actionLabel("split-right")).toBe("Split right");
    expect(actionLabel("split-down")).toBe("Split down");
    expect(actionLabel("merge-panel")).toBe("Merge panels");
    expect(actionLabel("find-in-terminal")).toBe("Find in terminal");
    expect(actionLabel("toggle-session-logging")).toBe("Log session output");
    expect(actionLabel("toggle-broadcast")).toBe("Broadcast input");
    expect(actionLabel("toggle-macro-recording")).toBe("Record automation");
    expect(actionLabel("toggle-pin-tab")).toBe("Pin or unpin tab");
    expect(actionLabel("move-tab-to-new-window")).toBe("Move tab to new window");
    expect(actionLabel("close-tab-group")).toBe("Close tab group");
  });

  it("is the name Settings ▸ Keyboard and the palette show", () => {
    for (const binding of getDefaultBindings()) {
      expect(actionLabel(binding.action)).toBe(binding.displayLabel ?? binding.label);
    }
    for (const command of buildCommands()) {
      if (getDefaultBindings().some((b) => b.action === command.id)) {
        expect(command.label).toBe(actionLabel(command.id));
      }
    }
  });

  it("says what a toggle does now when given the state its name is made from", () => {
    expect(actionLabel("toggle-pin-tab", { pinned: true })).toBe("Unpin tab");
    expect(actionLabel("toggle-pin-tab", { pinned: false })).toBe("Pin tab");
    expect(actionLabel("toggle-broadcast", { broadcasting: true })).toBe("Stop broadcasting input");
    expect(actionLabel("toggle-broadcast", { broadcasting: false })).toBe(
      "Start broadcasting input…"
    );
    expect(
      actionLabel("toggle-broadcast", { broadcasting: false, lastBroadcastScope: "all" })
    ).toBe("Start broadcasting to all terminals");
    expect(actionLabel("toggle-session-logging", { logging: true })).toBe("Stop logging output");
    expect(actionLabel("toggle-macro-recording", { recording: false, runTarget: "bash" })).toBe(
      "Start recording in bash"
    );
    expect(actionLabel("toggle-macro-recording", { recording: true })).toBe("Stop recording");
    expect(actionLabel("play-macro", { runningAutomation: null })).toBe("Run automation…");
    expect(actionLabel("play-macro", { runningAutomation: "Stop “Deploy” (step 1 of 2)" })).toBe(
      "Stop “Deploy” (step 1 of 2)"
    );
  });

  it("keeps the base name when the state lacks the toggle's part", () => {
    expect(actionLabel("toggle-pin-tab", { logging: true })).toBe("Pin or unpin tab");
    expect(actionLabel("merge-panel", { pinned: true })).toBe("Merge panels");
  });

  it("returns an unknown action's id instead of an empty name", () => {
    expect(actionLabel("no-such-action")).toBe("no-such-action");
  });

  it("gives a tooltip and a menu entry the same name with the effective key", () => {
    setOverride("merge-panel", { key: "m", ctrl: true, alt: true });
    expect(actionTitle("merge-panel")).toMatch(/^Merge panels \(.+M\)$/);
    expect(actionMenuEntry("merge-panel").label).toBe("Merge panels");
    expect(actionMenuEntry("merge-panel").shortcut).toMatch(/M$/);
    expect(actionTitle("move-tab-to-new-window")).toBe("Move tab to new window");
    expect(actionMenuEntry("move-tab-to-new-window").shortcut).toBeNull();
  });
});

describe("old names still find the action (#8735)", () => {
  const formerNames: Record<string, string> = {
    "merge-panel": "Merge panel into its neighbour",
    "toggle-session-logging": "Toggle session logging",
    "toggle-broadcast": "Toggle broadcast input",
    "toggle-macro-recording": "Record automation (start/stop)",
    "move-tab-to-new-window": "Move to new window",
    "split-right": "Split terminal right",
  };

  it("in the command palette", () => {
    const commands = buildCommands();
    for (const [action, former] of Object.entries(formerNames)) {
      const command = commands.find((c) => c.id === action);
      if (command) expect(command.aliases).toContain(former);
    }
  });

  it("in the Keyboard page's search", () => {
    for (const [action, former] of Object.entries(formerNames)) {
      const binding = getDefaultBindings().find((b) => b.action === action);
      expect(binding && shortcutSearchText(binding)).toContain(former);
    }
  });
});
