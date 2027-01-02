/**
 * Shortcut hints in tooltips/labels come from the keybinding service (#4374):
 * they show the effective binding for the current platform —
 * including a user override — and drop the hint when the action is unbound.
 */
import { buildCommands } from "./commands";
import { parseKeybindingEnvelope } from "./keybindingIo";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_BINDINGS,
  clearOverrides,
  formatBindingForDisplay,
  formatComboForDisplay,
  getActionAccelerator,
  getOverrides,
  modKeyAccelerator,
  processKeyEvent,
  setOverrides,
  setOverride,
  unbindAction,
  withActionAccelerator,
} from "./keybindings";

const originalUserAgent = Object.getOwnPropertyDescriptor(window.navigator, "userAgent");

function setUserAgent(ua: string): void {
  Object.defineProperty(window.navigator, "userAgent", { configurable: true, get: () => ua });
}

afterEach(() => {
  clearOverrides();
  if (originalUserAgent) Object.defineProperty(window.navigator, "userAgent", originalUserAgent);
  else delete (window.navigator as { userAgent?: string }).userAgent;
});

describe("bindings made before macros became automations (#5818)", () => {
  /** An exported keybindings file of an older build. */
  const OLD_FILE = JSON.stringify({
    version: 1,
    bindings: [
      { action: "toggle-macro-recording", key: "Ctrl+Alt+R" },
      { action: "play-macro", key: "Ctrl+Alt+P" },
    ],
  });
  const press = (key: string) =>
    processKeyEvent(new KeyboardEvent("keydown", { key, ctrlKey: true, altKey: true }));

  it.each([
    ["the stored settings", () => JSON.parse(OLD_FILE).bindings],
    ["an exported file", () => parseKeybindingEnvelope(OLD_FILE)],
  ])("still work from %s", (_name, read) => {
    setOverrides(read());
    expect(press("r")).toBe("toggle-macro-recording");
    expect(press("p")).toBe("play-macro");
    expect(getActionAccelerator("play-macro")).not.toBe("");
  });

  it("run what they ran, under the new names", () => {
    setOverrides(JSON.parse(OLD_FILE).bindings);
    const commands = new Map(buildCommands().map((c) => [c.id, c]));
    expect(commands.get("toggle-macro-recording")?.label).toBe("Record automation");
    expect(commands.get("play-macro")?.label).toBe("Run automation…");
    expect(commands.get("play-macro")?.accelerator).toBeTruthy();
  });
});

describe("withActionAccelerator", () => {
  it("shows the Win/Linux default (Ctrl+Shift+B, not the tmux prefix Ctrl+B)", () => {
    setUserAgent("Mozilla/5.0 (X11; Linux x86_64)");
    expect(withActionAccelerator("Toggle Sidebar", "toggle-sidebar")).toBe(
      "Toggle Sidebar (Ctrl+Shift+B)"
    );
  });

  it("shows the macOS default with Cmd", () => {
    setUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)");
    expect(withActionAccelerator("New Tab Group", "new-tab-group")).toBe(
      "New Tab Group (Shift+Cmd+T)"
    );
  });

  it("names the Close panel default on every platform (#5779)", () => {
    setUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)");
    expect(withActionAccelerator("Close panel", "close-panel")).toBe("Close panel (Option+Cmd+W)");
    setUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
    expect(withActionAccelerator("Close panel", "close-panel")).toBe("Close panel (Shift+Alt+W)");
    setUserAgent("Mozilla/5.0 (X11; Linux x86_64)");
    expect(withActionAccelerator("Close panel", "close-panel")).toBe("Close panel (Shift+Alt+W)");
  });

  it("shows no hint for logging or play until the user binds one (#5779)", () => {
    expect(withActionAccelerator("Log session output", "toggle-session-logging")).toBe(
      "Log session output"
    );
    setOverride("play-macro", { key: "F5", ctrl: true });
    expect(withActionAccelerator("Run automation…", "play-macro")).toBe(
      "Run automation… (Ctrl+F5)"
    );
  });

  it("reflects a user override", () => {
    setOverride("toggle-sidebar", { key: "F9" });
    expect(withActionAccelerator("Toggle Sidebar", "toggle-sidebar")).toBe("Toggle Sidebar (F9)");
  });

  it("omits the hint when the action is unbound or unknown", () => {
    unbindAction("toggle-sidebar");
    expect(withActionAccelerator("Toggle Sidebar", "toggle-sidebar")).toBe("Toggle Sidebar");
    expect(withActionAccelerator("Nothing", "no-such-action")).toBe("Nothing");
  });
});

describe("modKeyAccelerator", () => {
  it("uses Cmd on macOS and Ctrl elsewhere", () => {
    setUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)");
    expect(modKeyAccelerator("S")).toBe("Cmd+S");
    setUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
    expect(modKeyAccelerator("S")).toBe("Ctrl+S");
  });
});

describe("display formatting (#4598)", () => {
  const MAC_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";
  const WIN_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";
  const LINUX_UA = "Mozilla/5.0 (X11; Linux x86_64)";

  it("getActionAccelerator('toggle-sidebar') is Cmd+B on macOS", () => {
    setUserAgent(MAC_UA);
    expect(getActionAccelerator("toggle-sidebar")).toBe("Cmd+B");
  });

  it("getActionAccelerator('toggle-sidebar') is Ctrl+Shift+B on Windows and Linux", () => {
    // The Win/Linux default avoids the tmux prefix Ctrl+B (see DEFAULT_BINDINGS).
    setUserAgent(WIN_UA);
    expect(getActionAccelerator("toggle-sidebar")).toBe("Ctrl+Shift+B");
    setUserAgent(LINUX_UA);
    expect(getActionAccelerator("toggle-sidebar")).toBe("Ctrl+Shift+B");
  });

  it("New Tab Group renders primary modifier first per platform", () => {
    setUserAgent(MAC_UA);
    expect(getActionAccelerator("new-tab-group")).toBe("Shift+Cmd+T");
    setUserAgent(WIN_UA);
    expect(getActionAccelerator("new-tab-group")).toBe("Ctrl+Shift+T");
  });

  it("upper-cases a lower-case override letter on display", () => {
    setUserAgent(LINUX_UA);
    setOverrides([{ action: "toggle-sidebar", key: "Ctrl+Alt+b" }]);
    expect(getActionAccelerator("toggle-sidebar")).toBe("Ctrl+Alt+B");
  });

  it("orders modifiers in the platform convention", () => {
    const combo = { key: "x", ctrl: true, shift: true, alt: true, meta: true };
    expect(formatComboForDisplay(combo, true)).toBe("Ctrl+Option+Shift+Cmd+X");
    setUserAgent(WIN_UA);
    expect(formatComboForDisplay(combo, false)).toBe("Ctrl+Shift+Alt+Win+X");
  });

  it("leaves named keys and symbols alone", () => {
    expect(formatComboForDisplay({ key: "F1" }, false)).toBe("F1");
    expect(formatComboForDisplay({ key: "ArrowUp", ctrl: true }, false)).toBe("Ctrl+Up");
    expect(formatComboForDisplay({ key: " ", ctrl: true }, false)).toBe("Ctrl+Space");
    expect(formatComboForDisplay({ key: ",", meta: true }, true)).toBe("Cmd+,");
  });

  it("joins a chord's steps with a visible separator (#8406)", () => {
    expect(
      formatBindingForDisplay(
        [
          { key: "k", meta: true },
          { key: "s", meta: true },
        ],
        true
      )
    ).toBe("Cmd+K, then Cmd+S");
  });

  it("does not change the stored override string (byte-identical round-trip)", () => {
    setUserAgent(MAC_UA);
    const stored = [
      { action: "toggle-sidebar", key: "Shift+Cmd+b" },
      { action: "new-terminal", key: "Ctrl+k Ctrl+j" },
    ];
    setOverrides(stored);
    // Rendering must not leak into persistence.
    expect(getActionAccelerator("toggle-sidebar")).toBe("Shift+Cmd+B");
    expect(getOverrides()).toEqual(stored);
    expect(JSON.stringify(getOverrides())).toBe(JSON.stringify(stored));
  });
});

describe("the editor-save binding (#10066)", () => {
  it('is called "Save", since it saves every editor tab, not only files', () => {
    const binding = DEFAULT_BINDINGS.find((b) => b.action === "editor-save");
    expect(binding?.label).toBe("Save");
    // The old name still finds it in the palette and the Keyboard search.
    expect(binding?.formerLabels).toContain("Save file");
  });

  it("keeps its id, so a stored rebind still applies", () => {
    setOverrides([{ action: "editor-save", key: "Ctrl+Alt+K" }]);
    expect(getOverrides().map((o) => o.action)).toEqual(["editor-save"]);
    expect(getActionAccelerator("editor-save")).toMatch(/K$/);
  });
});

describe("the command-mark navigation bindings (#10231)", () => {
  it('say "command", as every other command-mark action does', () => {
    const prev = DEFAULT_BINDINGS.find((b) => b.action === "jump-prev-prompt");
    const next = DEFAULT_BINDINGS.find((b) => b.action === "jump-next-prompt");
    expect(prev?.label).toBe("Go to previous command");
    expect(next?.label).toBe("Go to next command");
    // The old names still find them in the palette and the Keyboard search.
    expect(prev?.formerLabels).toContain("Jump to previous prompt");
    expect(next?.formerLabels).toContain("Jump to next prompt");
  });

  it("keep their ids, so a stored rebind still applies", () => {
    setOverrides([{ action: "jump-prev-prompt", key: "Ctrl+Alt+K" }]);
    expect(getOverrides().map((o) => o.action)).toEqual(["jump-prev-prompt"]);
    expect(getActionAccelerator("jump-prev-prompt")).toMatch(/K$/);
    setOverrides([]);
  });
});
