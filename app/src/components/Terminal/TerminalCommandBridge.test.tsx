/**
 * Tests for the terminal command bridge.
 *
 * The bridge listens for the `termihub:*` DOM events that palette/keyboard
 * callers dispatch from outside the terminal registry provider, and forwards
 * each to the matching registry method for the addressed tab. This guarantees a
 * command palette entry and its keyboard shortcut drive the identical handler.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { TerminalCommandBridge } from "./TerminalCommandBridge";
import { TERMINAL_NOTE_EVENT } from "@/services/serialLine";
import { toast } from "@/components/ui/Toast";

const registry = {
  clearTerminal: vi.fn(),
  resetTerminal: vi.fn(),
  focusTerminal: vi.fn(),
  copySelectionToClipboard: vi.fn(() => Promise.resolve()),
  pasteToTerminal: vi.fn(() => Promise.resolve()),
  selectAllInTerminal: vi.fn(),
  getTerminalHandles: vi.fn(),
};

vi.mock("./TerminalRegistry", () => ({
  useTerminalRegistry: () => registry,
}));

const tracker = {
  jumpToPreviousPrompt: vi.fn(() => true),
  jumpToNextPrompt: vi.fn(() => true),
  selectLastCommandOutput: vi.fn(() => true),
  lastCommand: vi.fn((): object | null => lastCommand),
  getCommandOutput: vi.fn((): string | null => "last output\nsecond line"),
};
const lastCommand = { exitCode: 0 };
const trackers = new Map<string, typeof tracker>([["tab-marks", tracker]]);

vi.mock("@/services/commandMarks", () => ({
  getCommandMarkTracker: (tabId: string) => trackers.get(tabId),
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(React.createElement(TerminalCommandBridge));
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function dispatch(eventName: string, tabId: string) {
  act(() => {
    window.dispatchEvent(new CustomEvent(eventName, { detail: { tabId } }));
  });
}

describe("TerminalCommandBridge", () => {
  it("routes clipboard events to the matching registry method for the tab", () => {
    dispatch("termihub:copy-selection", "tab-1");
    expect(registry.copySelectionToClipboard).toHaveBeenCalledWith("tab-1");

    dispatch("termihub:paste", "tab-2");
    expect(registry.pasteToTerminal).toHaveBeenCalledWith("tab-2");

    dispatch("termihub:select-all", "tab-3");
    expect(registry.selectAllInTerminal).toHaveBeenCalledWith("tab-3");
  });

  it("still routes the pre-existing clear/focus events", () => {
    dispatch("termihub:clear-terminal", "tab-4");
    expect(registry.clearTerminal).toHaveBeenCalledWith("tab-4");

    dispatch("termihub:focus-terminal", "tab-5");
    expect(registry.focusTerminal).toHaveBeenCalledWith("tab-5");
  });

  it("routes the reset event to the registry's Reset for the tab (#8832)", () => {
    dispatch("termihub:reset-terminal", "tab-6");
    expect(registry.resetTerminal).toHaveBeenCalledWith("tab-6");
  });

  it("writes a note line, dimmed like the drop markers, into the tab (#6753)", () => {
    const xterm = { writeln: vi.fn() };
    registry.getTerminalHandles.mockImplementation((tabId: string) =>
      tabId === "tab-serial" ? { xterm } : undefined
    );
    act(() => {
      window.dispatchEvent(
        new CustomEvent(TERMINAL_NOTE_EVENT, {
          detail: { tabId: "tab-serial", text: "— break sent 12:04:31 —" },
        })
      );
      // A tab that is gone gets nothing, and nothing throws.
      window.dispatchEvent(
        new CustomEvent(TERMINAL_NOTE_EVENT, { detail: { tabId: "gone", text: "x" } })
      );
    });
    expect(xterm.writeln).toHaveBeenCalledTimes(1);
    expect(xterm.writeln).toHaveBeenCalledWith("\r\n\x1b[90m— break sent 12:04:31 —\x1b[0m");
  });

  it("ignores events with no tabId", () => {
    act(() => {
      window.dispatchEvent(new CustomEvent("termihub:paste", { detail: { tabId: "" } }));
    });
    expect(registry.pasteToTerminal).not.toHaveBeenCalled();
  });

  describe("OSC 133 command-mark events (#3415)", () => {
    it("route prompt navigation and output selection to the tab's tracker", () => {
      dispatch("termihub:jump-prev-prompt", "tab-marks");
      expect(tracker.jumpToPreviousPrompt).toHaveBeenCalledTimes(1);

      dispatch("termihub:jump-next-prompt", "tab-marks");
      expect(tracker.jumpToNextPrompt).toHaveBeenCalledTimes(1);

      dispatch("termihub:select-last-command-output", "tab-marks");
      expect(tracker.selectLastCommandOutput).toHaveBeenCalledTimes(1);
    });

    it("copies the last command's output to the OS clipboard and says so (#9862)", async () => {
      const success = vi.spyOn(toast, "success");
      dispatch("termihub:copy-last-command-output", "tab-marks");
      await act(async () => {});
      expect(tracker.getCommandOutput).toHaveBeenCalledWith(lastCommand);
      expect(writeText).toHaveBeenCalledWith("last output\nsecond line");
      expect(success).toHaveBeenCalledWith("Copied 2 lines");
    });

    it("says the last command printed nothing, and copies nothing (#9862)", async () => {
      const info = vi.spyOn(toast, "info");
      tracker.getCommandOutput.mockReturnValueOnce(null);
      dispatch("termihub:copy-last-command-output", "tab-marks");
      await act(async () => {});
      expect(writeText).not.toHaveBeenCalled();
      expect(info).toHaveBeenCalledWith("The last command printed nothing");
    });

    it("says no command has finished yet, and copies nothing (#9862)", async () => {
      const info = vi.spyOn(toast, "info");
      tracker.lastCommand.mockReturnValueOnce(null);
      dispatch("termihub:copy-last-command-output", "tab-marks");
      await act(async () => {});
      expect(writeText).not.toHaveBeenCalled();
      expect(info).toHaveBeenCalledWith("No command has finished yet");
    });

    it("reports a failed clipboard write instead of rejecting (#9862)", async () => {
      const failure = vi.spyOn(toast, "failure");
      vi.mocked(writeText).mockRejectedValueOnce(new Error("clipboard busy"));
      dispatch("termihub:copy-last-command-output", "tab-marks");
      await act(async () => {});
      expect(failure).toHaveBeenCalledWith({
        title: "Couldn't copy the command output",
        reason: expect.any(Error),
      });
    });

    it("is a no-op for a tab without a tracker", () => {
      expect(() => dispatch("termihub:jump-prev-prompt", "tab-unknown")).not.toThrow();
      expect(() => dispatch("termihub:copy-last-command-output", "tab-unknown")).not.toThrow();
      expect(tracker.jumpToPreviousPrompt).not.toHaveBeenCalled();
    });
  });
});
