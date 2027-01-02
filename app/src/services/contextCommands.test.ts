/**
 * Tests for the context-bound command registry (#1527).
 *
 * These commands act on the currently-focused panel/terminal, so each is
 * covered on two axes: `isAvailable()` reports whether a target applies in the
 * current context, and `run()` acts on that target (and is inert when none
 * applies). The same registry backs both the keyboard handler and the palette.
 */
import { REMOTE_DESKTOP_COMMAND_ACTIONS } from "./remoteDesktopCommands";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  CONTEXT_COMMANDS,
  OPEN_RUN_AUTOMATION_EVENT,
  TOGGLE_SESSION_LOGGING_EVENT,
} from "./contextCommands";
import { useServicesView } from "@/components/ServicesSidebar/servicesView";
import { toast } from "@/components/ui/Toast/toast";
import { getStackEntries } from "@/components/ui/Toast/toastStackModel";
import { getDefaultBindings } from "./keybindings";
import { useAppStore, getActiveTab } from "@/store/appStore";
import { setWorkflowRunViewForTest } from "@/store/workflowRunBridge";
import { getActiveTabGroupId } from "@/store/layoutSelectors";
import { getAllLeaves } from "@/utils/panelTree";
import {
  EVEN_OUT_PANELS_EVENT,
  RESIZE_PANEL_EVENT,
  splitIds,
  type EvenOutPanelsDetail,
  type ResizePanelDetail,
} from "@/components/SplitView/evenPanels";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { layoutState } from "@/test/layoutState";
import {
  type CommandMarkTracker,
  NO_COMMAND_MARKS_REASON,
  registerCommandMarkTracker,
} from "./commandMarks";
import type { TabContentType } from "@/types/terminal";

// Wrap the shared single-tab close guard so the tests can assert the shortcut
// routes through it (the same helper the tab X uses, #4410).
const { routeDirtyTabCloseSpy } = vi.hoisted(() => ({ routeDirtyTabCloseSpy: vi.fn() }));
vi.mock("@/utils/tabCloseGuard", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/utils/tabCloseGuard")>();
  routeDirtyTabCloseSpy.mockImplementation(actual.routeDirtyTabClose);
  return { ...actual, routeDirtyTabClose: routeDirtyTabCloseSpy };
});

/** Add a tab of the given content type and make it the active tab/panel. */
function addActiveTab(contentType: TabContentType = "terminal"): string {
  const id = useAppStore.getState().addTab("Tab", "local", undefined, { contentType });
  const panel = getAllLeaves(layoutState().rootPanel).find((p) => p.tabs.some((t) => t.id === id))!;
  useAppStore.getState().setActivePanel(panel.id);
  useAppStore.getState().setActiveTab(id, panel.id);
  return id;
}

/** The active leaf panel resolved from live store state. */
function activeLeaf() {
  const { rootPanel, activePanelId } = layoutState();
  return getAllLeaves(rootPanel).find((p) => p.id === activePanelId) ?? null;
}

setupSettingsRegion();

beforeEach(() => {
  useAppStore.setState({ ...useAppStore.getInitialState() });
  // focus-panel sets up panels via a synchronous splitPanel; pin to the local
  // reducer (retained resilience fallback) since the mutation cut (#2184) makes
  // the intent path async by default.
});

afterEach(() => {});

describe("CONTEXT_COMMANDS registry", () => {
  it("registers exactly the context-bound actions from the issue", () => {
    expect(Object.keys(CONTEXT_COMMANDS).sort()).toEqual(
      [
        "clear-terminal",
        "close-tab",
        "close-panel",
        "close-tab-group",
        "copy",
        "find-in-terminal",
        // #9864
        "find-next-in-terminal",
        "find-previous-in-terminal",
        "focus-down",
        "focus-left",
        "focus-right",
        "focus-up",
        // #7930
        "go-to-tab",
        "move-tab-to-new-window",
        // #9418
        "move-tab-to-tab-group",
        "next-tab",
        "next-tab-group",
        "paste",
        "continue-automation",
        "play-macro",
        "prev-tab",
        "prev-tab-group",
        "select-all",
        "toggle-session-logging",
        // #8734
        "toggle-broadcast",
        "jump-prev-prompt",
        "jump-next-prompt",
        "select-last-command-output",
        "copy-last-command-output",
        // #6752
        "scroll-to-latest-output",
        "show-services",
        "stop-all-services",
        // #9499
        "dismiss-all-notifications",
        // #7141
        "lock-passwords",
        // #7187
        "quit-app",
        // #6753
        "serial-send-break",
        // #9570
        "telnet-are-you-there",
        "serial-toggle-dtr",
        "serial-toggle-rts",
        "serial-pulse-dtr",
        // #7110
        "serial-toggle-local-echo",
        "serial-line-ending-cr",
        "serial-line-ending-lf",
        "serial-line-ending-crlf",
        // #6161
        "reopen-closed-tab",
        // #7060
        "toggle-pin-tab",
        // #6750
        "move-tab-to-panel-left",
        "move-tab-to-panel-right",
        "move-tab-to-panel-up",
        "move-tab-to-panel-down",
        "merge-panel",
        // #8832
        "reset-terminal",
        // #7062
        "even-out-panels",
        // #8865
        "grow-panel-width",
        "shrink-panel-width",
        "grow-panel-height",
        "shrink-panel-height",
        "increase-terminal-text",
        "decrease-terminal-text",
        "reset-terminal-text",
        // #8666
        "editor-save",
        "editor-find",
        "editor-replace",
        "editor-go-to-line",
        // #9233
        "editor-revert",
        ...Array.from({ length: 9 }, (_, i) => `switch-to-tab-${i + 1}`),
        // #9545
        ...REMOTE_DESKTOP_COMMAND_ACTIONS,
      ].sort()
    );
  });
});

describe("the services (#6028, slice 6)", () => {
  it("shows them, and asks their Stop all", () => {
    CONTEXT_COMMANDS["show-services"].run();
    expect(useAppStore.getState().sidebarView).toBe("services");
    CONTEXT_COMMANDS["stop-all-services"].run();
    expect(useServicesView.getState().stopAllRequested).toBe(true);
    expect(CONTEXT_COMMANDS["stop-all-services"].isAvailable()).toBe(true);
    useServicesView.getState().takeStopAll();
  });
});

describe("Dismiss all notifications (#9499)", () => {
  afterEach(() => toast.dismiss());

  it("is off with nothing to dismiss, and keeps a loading toast", () => {
    toast.dismiss();
    const cmd = CONTEXT_COMMANDS["dismiss-all-notifications"];
    expect(cmd.isAvailable()).toBe(false);
    expect(cmd.unavailableReason).toBe("No notifications to dismiss");
    toast.loading("Deploying agent…", { id: "deploy" });
    expect(cmd.isAvailable()).toBe(false);
    toast.error("Couldn't start tunnel", { id: "e1" });
    toast.warning("Monitor “web” is down", { id: "w1" });
    expect(cmd.isAvailable()).toBe(true);
    cmd.run();
    expect(getStackEntries().map((e) => e.id)).toEqual(["deploy"]);
    expect(cmd.isAvailable()).toBe(false);
  });

  it("is listed in the palette, unbound", () => {
    const binding = getDefaultBindings().find((b) => b.action === "dismiss-all-notifications");
    expect(binding).toMatchObject({
      label: "Dismiss all notifications",
      macDefault: null,
      winLinuxDefault: null,
      configurable: true,
    });
  });
});

describe("move tab to panel / merge panel (#6750)", () => {
  /** Left panel with `l`, right (active) panel with `r1`, `r2`. */
  function seedSplit() {
    const l = addActiveTab();
    const leftId = activeLeaf()!.id;
    useAppStore.getState().splitPanel("horizontal");
    const rightId = activeLeaf()!.id;
    const r1 = useAppStore.getState().addTab("r1", "local", undefined, { panelId: rightId });
    const r2 = useAppStore.getState().addTab("r2", "local", undefined, { panelId: rightId });
    useAppStore.getState().setActiveTab(r2, rightId);
    return { l, leftId, rightId, r1, r2 };
  }
  const tabsOf = (id: string) =>
    getAllLeaves(layoutState().rootPanel)
      .find((p) => p.id === id)
      ?.tabs.map((t) => t.id);

  it("is unavailable without a panel on that side", () => {
    addActiveTab();
    for (const dir of ["left", "right", "up", "down"]) {
      expect(CONTEXT_COMMANDS[`move-tab-to-panel-${dir}`].isAvailable()).toBe(false);
    }
    expect(CONTEXT_COMMANDS["merge-panel"].isAvailable()).toBe(false);
  });

  it("moves the active tab into the panel on that side", () => {
    const { leftId, rightId, l, r1, r2 } = seedSplit();
    expect(CONTEXT_COMMANDS["move-tab-to-panel-left"].isAvailable()).toBe(true);
    expect(CONTEXT_COMMANDS["move-tab-to-panel-right"].isAvailable()).toBe(false);
    CONTEXT_COMMANDS["move-tab-to-panel-left"].run();
    expect(tabsOf(leftId)).toEqual([l, r2]);
    expect(tabsOf(rightId)).toEqual([r1]);
    expect(layoutState().activePanelId).toBe(leftId);
  });

  it("merges the active panel into its neighbour", () => {
    const { leftId, l, r1, r2 } = seedSplit();
    expect(CONTEXT_COMMANDS["merge-panel"].isAvailable()).toBe(true);
    CONTEXT_COMMANDS["merge-panel"].run();
    expect(getAllLeaves(layoutState().rootPanel).map((p) => p.id)).toEqual([leftId]);
    expect(tabsOf(leftId)).toEqual([l, r1, r2]);
  });
});

describe("move-tab-to-new-window", () => {
  const cmd = CONTEXT_COMMANDS["move-tab-to-new-window"];

  /** Make `tabId` the active tab of its panel. */
  function activate(tabId: string): void {
    const panel = getAllLeaves(layoutState().rootPanel).find((p) =>
      p.tabs.some((t) => t.id === tabId)
    )!;
    useAppStore.getState().setActivePanel(panel.id);
    useAppStore.getState().setActiveTab(tabId, panel.id);
  }

  it("is available for any tab the tab menu can move (#8734)", () => {
    expect(cmd.isAvailable()).toBe(false);
    // An editor without a file to reopen cannot be handed off.
    addActiveTab("editor");
    expect(cmd.isAvailable()).toBe(false);
    expect(cmd.unavailableReason).toBe("This tab can't move to another window");
    addActiveTab("terminal");
    expect(cmd.isAvailable()).toBe(true);
  });

  it("tears the active terminal tab out through moveTabToWindow with kind:new", () => {
    const tabId = addActiveTab("terminal");
    const panelId = activeLeaf()!.id;
    const spy = vi.spyOn(useAppStore.getState(), "moveTabToWindow").mockResolvedValue(undefined);
    cmd.run();
    expect(spy).toHaveBeenCalledWith(tabId, panelId, { kind: "new" });
  });

  it("moves a file editor tab to a new window (#8734)", () => {
    useAppStore.getState().openEditorTab("/home/me/notes.md", false);
    const tab = getActiveTab(useAppStore.getState())!;
    expect(tab.contentType).toBe("editor");
    activate(tab.id);
    const spy = vi.spyOn(useAppStore.getState(), "moveTabToWindow").mockResolvedValue(undefined);
    expect(cmd.isAvailable()).toBe(true);
    cmd.run();
    expect(spy).toHaveBeenCalledWith(tab.id, activeLeaf()!.id, { kind: "new" });
  });

  it("moves a remote desktop tab to a new window (#8734)", () => {
    const tabId = addActiveTab("remote-desktop");
    const spy = vi.spyOn(useAppStore.getState(), "moveTabToWindow").mockResolvedValue(undefined);
    expect(cmd.isAvailable()).toBe(true);
    cmd.run();
    expect(spy).toHaveBeenCalledWith(tabId, activeLeaf()!.id, { kind: "new" });
  });

  it("run() is inert on a tab that cannot move", () => {
    addActiveTab("editor");
    const spy = vi.spyOn(useAppStore.getState(), "moveTabToWindow").mockResolvedValue(undefined);
    cmd.run();
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("toggle-broadcast (#8734)", () => {
  const cmd = CONTEXT_COMMANDS["toggle-broadcast"];

  it("is unavailable, with its reason, without a terminal tab", () => {
    expect(cmd.isAvailable()).toBe(false);
    addActiveTab("editor");
    expect(cmd.isAvailable()).toBe(false);
    expect(cmd.unavailableReason).toBe("No terminal tab selected");
    addActiveTab("terminal");
    expect(cmd.isAvailable()).toBe(true);
  });

  it("runs the store's toggle, the same as its key", () => {
    addActiveTab("terminal");
    const spy = vi.spyOn(useAppStore.getState(), "toggleBroadcast").mockImplementation(() => {});
    cmd.run();
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe("close-tab", () => {
  const cmd = CONTEXT_COMMANDS["close-tab"];

  it("is unavailable when the active panel has no tab", () => {
    // Fresh state: the initial panel is empty.
    expect(cmd.isAvailable()).toBe(false);
  });

  it("is available once a tab is focused", () => {
    addActiveTab();
    expect(cmd.isAvailable()).toBe(true);
  });

  it("closes the active tab immediately when the choice skips shortcut closes", () => {
    addActiveTab();
    seedSettings({ closeLiveSessionConfirm: "pointer" });
    cmd.run();
    expect(activeLeaf()!.tabs).toHaveLength(0);
    expect(useAppStore.getState().pendingShortcutCloseConfirm).toBeNull();
  });

  it("asks the live-session confirm for a live terminal (default), like the tab X (#5189)", () => {
    const tabId = addActiveTab();
    cmd.run();
    expect(activeLeaf()!.tabs).toHaveLength(1);
    expect(useAppStore.getState().pendingShortcutCloseConfirm).toBeNull();
    const confirm = useAppStore.getState().pendingSessionCloseConfirm;
    expect(confirm).toMatchObject({
      kind: "tab",
      tabId,
      trigger: "shortcut",
    });
  });

  it("closes a clean settings tab immediately, with no prompt (#5189)", () => {
    addActiveTab("settings");
    cmd.run();
    expect(activeLeaf()!.tabs).toHaveLength(0);
    expect(useAppStore.getState().pendingShortcutCloseConfirm).toBeNull();
    expect(useAppStore.getState().pendingSessionCloseConfirm).toBeNull();
  });

  it("run() is inert when there is no target", () => {
    cmd.run();
    expect(useAppStore.getState().pendingShortcutCloseConfirm).toBeNull();
  });
});

// #4410: the close-tab shortcut (and its palette entry) must honour the
// unsaved-editor guard the tab X does, whatever the close-confirm choice is.
describe("close-tab — unsaved-editor guard (#4410)", () => {
  const cmd = CONTEXT_COMMANDS["close-tab"];
  const SELF_PROMPTING = [
    "editor",
    "connection-editor",
    "settings",
    "tunnel-editor",
    "server-editor",
    "workspace-editor",
  ] as const;

  for (const contentType of SELF_PROMPTING) {
    for (const confirm of [true, false]) {
      it(`routes a dirty ${contentType} tab to its own prompt (setting ${confirm ? "on" : "off"})`, () => {
        const tabId = addActiveTab(contentType);
        const panelId = activeLeaf()!.id;
        seedSettings({ closeLiveSessionConfirm: confirm ? "always" : "pointer" });
        useAppStore.getState().setEditorDirty(tabId, true);
        const closeSpy = vi.spyOn(useAppStore.getState(), "closeTab");

        cmd.run();

        expect(closeSpy).not.toHaveBeenCalled();
        expect(activeLeaf()!.tabs.map((t) => t.id)).toContain(tabId);
        expect(useAppStore.getState().pendingCloseRequest).toEqual({ tabId, panelId });
        // The generic "work will be lost" confirm offers no Save, so it must not
        // stand in for the editor's own unsaved-changes dialog.
        expect(useAppStore.getState().pendingShortcutCloseConfirm).toBeNull();
      });
    }
  }

  for (const confirm of [true, false]) {
    it(`raises the generic unsaved prompt for another dirty tab type (setting ${confirm ? "on" : "off"})`, () => {
      const tabId = addActiveTab("network-diagnostic");
      const panelId = activeLeaf()!.id;
      seedSettings({ closeLiveSessionConfirm: confirm ? "always" : "pointer" });
      useAppStore.getState().setEditorDirty(tabId, true);
      const closeSpy = vi.spyOn(useAppStore.getState(), "closeTab");

      cmd.run();

      expect(closeSpy).not.toHaveBeenCalled();
      expect(useAppStore.getState().pendingCloseRequest).toBeNull();
      expect(useAppStore.getState().pendingShortcutCloseConfirm).toEqual({
        kind: "tab",
        tabId,
        panelId,
        label: "Tab",
        unsaved: true,
      });
    });
  }

  it("closes a clean editor tab immediately when the setting is off", () => {
    addActiveTab("editor");
    seedSettings({ closeLiveSessionConfirm: "pointer" });
    cmd.run();
    expect(activeLeaf()!.tabs).toHaveLength(0);
    expect(useAppStore.getState().pendingCloseRequest).toBeNull();
    expect(useAppStore.getState().pendingShortcutCloseConfirm).toBeNull();
  });

  it("closes a clean editor tab immediately even when the setting is on (#5189)", () => {
    addActiveTab("editor");
    seedSettings({ closeLiveSessionConfirm: "always" });
    cmd.run();
    expect(activeLeaf()!.tabs).toHaveLength(0);
    expect(useAppStore.getState().pendingCloseRequest).toBeNull();
    expect(useAppStore.getState().pendingShortcutCloseConfirm).toBeNull();
  });

  it("routes through the shared tab-close guard helper", () => {
    const tabId = addActiveTab("editor");
    const panelId = activeLeaf()!.id;
    routeDirtyTabCloseSpy.mockClear();
    cmd.run();
    expect(routeDirtyTabCloseSpy).toHaveBeenCalledWith(
      expect.objectContaining({ id: tabId, contentType: "editor" }),
      panelId
    );
  });
});

describe("next-tab / prev-tab", () => {
  it("are unavailable with fewer than two tabs", () => {
    expect(CONTEXT_COMMANDS["next-tab"].isAvailable()).toBe(false);
    addActiveTab();
    expect(CONTEXT_COMMANDS["next-tab"].isAvailable()).toBe(false);
    expect(CONTEXT_COMMANDS["prev-tab"].isAvailable()).toBe(false);
  });

  it("cycle the active panel's selection", () => {
    const first = addActiveTab();
    const second = addActiveTab();
    const panel = activeLeaf()!;
    useAppStore.getState().setActiveTab(first, panel.id);

    expect(CONTEXT_COMMANDS["next-tab"].isAvailable()).toBe(true);
    CONTEXT_COMMANDS["next-tab"].run();
    expect(activeLeaf()!.activeTabId).toBe(second);

    CONTEXT_COMMANDS["prev-tab"].run();
    expect(activeLeaf()!.activeTabId).toBe(first);
  });
});

describe("close-tab-group", () => {
  const cmd = CONTEXT_COMMANDS["close-tab-group"];

  it("is unavailable with a single tab group", () => {
    expect(cmd.isAvailable()).toBe(false);
  });

  it("is available once a second tab group exists", () => {
    useAppStore.getState().addTabGroup();
    expect(cmd.isAvailable()).toBe(true);
  });

  it("closes the active tab group immediately when the confirm setting is disabled", () => {
    useAppStore.getState().addTabGroup();
    seedSettings({ closeLiveSessionConfirm: "pointer" });
    const spy = vi.spyOn(useAppStore.getState(), "closeTabGroup");
    cmd.run();
    expect(spy).toHaveBeenCalledOnce();
    expect(useAppStore.getState().pendingShortcutCloseConfirm).toBeNull();
  });

  it("opens the confirm dialog when the confirm setting is 'always'", () => {
    seedSettings({ closeLiveSessionConfirm: "always" });
    useAppStore.getState().addTabGroup();
    cmd.run();
    const confirm = useAppStore.getState().pendingShortcutCloseConfirm;
    expect(confirm?.kind).toBe("tab-group");
  });

  it("closes a group with nothing running at once under the default (#6751)", () => {
    useAppStore.getState().addTabGroup();
    const spy = vi.spyOn(useAppStore.getState(), "closeTabGroup");
    cmd.run();
    expect(useAppStore.getState().pendingShortcutCloseConfirm).toBeNull();
    expect(spy).toHaveBeenCalled();
  });

  it("raises the count-aware group confirm when the group holds a live session", () => {
    const groupId = useAppStore.getState().addTabGroup();
    addActiveTab("terminal");
    seedSettings({ closeLiveSessionConfirm: "shortcut" });
    const spy = vi.spyOn(useAppStore.getState(), "closeTabGroup");
    cmd.run();
    expect(spy).not.toHaveBeenCalled();
    expect(useAppStore.getState().pendingShortcutCloseConfirm).toBeNull();
    expect(useAppStore.getState().pendingSessionCloseConfirm).toMatchObject({
      kind: "group",
      tabGroupId: groupId,
      liveCount: 1,
      trigger: "shortcut",
    });
  });

  it("offers moving a live group's tabs even when the choice asks only for mouse closes (#8363)", () => {
    useAppStore.getState().addTabGroup();
    addActiveTab("terminal");
    seedSettings({ closeLiveSessionConfirm: "pointer" });
    const spy = vi.spyOn(useAppStore.getState(), "closeTabGroup");
    cmd.run();
    expect(spy).not.toHaveBeenCalled();
    expect(useAppStore.getState().pendingSessionCloseConfirm).toMatchObject({
      kind: "group",
      trigger: "shortcut",
      mergeInto: { tabGroupId: expect.any(String) },
    });
  });

  it("closes a live group at once under 'Never ask' (#5844)", () => {
    useAppStore.getState().addTabGroup();
    addActiveTab("terminal");
    seedSettings({ closeLiveSessionConfirm: "never" });
    const spy = vi.spyOn(useAppStore.getState(), "closeTabGroup");
    cmd.run();
    expect(spy).toHaveBeenCalledOnce();
    expect(useAppStore.getState().pendingSessionCloseConfirm).toBeNull();
  });

  it("run() is inert with a single tab group", () => {
    const spy = vi.spyOn(useAppStore.getState(), "closeTabGroup");
    cmd.run();
    expect(spy).not.toHaveBeenCalled();
    expect(useAppStore.getState().pendingShortcutCloseConfirm).toBeNull();
  });
});

describe("next-tab-group / prev-tab-group", () => {
  it("are unavailable with fewer than two tab groups", () => {
    expect(CONTEXT_COMMANDS["next-tab-group"].isAvailable()).toBe(false);
    expect(CONTEXT_COMMANDS["prev-tab-group"].isAvailable()).toBe(false);
  });

  it("cycle the active tab group, wrapping around", () => {
    const first = getActiveTabGroupId();
    const second = useAppStore.getState().addTabGroup();

    expect(CONTEXT_COMMANDS["next-tab-group"].isAvailable()).toBe(true);
    // After adding, `second` is active; next wraps back to `first`.
    CONTEXT_COMMANDS["next-tab-group"].run();
    expect(getActiveTabGroupId()).toBe(first);

    CONTEXT_COMMANDS["next-tab-group"].run();
    expect(getActiveTabGroupId()).toBe(second);

    CONTEXT_COMMANDS["prev-tab-group"].run();
    expect(getActiveTabGroupId()).toBe(first);
  });
});

describe("focus-panel", () => {
  it("all directions are unavailable with a single panel", () => {
    addActiveTab();
    for (const dir of ["focus-up", "focus-down", "focus-left", "focus-right"]) {
      expect(CONTEXT_COMMANDS[dir].isAvailable()).toBe(false);
    }
  });

  it("resolves the adjacent panel and moves focus to it", () => {
    addActiveTab();
    // Split horizontally: the new (right) panel becomes active, so the original
    // panel sits to its left.
    useAppStore.getState().splitPanel("horizontal");
    const rightPanelId = layoutState().activePanelId;

    expect(CONTEXT_COMMANDS["focus-left"].isAvailable()).toBe(true);
    expect(CONTEXT_COMMANDS["focus-right"].isAvailable()).toBe(false);

    CONTEXT_COMMANDS["focus-left"].run();
    expect(layoutState().activePanelId).not.toBe(rightPanelId);
  });
});

/** Collect the window events named `name` dispatched while `fn` runs. */
function captureEvents(name: string, fn: () => void): Event[] {
  const events: Event[] = [];
  const listener = (e: Event) => events.push(e);
  window.addEventListener(name, listener);
  try {
    fn();
  } finally {
    window.removeEventListener(name, listener);
  }
  return events;
}

describe("close-panel (#5779)", () => {
  const cmd = CONTEXT_COMMANDS["close-panel"];

  it("is unavailable with a single panel and run() leaves it in place", () => {
    addActiveTab();
    expect(cmd.isAvailable()).toBe(false);
    const panelId = layoutState().activePanelId;
    cmd.run();
    expect(getAllLeaves(layoutState().rootPanel).map((p) => p.id)).toEqual([panelId]);
  });

  it("closes the active split panel", () => {
    addActiveTab("editor");
    useAppStore.getState().splitPanel("horizontal");
    const rightPanelId = layoutState().activePanelId;
    expect(getAllLeaves(layoutState().rootPanel)).toHaveLength(2);
    expect(cmd.isAvailable()).toBe(true);

    cmd.run();
    const leaves = getAllLeaves(layoutState().rootPanel);
    expect(leaves).toHaveLength(1);
    expect(leaves[0].id).not.toBe(rightPanelId);
  });
});

describe("even-out-panels (#7062)", () => {
  const cmd = CONTEXT_COMMANDS["even-out-panels"];

  it("is unavailable with a single panel and asks for nothing", () => {
    addActiveTab();
    expect(cmd.isAvailable()).toBe(false);
    expect(captureEvents(EVEN_OUT_PANELS_EVENT, cmd.run)).toHaveLength(0);
  });

  it("asks every split of the active group to even out its panels", () => {
    addActiveTab("editor");
    useAppStore.getState().splitPanel("horizontal");
    useAppStore.getState().splitPanel("vertical");
    expect(cmd.isAvailable()).toBe(true);
    const events = captureEvents(EVEN_OUT_PANELS_EVENT, cmd.run);
    expect(events).toHaveLength(1);
    const detail = (events[0] as CustomEvent<EvenOutPanelsDetail>).detail;
    expect(detail.splitIds).toEqual(splitIds(layoutState().rootPanel));
    expect(detail.splitIds.length).toBeGreaterThanOrEqual(1);
  });
});

describe("grow / shrink panel width / height (#8865)", () => {
  const resize = (action: string) => {
    const events = captureEvents(RESIZE_PANEL_EVENT, CONTEXT_COMMANDS[action].run);
    return events.map((e) => (e as CustomEvent<ResizePanelDetail>).detail);
  };

  it("is unavailable with a single panel and asks for nothing", () => {
    addActiveTab();
    for (const action of ["grow-panel-width", "shrink-panel-height"]) {
      expect(CONTEXT_COMMANDS[action].isAvailable()).toBe(false);
      expect(resize(action)).toHaveLength(0);
    }
    expect(CONTEXT_COMMANDS["grow-panel-width"].unavailableReason).toBe(
      "No panel beside it to give space"
    );
  });

  it("resizes only along an axis a split around the active panel lays out", () => {
    addActiveTab("editor");
    useAppStore.getState().splitPanel("horizontal");
    const root = layoutState().rootPanel;
    const activeId = layoutState().activePanelId;
    expect(CONTEXT_COMMANDS["grow-panel-width"].isAvailable()).toBe(true);
    expect(CONTEXT_COMMANDS["grow-panel-height"].isAvailable()).toBe(false);
    expect(resize("grow-panel-height")).toHaveLength(0);
    expect(resize("grow-panel-width")).toEqual([
      { splitId: root.id, childId: activeId, grow: true },
    ]);
    expect(resize("shrink-panel-width")).toEqual([
      { splitId: root.id, childId: activeId, grow: false },
    ]);
  });
});

describe("toggle-session-logging (#5779)", () => {
  const cmd = CONTEXT_COMMANDS["toggle-session-logging"];

  it("is available only for a terminal tab with a session", () => {
    expect(cmd.isAvailable()).toBe(false);
    addActiveTab("editor");
    expect(cmd.isAvailable()).toBe(false);
    const tabId = addActiveTab("terminal");
    expect(cmd.isAvailable()).toBe(false);
    useAppStore.getState().setTabSessionId(tabId, "session-1");
    expect(cmd.isAvailable()).toBe(true);
  });

  it("asks the terminal view to toggle logging, and is inert without a session", () => {
    const tabId = addActiveTab("terminal");
    expect(captureEvents(TOGGLE_SESSION_LOGGING_EVENT, cmd.run)).toHaveLength(0);
    useAppStore.getState().setTabSessionId(tabId, "session-1");
    expect(captureEvents(TOGGLE_SESSION_LOGGING_EVENT, cmd.run)).toHaveLength(1);
  });
});

describe("play-macro (#5779)", () => {
  const cmd = CONTEXT_COMMANDS["play-macro"];

  it("opens the macro picker when nothing is playing", () => {
    expect(cmd.isAvailable()).toBe(true);
    expect(captureEvents(OPEN_RUN_AUTOMATION_EVENT, cmd.run)).toHaveLength(1);
  });

  it("stops a running playback instead, like the menu row", () => {
    const cancel = vi.fn();
    useAppStore.setState({
      macroPlayback: {} as ReturnType<typeof useAppStore.getState>["macroPlayback"],
      cancelMacroPlayback: cancel,
    });
    expect(captureEvents(OPEN_RUN_AUTOMATION_EVENT, cmd.run)).toHaveLength(0);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  describe("with a step-by-step run (#8581)", () => {
    const run = (tabId: string) => ({
      runId: "run-1",
      workflowId: "wf-1",
      workflowName: "Health check",
      tabId,
      total: 3,
      completed: 1,
    });
    afterEach(() => setWorkflowRunViewForTest({ run: null, output: null, runs: [] }));

    it("stops the run in the active terminal instead of opening the picker", () => {
      const tabId = addActiveTab("terminal");
      const cancel = vi.fn();
      useAppStore.setState({ macroPlayback: null, cancelWorkflowRun: cancel });
      setWorkflowRunViewForTest({ run: null, output: null, runs: [run(tabId)] });
      expect(captureEvents(OPEN_RUN_AUTOMATION_EVENT, cmd.run)).toHaveLength(0);
      expect(cancel).toHaveBeenCalledWith("run-1");
    });

    it("leaves a run in another terminal alone and opens the picker", () => {
      addActiveTab("terminal");
      const cancel = vi.fn();
      useAppStore.setState({ macroPlayback: null, cancelWorkflowRun: cancel });
      setWorkflowRunViewForTest({ run: null, output: null, runs: [run("elsewhere")] });
      expect(captureEvents(OPEN_RUN_AUTOMATION_EVENT, cmd.run)).toHaveLength(1);
      expect(cancel).not.toHaveBeenCalled();
    });
  });
});

describe("clear-terminal / find-in-terminal", () => {
  it("are available only when the active tab is a terminal", () => {
    expect(CONTEXT_COMMANDS["clear-terminal"].isAvailable()).toBe(false);
    addActiveTab("editor");
    expect(CONTEXT_COMMANDS["clear-terminal"].isAvailable()).toBe(false);
    expect(CONTEXT_COMMANDS["find-in-terminal"].isAvailable()).toBe(false);
    addActiveTab("terminal");
    expect(CONTEXT_COMMANDS["clear-terminal"].isAvailable()).toBe(true);
    expect(CONTEXT_COMMANDS["find-in-terminal"].isAvailable()).toBe(true);
  });

  it("clear-terminal dispatches a clear event for the focused terminal", () => {
    const tabId = addActiveTab("terminal");
    const events: CustomEvent[] = [];
    const listener = (e: Event) => events.push(e as CustomEvent);
    window.addEventListener("termihub:clear-terminal", listener);
    CONTEXT_COMMANDS["clear-terminal"].run();
    window.removeEventListener("termihub:clear-terminal", listener);
    expect(events).toHaveLength(1);
    expect(events[0].detail.tabId).toBe(tabId);
  });

  it("reset-terminal is available only on a terminal and resets the focused one (#8832)", () => {
    expect(CONTEXT_COMMANDS["reset-terminal"].isAvailable()).toBe(false);
    const tabId = addActiveTab("terminal");
    expect(CONTEXT_COMMANDS["reset-terminal"].isAvailable()).toBe(true);
    const events: CustomEvent[] = [];
    const listener = (e: Event) => events.push(e as CustomEvent);
    window.addEventListener("termihub:reset-terminal", listener);
    CONTEXT_COMMANDS["reset-terminal"].run();
    window.removeEventListener("termihub:reset-terminal", listener);
    expect(events).toHaveLength(1);
    expect(events[0].detail.tabId).toBe(tabId);
  });

  it("find-in-terminal opens the terminal search for the focused terminal", () => {
    const tabId = addActiveTab("terminal");
    const openSpy = vi.spyOn(useAppStore.getState(), "openTerminalSearch");
    CONTEXT_COMMANDS["find-in-terminal"].run();
    expect(openSpy).toHaveBeenCalledWith(tabId);
  });

  it("find-in-terminal keeps an open search bar open and asks it to focus (#9457)", () => {
    const tabId = addActiveTab("terminal");
    CONTEXT_COMMANDS["find-in-terminal"].run();
    const firstRequest = useAppStore.getState().terminalSearchFocusRequest[tabId];
    CONTEXT_COMMANDS["find-in-terminal"].run();
    expect(useAppStore.getState().terminalSearchVisible[tabId]).toBe(true);
    expect(useAppStore.getState().terminalSearchFocusRequest[tabId]).toBe(firstRequest + 1);
  });

  it("run() is inert on a non-terminal tab", () => {
    addActiveTab("editor");
    const toggleSpy = vi.spyOn(useAppStore.getState(), "openTerminalSearch");
    const events: CustomEvent[] = [];
    const listener = (e: Event) => events.push(e as CustomEvent);
    window.addEventListener("termihub:clear-terminal", listener);
    CONTEXT_COMMANDS["clear-terminal"].run();
    CONTEXT_COMMANDS["find-in-terminal"].run();
    window.removeEventListener("termihub:clear-terminal", listener);
    expect(events).toHaveLength(0);
    expect(toggleSpy).not.toHaveBeenCalled();
  });
});

describe("find next / previous in terminal (#9864)", () => {
  const CASES: Array<[string, string]> = [
    ["find-next-in-terminal", "termihub:find-next-in-terminal"],
    ["find-previous-in-terminal", "termihub:find-previous-in-terminal"],
  ];

  function collect(eventName: string, run: () => void): CustomEvent[] {
    const events: CustomEvent[] = [];
    const listener = (e: Event) => events.push(e as CustomEvent);
    window.addEventListener(eventName, listener);
    run();
    window.removeEventListener(eventName, listener);
    return events;
  }

  it("are available only when the active tab is a terminal", () => {
    for (const [action] of CASES) {
      expect(CONTEXT_COMMANDS[action].isAvailable()).toBe(false);
    }
    addActiveTab("terminal");
    for (const [action] of CASES) {
      expect(CONTEXT_COMMANDS[action].isAvailable()).toBe(true);
    }
  });

  it("open the find bar when it is closed, and step nothing yet", () => {
    for (const [action, eventName] of CASES) {
      useAppStore.setState({ ...useAppStore.getInitialState() });
      const tabId = addActiveTab("terminal");
      const events = collect(eventName, () => CONTEXT_COMMANDS[action].run());
      expect(events, action).toHaveLength(0);
      expect(useAppStore.getState().terminalSearchVisible[tabId], action).toBe(true);
    }
  });

  it("step the open find bar of the focused terminal", () => {
    const tabId = addActiveTab("terminal");
    useAppStore.getState().openTerminalSearch(tabId);
    const request = useAppStore.getState().terminalSearchFocusRequest[tabId];
    for (const [action, eventName] of CASES) {
      const events = collect(eventName, () => CONTEXT_COMMANDS[action].run());
      expect(events, action).toHaveLength(1);
      expect(events[0].detail.tabId).toBe(tabId);
    }
    // Stepping leaves focus where it is: the bar is not asked to take it.
    expect(useAppStore.getState().terminalSearchFocusRequest[tabId]).toBe(request);
  });

  it("are inert on a non-terminal tab", () => {
    addActiveTab("editor");
    const openSpy = vi.spyOn(useAppStore.getState(), "openTerminalSearch");
    for (const [action, eventName] of CASES) {
      expect(collect(eventName, () => CONTEXT_COMMANDS[action].run())).toHaveLength(0);
    }
    expect(openSpy).not.toHaveBeenCalled();
  });
});

describe("clipboard commands (copy / paste / select-all)", () => {
  const CASES: Array<[string, string]> = [
    ["copy", "termihub:copy-selection"],
    ["paste", "termihub:paste"],
    ["select-all", "termihub:select-all"],
  ];

  it("are available only when the active tab is a terminal", () => {
    for (const [action] of CASES) {
      expect(CONTEXT_COMMANDS[action].isAvailable()).toBe(false);
    }
    addActiveTab("editor");
    for (const [action] of CASES) {
      expect(CONTEXT_COMMANDS[action].isAvailable()).toBe(false);
    }
    addActiveTab("terminal");
    for (const [action] of CASES) {
      expect(CONTEXT_COMMANDS[action].isAvailable()).toBe(true);
    }
  });

  it("dispatch the matching terminal command event for the focused terminal", () => {
    const tabId = addActiveTab("terminal");
    for (const [action, eventName] of CASES) {
      const events: CustomEvent[] = [];
      const listener = (e: Event) => events.push(e as CustomEvent);
      window.addEventListener(eventName, listener);
      CONTEXT_COMMANDS[action].run();
      window.removeEventListener(eventName, listener);
      expect(events).toHaveLength(1);
      expect(events[0].detail.tabId).toBe(tabId);
    }
  });

  it("run() is inert on a non-terminal tab", () => {
    addActiveTab("editor");
    for (const [action, eventName] of CASES) {
      const events: CustomEvent[] = [];
      const listener = (e: Event) => events.push(e as CustomEvent);
      window.addEventListener(eventName, listener);
      CONTEXT_COMMANDS[action].run();
      window.removeEventListener(eventName, listener);
      expect(events).toHaveLength(0);
    }
  });
});

describe("command-mark commands (OSC 133, #3415)", () => {
  const CASES: Array<[string, string]> = [
    ["jump-prev-prompt", "termihub:jump-prev-prompt"],
    ["jump-next-prompt", "termihub:jump-next-prompt"],
    ["select-last-command-output", "termihub:select-last-command-output"],
    ["copy-last-command-output", "termihub:copy-last-command-output"],
  ];
  const unregisters: Array<() => void> = [];

  /** Register a stand-in tracker for `tabId` reporting whether marks exist. */
  function withTracker(tabId: string, hasMarks: boolean): void {
    const tracker = { hasMarks: () => hasMarks } as unknown as CommandMarkTracker;
    unregisters.push(registerCommandMarkTracker(tabId, tracker));
  }

  afterEach(() => {
    while (unregisters.length) unregisters.pop()!();
  });

  it("are unavailable without a terminal, or when its shell emits no marks", () => {
    for (const [action] of CASES) {
      expect(CONTEXT_COMMANDS[action].isAvailable()).toBe(false);
    }
    const tabId = addActiveTab("terminal");
    for (const [action] of CASES) {
      expect(CONTEXT_COMMANDS[action].isAvailable()).toBe(false);
    }
    withTracker(tabId, false);
    for (const [action] of CASES) {
      expect(CONTEXT_COMMANDS[action].isAvailable()).toBe(false);
    }
  });

  it("say why with the terminal menu's words, naming the fix (#10102)", () => {
    for (const [action] of CASES) {
      expect(CONTEXT_COMMANDS[action].unavailableReason).toBe(NO_COMMAND_MARKS_REASON);
    }
  });

  it("offer a way on while blocked: the shell-hook setting (#10258)", () => {
    addActiveTab("terminal");
    for (const [action] of CASES) {
      expect(CONTEXT_COMMANDS[action].wayOn?.label).toBe("Open settings");
    }
  });

  it("are available once the focused terminal has command marks", () => {
    const tabId = addActiveTab("terminal");
    withTracker(tabId, true);
    for (const [action] of CASES) {
      expect(CONTEXT_COMMANDS[action].isAvailable()).toBe(true);
    }
  });

  it("dispatch the matching terminal command event for the focused terminal", () => {
    const tabId = addActiveTab("terminal");
    for (const [action, eventName] of CASES) {
      const events: CustomEvent[] = [];
      const listener = (e: Event) => events.push(e as CustomEvent);
      window.addEventListener(eventName, listener);
      CONTEXT_COMMANDS[action].run();
      window.removeEventListener(eventName, listener);
      expect(events).toHaveLength(1);
      expect(events[0].detail.tabId).toBe(tabId);
    }
  });
});

describe("getActiveTab integration", () => {
  // Guards the assumption find/clear availability relies on.
  it("returns the focused terminal tab", () => {
    const id = addActiveTab("terminal");
    expect(getActiveTab(useAppStore.getState())?.id).toBe(id);
  });
});
