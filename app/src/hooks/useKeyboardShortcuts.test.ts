import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, createElement } from "react";
import { createRoot, Root } from "react-dom/client";

vi.mock("@/services/keybindings", () => ({
  processKeyEvent: vi.fn(),
  onChordStateChange: vi.fn(),
  cancelChord: vi.fn(),
  eventMatchesSingleBinding: vi.fn(() => false),
  isShellReservedKey: vi.fn(() => false),
  isEventFromTerminal: vi.fn(() => false),
  firesOnlyInItsOwnView: (scope: string) =>
    scope === "remote-desktop" || scope === "file-browser" || scope === "editor",
  DEFAULT_BINDINGS: [],
  APP_COMMAND_BINDINGS: [],
  PALETTE_AGENT_BINDINGS: [],
  getDefaultBindings: () => [],
  formatBindingForDisplay: vi.fn(),
  getActionScope: vi.fn((action: string) => {
    if (
      action === "find-in-terminal" ||
      action === "clear-terminal" ||
      action === "jump-prev-prompt" ||
      action === "jump-next-prompt"
    ) {
      return "terminal";
    }
    if (action === "copy" || action === "paste" || action === "select-all") {
      return "editor-delegated";
    }
    if (
      action === "focus-next-region" ||
      action === "focus-prev-region" ||
      action === "show-shortcuts-outside-terminal"
    ) {
      return "yields-to-terminal";
    }
    return "global";
  }),
}));

vi.mock("@/services/landmarkFocus", () => ({
  cycleLandmarkFocus: vi.fn(() => null),
}));

vi.mock("@/services/workflowTriggers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/workflowTriggers")>()),
  matchHotkeyAutomation: vi.fn(() => null),
}));

vi.mock("@/services/storage", () => ({
  loadConnections: vi.fn(() =>
    Promise.resolve({ connections: [], folders: [], agents: [], externalErrors: [] })
  ),
  persistConnection: vi.fn(() => Promise.resolve()),
  removeConnection: vi.fn(() => Promise.resolve()),
  persistFolder: vi.fn(() => Promise.resolve()),
  removeFolder: vi.fn(() => Promise.resolve()),
  getSettings: vi.fn(() =>
    Promise.resolve({
      version: "1",
      externalConnectionFiles: [],
      powerMonitoringEnabled: true,
      fileBrowserEnabled: true,
    })
  ),
  saveSettings: vi.fn(() => Promise.resolve()),
  moveConnectionToFile: vi.fn(() => Promise.resolve()),
  reloadExternalConnections: vi.fn(() => Promise.resolve([])),
  getRecoveryWarnings: vi.fn(() => Promise.resolve([])),
}));

vi.mock("@/services/api", () => ({
  sftpOpen: vi.fn(),
  sftpClose: vi.fn(),
  sftpListDir: vi.fn(),
  localListDir: vi.fn(),
  vscodeAvailable: vi.fn(() => Promise.resolve(false)),
}));

import {
  processKeyEvent,
  cancelChord,
  isShellReservedKey,
  isEventFromTerminal,
} from "@/services/keybindings";
import { matchHotkeyAutomation } from "@/services/workflowTriggers";
import { cycleLandmarkFocus } from "@/services/landmarkFocus";
import { useAppStore } from "@/store/appStore";
import { CONTEXT_COMMANDS } from "@/services/contextCommands";
import { getAllLeaves } from "@/utils/panelTree";
import { useKeyboardShortcuts } from "./useKeyboardShortcuts";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { layoutState } from "@/test/layoutState";

setupSettingsRegion();

const mockProcessKeyEvent = vi.mocked(processKeyEvent);
const mockCancelChord = vi.mocked(cancelChord);
const mockIsShellReservedKey = vi.mocked(isShellReservedKey);
const mockIsEventFromTerminal = vi.mocked(isEventFromTerminal);
const mockMatchHotkey = vi.mocked(matchHotkeyAutomation);

function KeyboardHarness() {
  useKeyboardShortcuts();
  return null;
}

/** Fire a synthetic keydown and return whether default was prevented. */
function fireKey(key: string, opts: Partial<KeyboardEventInit> = {}): boolean {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...opts });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

describe("useKeyboardShortcuts", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.clearAllMocks();
    // Reset implementations: pass-through mocks default to "do nothing" so
    // each test starts with shortcuts dispatched normally.
    mockIsEventFromTerminal.mockReturnValue(false);
    mockIsShellReservedKey.mockReturnValue(false);
    mockMatchHotkey.mockReturnValue(null);
    useAppStore.setState(useAppStore.getInitialState());
    // split-right/-down assert the split synchronously; pin to the local reducer
    // (the retained resilience fallback) since the mutation cut (#2184) makes the
    // intent path async by default. Intent path covered in appStore.layoutBridge.test.ts.
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  describe("lifecycle", () => {
    it("registers keydown listener on mount", () => {
      const addSpy = vi.spyOn(window, "addEventListener");

      act(() => {
        root.render(createElement(KeyboardHarness));
      });

      expect(addSpy).toHaveBeenCalledWith("keydown", expect.any(Function));
      addSpy.mockRestore();
    });

    it("removes keydown listener and cancels chord on unmount", () => {
      const removeSpy = vi.spyOn(window, "removeEventListener");
      act(() => {
        root.render(createElement(KeyboardHarness));
      });

      act(() => root.unmount());
      root = createRoot(container);

      expect(removeSpy).toHaveBeenCalledWith("keydown", expect.any(Function));
      expect(mockCancelChord).toHaveBeenCalled();
      removeSpy.mockRestore();
    });
  });

  describe("no action when processKeyEvent returns null/undefined", () => {
    it("does not prevent default when no action returned", () => {
      act(() => {
        root.render(createElement(KeyboardHarness));
      });
      mockProcessKeyEvent.mockReturnValue(null);

      const prevented = fireKey("a");

      expect(prevented).toBe(false);
    });
  });

  describe("workflow hotkey triggers", () => {
    it("runs the matched workflow and prevents default when no app action matched", () => {
      const runAutomation = vi.fn(() => Promise.resolve());
      useAppStore.setState({ runAutomation });
      act(() => {
        root.render(createElement(KeyboardHarness));
      });
      mockProcessKeyEvent.mockReturnValue(null);
      mockMatchHotkey.mockReturnValue("wf-1");

      const prevented = fireKey("h", { ctrlKey: true, altKey: true });

      expect(runAutomation).toHaveBeenCalledWith("wf-1", { origin: "hotkey" });
      expect(prevented).toBe(true);
    });

    it("does not run a workflow when an app action matched the key", () => {
      const runAutomation = vi.fn(() => Promise.resolve());
      useAppStore.setState({ runAutomation });
      act(() => {
        root.render(createElement(KeyboardHarness));
      });
      // An app action matched — the workflow-hotkey fallback must not be consulted.
      mockProcessKeyEvent.mockReturnValue("toggle-sidebar");
      mockMatchHotkey.mockReturnValue("wf-1");

      fireKey("b", { metaKey: true });

      expect(runAutomation).not.toHaveBeenCalled();
      expect(mockMatchHotkey).not.toHaveBeenCalled();
    });
  });

  describe("chord-pending", () => {
    it("prevents default when chord-pending is returned", () => {
      act(() => {
        root.render(createElement(KeyboardHarness));
      });
      mockProcessKeyEvent.mockReturnValue("chord-pending");

      const prevented = fireKey("ctrl");

      expect(prevented).toBe(true);
    });
  });

  describe("terminal-focus pass-through", () => {
    it("skips dispatch when terminal focused, key is shell-reserved, and passthrough enabled (default)", () => {
      act(() => {
        root.render(createElement(KeyboardHarness));
      });
      mockIsEventFromTerminal.mockReturnValue(true);
      mockIsShellReservedKey.mockReturnValue(true);

      fireKey("w", { ctrlKey: true });

      // processKeyEvent must NOT be called when we pass the key through.
      expect(mockProcessKeyEvent).not.toHaveBeenCalled();
    });

    it("dispatches normally when terminal is not focused", () => {
      act(() => {
        root.render(createElement(KeyboardHarness));
      });
      mockIsEventFromTerminal.mockReturnValue(false);
      mockIsShellReservedKey.mockReturnValue(true);
      mockProcessKeyEvent.mockReturnValue(null);

      fireKey("w", { ctrlKey: true });

      expect(mockProcessKeyEvent).toHaveBeenCalled();
    });

    it("dispatches normally when key is not shell-reserved", () => {
      act(() => {
        root.render(createElement(KeyboardHarness));
      });
      mockIsEventFromTerminal.mockReturnValue(true);
      mockIsShellReservedKey.mockReturnValue(false);
      mockProcessKeyEvent.mockReturnValue(null);

      fireKey("W", { ctrlKey: true, shiftKey: true });

      expect(mockProcessKeyEvent).toHaveBeenCalled();
    });

    it("dispatches normally when passthrough is explicitly disabled in settings (MT-KB-12)", () => {
      seedSettings({ terminalKeyPassthrough: false });
      act(() => {
        root.render(createElement(KeyboardHarness));
      });
      mockIsEventFromTerminal.mockReturnValue(true);
      mockIsShellReservedKey.mockReturnValue(true);
      mockProcessKeyEvent.mockReturnValue(null);

      fireKey("w", { ctrlKey: true });

      expect(mockProcessKeyEvent).toHaveBeenCalled();
    });
  });

  describe("landmark focus cycling (#4773)", () => {
    it("cycles forward on focus-next-region and consumes the key", () => {
      act(() => {
        root.render(createElement(KeyboardHarness));
      });
      mockProcessKeyEvent.mockReturnValue("focus-next-region");

      expect(fireKey("F6")).toBe(true);
      expect(vi.mocked(cycleLandmarkFocus)).toHaveBeenCalledWith(1);
    });

    it("cycles backward on focus-prev-region and consumes the key", () => {
      act(() => {
        root.render(createElement(KeyboardHarness));
      });
      mockProcessKeyEvent.mockReturnValue("focus-prev-region");

      expect(fireKey("F6", { shiftKey: true })).toBe(true);
      expect(vi.mocked(cycleLandmarkFocus)).toHaveBeenCalledWith(-1);
    });

    it("leaves F6 to a focused terminal: no focus move, key not consumed", () => {
      act(() => {
        root.render(createElement(KeyboardHarness));
      });
      mockIsEventFromTerminal.mockReturnValue(true);
      mockProcessKeyEvent.mockReturnValue("focus-next-region");

      expect(fireKey("F6")).toBe(false);
      expect(vi.mocked(cycleLandmarkFocus)).not.toHaveBeenCalled();
    });

    it("cycles on Ctrl+F6 from a focused terminal", () => {
      act(() => {
        root.render(createElement(KeyboardHarness));
      });
      mockIsEventFromTerminal.mockReturnValue(true);
      mockProcessKeyEvent.mockReturnValue("focus-next-region-anywhere");

      expect(fireKey("F6", { ctrlKey: true })).toBe(true);
      expect(vi.mocked(cycleLandmarkFocus)).toHaveBeenCalledWith(1);
    });

    it("cycles backward on Ctrl+Shift+F6 from a focused terminal", () => {
      act(() => {
        root.render(createElement(KeyboardHarness));
      });
      mockIsEventFromTerminal.mockReturnValue(true);
      mockProcessKeyEvent.mockReturnValue("focus-prev-region-anywhere");

      expect(fireKey("F6", { ctrlKey: true, shiftKey: true })).toBe(true);
      expect(vi.mocked(cycleLandmarkFocus)).toHaveBeenCalledWith(-1);
    });
  });

  describe("toggle-sidebar", () => {
    it("toggles the sidebar", () => {
      act(() => {
        root.render(createElement(KeyboardHarness));
      });
      mockProcessKeyEvent.mockReturnValue("toggle-sidebar");

      expect(useAppStore.getState().sidebarCollapsed).toBe(false);
      fireKey("b");
      expect(useAppStore.getState().sidebarCollapsed).toBe(true);
    });
  });

  describe("toggle-broadcast", () => {
    it("dispatches the store toggle and consumes the keystroke", () => {
      act(() => {
        root.render(createElement(KeyboardHarness));
      });
      const spy = vi.spyOn(useAppStore.getState(), "toggleBroadcast");
      // The key checks availability first (#9653); this is about where it goes.
      const available = vi
        .spyOn(CONTEXT_COMMANDS["toggle-broadcast"], "isAvailable")
        .mockReturnValue(true);
      mockProcessKeyEvent.mockReturnValue("toggle-broadcast");

      const prevented = fireKey("B", { altKey: true, shiftKey: true });

      expect(spy).toHaveBeenCalledTimes(1);
      // The shortcut keystroke is consumed so it never reaches the terminal and
      // is therefore never itself broadcast (chord-safety, #1958).
      expect(prevented).toBe(true);
      spy.mockRestore();
      available.mockRestore();
    });
  });

  describe("new-terminal", () => {
    it("adds a new local terminal tab", () => {
      act(() => {
        root.render(createElement(KeyboardHarness));
      });
      mockProcessKeyEvent.mockReturnValue("new-terminal");

      const before = getAllLeaves(layoutState().rootPanel)[0].tabs.length;
      fireKey("t");
      const after = getAllLeaves(layoutState().rootPanel)[0].tabs.length;

      expect(after).toBe(before + 1);
    });
  });

  describe("close-tab", () => {
    it("opens the live-session confirm instead of closing a live tab when the setting is enabled (default)", () => {
      useAppStore.getState().addTab("Tab A", "local");
      const panel = getAllLeaves(layoutState().rootPanel)[0];
      useAppStore.getState().setActivePanel(panel.id);

      act(() => {
        root.render(createElement(KeyboardHarness));
      });
      mockProcessKeyEvent.mockReturnValue("close-tab");

      fireKey("w");

      // The tab must NOT be closed yet — the shared live-session dialog (the
      // same one the tab X raises, #5189) should be open instead.
      expect(getAllLeaves(layoutState().rootPanel)[0].tabs).toHaveLength(1);
      const confirm = useAppStore.getState().pendingSessionCloseConfirm;
      expect(confirm).not.toBeNull();
      expect(confirm?.kind).toBe("tab");
      if (confirm?.kind === "tab") {
        expect(confirm.tabId).toBe(panel.activeTabId);
        expect(confirm.panelId).toBe(panel.id);
        expect(confirm.label).toBe("Tab A");
      }
    });

    it("closes the active tab immediately when the confirm setting is disabled", () => {
      useAppStore.getState().addTab("Tab A", "local");
      const panelId = getAllLeaves(layoutState().rootPanel)[0].id;
      useAppStore.getState().setActivePanel(panelId);
      seedSettings({ closeLiveSessionConfirm: "pointer" });

      act(() => {
        root.render(createElement(KeyboardHarness));
      });
      mockProcessKeyEvent.mockReturnValue("close-tab");

      fireKey("w");

      expect(getAllLeaves(layoutState().rootPanel)[0].tabs).toHaveLength(0);
      expect(useAppStore.getState().pendingShortcutCloseConfirm).toBeNull();
    });
  });

  describe("close-tab-group", () => {
    it("opens the confirmation dialog instead of closing immediately when the setting is 'always'", () => {
      seedSettings({ closeLiveSessionConfirm: "always" });
      useAppStore.getState().addTabGroup();
      const groups = layoutState().tabGroups;
      const activeId = layoutState().activeTabGroupId;
      const activeGroup = groups.find((g) => g.id === activeId)!;

      act(() => {
        root.render(createElement(KeyboardHarness));
      });
      mockProcessKeyEvent.mockReturnValue("close-tab-group");

      const groupsBefore = layoutState().tabGroups.length;
      fireKey("F4");

      expect(layoutState().tabGroups).toHaveLength(groupsBefore);
      const confirm = useAppStore.getState().pendingShortcutCloseConfirm;
      expect(confirm).not.toBeNull();
      expect(confirm?.kind).toBe("tab-group");
      if (confirm?.kind === "tab-group") {
        expect(confirm.tabGroupId).toBe(activeGroup.id);
      }
    });

    it("closes the tab group immediately when the confirm setting is disabled", () => {
      useAppStore.getState().addTabGroup();
      const groupsBefore = layoutState().tabGroups.length;
      seedSettings({ closeLiveSessionConfirm: "pointer" });

      act(() => {
        root.render(createElement(KeyboardHarness));
      });
      mockProcessKeyEvent.mockReturnValue("close-tab-group");

      fireKey("F4");

      expect(layoutState().tabGroups).toHaveLength(groupsBefore - 1);
      expect(useAppStore.getState().pendingShortcutCloseConfirm).toBeNull();
    });
  });

  describe("next-tab / prev-tab", () => {
    it("cycles to the next tab", () => {
      useAppStore.getState().addTab("Tab A", "local");
      useAppStore.getState().addTab("Tab B", "local");
      const panel = getAllLeaves(layoutState().rootPanel)[0];
      const tabA = panel.tabs[0];
      const tabB = panel.tabs[1];
      useAppStore.getState().setActiveTab(tabA.id, panel.id);

      act(() => {
        root.render(createElement(KeyboardHarness));
      });
      mockProcessKeyEvent.mockReturnValue("next-tab");

      fireKey("ArrowRight");

      const activeId = getAllLeaves(layoutState().rootPanel)[0].activeTabId;
      expect(activeId).toBe(tabB.id);
    });

    it("cycles to the previous tab", () => {
      useAppStore.getState().addTab("Tab A", "local");
      useAppStore.getState().addTab("Tab B", "local");
      const panel = getAllLeaves(layoutState().rootPanel)[0];
      const tabA = panel.tabs[0];
      const tabB = panel.tabs[1];
      useAppStore.getState().setActiveTab(tabB.id, panel.id);

      act(() => {
        root.render(createElement(KeyboardHarness));
      });
      mockProcessKeyEvent.mockReturnValue("prev-tab");

      fireKey("ArrowLeft");

      const activeId = getAllLeaves(layoutState().rootPanel)[0].activeTabId;
      expect(activeId).toBe(tabA.id);
    });

    it("wraps around from last tab to first on next-tab", () => {
      useAppStore.getState().addTab("Tab A", "local");
      useAppStore.getState().addTab("Tab B", "local");
      const panel = getAllLeaves(layoutState().rootPanel)[0];
      const tabA = panel.tabs[0];
      const tabB = panel.tabs[1];
      useAppStore.getState().setActiveTab(tabB.id, panel.id);

      act(() => {
        root.render(createElement(KeyboardHarness));
      });
      mockProcessKeyEvent.mockReturnValue("next-tab");

      fireKey("ArrowRight");

      const activeId = getAllLeaves(layoutState().rootPanel)[0].activeTabId;
      expect(activeId).toBe(tabA.id);
    });
  });

  describe("show-shortcuts", () => {
    it("opens the shortcuts overlay", () => {
      act(() => {
        root.render(createElement(KeyboardHarness));
      });
      mockProcessKeyEvent.mockReturnValue("show-shortcuts");

      expect(useAppStore.getState().shortcutsOverlayOpen).toBe(false);
      fireKey("?");
      expect(useAppStore.getState().shortcutsOverlayOpen).toBe(true);
    });

    it("opens the overlay on bare F1 outside a terminal", () => {
      act(() => {
        root.render(createElement(KeyboardHarness));
      });
      mockProcessKeyEvent.mockReturnValue("show-shortcuts-outside-terminal");

      expect(fireKey("F1")).toBe(true);
      expect(useAppStore.getState().shortcutsOverlayOpen).toBe(true);
    });

    it("leaves bare F1 to a focused terminal: no overlay, key not consumed (#5194)", () => {
      act(() => {
        root.render(createElement(KeyboardHarness));
      });
      mockIsEventFromTerminal.mockReturnValue(true);
      mockProcessKeyEvent.mockReturnValue("show-shortcuts-outside-terminal");

      expect(fireKey("F1")).toBe(false);
      expect(useAppStore.getState().shortcutsOverlayOpen).toBe(false);
    });

    it("opens the overlay on Ctrl+F1 from a focused terminal", () => {
      act(() => {
        root.render(createElement(KeyboardHarness));
      });
      mockIsEventFromTerminal.mockReturnValue(true);
      mockProcessKeyEvent.mockReturnValue("show-shortcuts");

      expect(fireKey("F1", { ctrlKey: true })).toBe(true);
      expect(useAppStore.getState().shortcutsOverlayOpen).toBe(true);
    });
  });

  describe("open-settings", () => {
    it("opens the settings tab", () => {
      act(() => {
        root.render(createElement(KeyboardHarness));
      });
      mockProcessKeyEvent.mockReturnValue("open-settings");

      fireKey(",");

      const leaves = getAllLeaves(layoutState().rootPanel);
      const settingsTab = leaves.flatMap((p) => p.tabs).find((t) => t.contentType === "settings");
      expect(settingsTab).toBeDefined();
    });
  });

  describe("split-right / split-down", () => {
    it("splits the panel horizontally on split-right", () => {
      act(() => {
        root.render(createElement(KeyboardHarness));
      });
      mockProcessKeyEvent.mockReturnValue("split-right");

      const before = getAllLeaves(layoutState().rootPanel).length;
      fireKey("\\");
      const after = getAllLeaves(layoutState().rootPanel).length;

      expect(after).toBe(before + 1);
    });
  });

  describe("clear-terminal", () => {
    it("dispatches termihub:clear-terminal custom event for the active tab", () => {
      useAppStore.getState().addTab("Shell", "local");
      const panel = getAllLeaves(layoutState().rootPanel)[0];
      useAppStore.getState().setActivePanel(panel.id);

      act(() => {
        root.render(createElement(KeyboardHarness));
      });
      mockProcessKeyEvent.mockReturnValue("clear-terminal");

      const events: CustomEvent[] = [];
      window.addEventListener("termihub:clear-terminal", (e) => events.push(e as CustomEvent));

      fireKey("k");

      expect(events).toHaveLength(1);
      expect(events[0].detail.tabId).toBeDefined();
    });
  });

  describe("prompt navigation from a focused terminal (#4914)", () => {
    /**
     * Fire a keydown from inside xterm's hidden helper <textarea>, which is
     * where a real focused terminal's keystrokes originate.
     */
    function fireKeyFromXterm(key: string, opts: Partial<KeyboardEventInit> = {}): boolean {
      const xterm = document.createElement("div");
      xterm.className = "xterm";
      const textarea = document.createElement("textarea");
      textarea.className = "xterm-helper-textarea";
      xterm.appendChild(textarea);
      document.body.appendChild(xterm);
      try {
        const event = new KeyboardEvent("keydown", {
          key,
          bubbles: true,
          cancelable: true,
          ...opts,
        });
        textarea.dispatchEvent(event);
        return event.defaultPrevented;
      } finally {
        xterm.remove();
      }
    }

    beforeEach(() => {
      useAppStore.getState().addTab("Shell", "local");
      const panel = getAllLeaves(layoutState().rootPanel)[0];
      useAppStore.getState().setActivePanel(panel.id);
      mockIsEventFromTerminal.mockReturnValue(true);
    });

    it.each([
      ["jump-prev-prompt", "ArrowUp"],
      ["jump-next-prompt", "ArrowDown"],
    ])("runs %s on Cmd+%s typed into the terminal", (action, key) => {
      act(() => {
        root.render(createElement(KeyboardHarness));
      });
      mockProcessKeyEvent.mockReturnValue(action);
      // As if the shell sent prompt marks: the key checks them first (#9653).
      const marks = vi.spyOn(CONTEXT_COMMANDS[action], "isAvailable").mockReturnValue(true);

      const events: CustomEvent[] = [];
      const listener = (e: Event) => events.push(e as CustomEvent);
      window.addEventListener(`termihub:${action}`, listener);
      try {
        const prevented = fireKeyFromXterm(key, { metaKey: true });

        expect(prevented).toBe(true);
        expect(events).toHaveLength(1);
        expect(events[0].detail.tabId).toBeDefined();
      } finally {
        window.removeEventListener(`termihub:${action}`, listener);
        marks.mockRestore();
      }
    });

    it("leaves editor-delegated paste to the terminal's own key router", () => {
      act(() => {
        root.render(createElement(KeyboardHarness));
      });
      mockProcessKeyEvent.mockReturnValue("paste");

      const events: Event[] = [];
      const listener = (e: Event) => events.push(e);
      window.addEventListener("termihub:paste", listener);
      try {
        fireKeyFromXterm("v", { metaKey: true });
        expect(events).toHaveLength(0);
      } finally {
        window.removeEventListener("termihub:paste", listener);
      }
    });
  });

  describe("context-aware routing (scope gate)", () => {
    /** Add a tab of the given content type and make it the active tab/panel. */
    function addActiveTab(contentType: "terminal" | "editor"): void {
      const id = useAppStore.getState().addTab("Tab", "local", undefined, { contentType });
      const panel = getAllLeaves(layoutState().rootPanel).find((p) =>
        p.tabs.some((t) => t.id === id)
      )!;
      useAppStore.getState().setActivePanel(panel.id);
      useAppStore.getState().setActiveTab(id, panel.id);
    }

    it("does NOT swallow find-in-terminal on an editor tab (regression for #787, MT-KB-13)", () => {
      addActiveTab("editor");
      const openSpy = vi.spyOn(useAppStore.getState(), "openTerminalSearch");

      act(() => {
        root.render(createElement(KeyboardHarness));
      });
      mockProcessKeyEvent.mockReturnValue("find-in-terminal");

      const prevented = fireKey("f", { metaKey: true });

      // The global handler must step aside so Monaco receives Cmd+F natively.
      expect(prevented).toBe(false);
      expect(openSpy).not.toHaveBeenCalled();
    });

    it("opens the terminal search bar for find-in-terminal on a terminal tab (MT-KB-13)", () => {
      addActiveTab("terminal");
      const openSpy = vi.spyOn(useAppStore.getState(), "openTerminalSearch");

      act(() => {
        root.render(createElement(KeyboardHarness));
      });
      mockProcessKeyEvent.mockReturnValue("find-in-terminal");

      const prevented = fireKey("f", { metaKey: true });

      expect(prevented).toBe(true);
      expect(openSpy).toHaveBeenCalledTimes(1);
    });

    it("still fires a global action (split-right) while an editor tab is active", () => {
      addActiveTab("editor");

      act(() => {
        root.render(createElement(KeyboardHarness));
      });
      mockProcessKeyEvent.mockReturnValue("split-right");

      const before = getAllLeaves(layoutState().rootPanel).length;
      const prevented = fireKey("\\", { metaKey: true });
      const after = getAllLeaves(layoutState().rootPanel).length;

      expect(prevented).toBe(true);
      expect(after).toBe(before + 1);
    });

    it("reverts to global-first behavior when editor delegation is disabled (MT-KB-14)", () => {
      seedSettings({ editorShortcutDelegation: false });
      addActiveTab("editor");

      act(() => {
        root.render(createElement(KeyboardHarness));
      });
      mockProcessKeyEvent.mockReturnValue("find-in-terminal");

      // With delegation off the handler claims the key (old behavior); the
      // internal content-type guard still prevents opening a terminal search.
      const prevented = fireKey("f", { metaKey: true });

      expect(prevented).toBe(true);
    });
  });

  describe("tab groups", () => {
    it("adds a new tab group on new-tab-group", () => {
      act(() => {
        root.render(createElement(KeyboardHarness));
      });
      mockProcessKeyEvent.mockReturnValue("new-tab-group");

      const before = layoutState().tabGroups.length;
      fireKey("n");
      const after = layoutState().tabGroups.length;

      expect(after).toBe(before + 1);
    });

    it("cycles to next tab group on next-tab-group", () => {
      useAppStore.getState().addTabGroup();
      const groups = layoutState().tabGroups;
      const firstId = groups[0].id;
      useAppStore.getState().setActiveTabGroup(firstId);

      act(() => {
        root.render(createElement(KeyboardHarness));
      });
      mockProcessKeyEvent.mockReturnValue("next-tab-group");

      fireKey("Tab");

      expect(layoutState().activeTabGroupId).not.toBe(firstId);
    });
  });
});
