/**
 * The one item list of a terminal tab's menus (#7928): which session action an
 * ended, dropped or failed session offers, and the tab menu built from it.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { StripTab, type StripTabActions } from "./StripTab";
import { sessionMenuActionFor, type SessionMenuAction } from "./terminalTabMenuItems";
import { TooltipProvider } from "@/components/ui";
import type { TerminalTab } from "@/types/terminal";
import type { TabStatus } from "@/utils/tabStatus";
import { useAppStore } from "@/store/appStore";
import { actionLabel } from "@/services/actionLabel";
import { getActionAccelerator } from "@/services/keybindings";
import { offReasonOf } from "@/test/offReason";
import { registerCommandMarkTracker, type CommandMarkTracker } from "@/services/commandMarks";
import { NO_COMMAND_MARKS_REASON } from "./CommandOutputMenuItems";

vi.mock("@dnd-kit/sortable", () => ({
  useSortable: () => ({
    attributes: {},
    listeners: {},
    setNodeRef: () => {},
    transform: null,
    transition: undefined,
    isDragging: false,
  }),
}));

const LOCAL = { type: "local", config: {} } as TerminalTab["config"];
const SSH = {
  type: "ssh",
  config: { host: "h", port: 22, username: "u" },
} as TerminalTab["config"];

function makeTab(config: TerminalTab["config"] = LOCAL): TerminalTab {
  return {
    id: "t1",
    sessionId: "sess-1",
    title: "bash",
    connectionType: config.type,
    contentType: "terminal",
    config,
    panelId: "panel-1",
    isActive: true,
  };
}

describe("sessionMenuActionFor (#7928)", () => {
  const cases: Array<
    [string, TerminalTab["config"], TabStatus | undefined, SessionMenuAction | null]
  > = [
    ["live ssh", SSH, "connected", null],
    ["connecting ssh", SSH, "connecting", null],
    ["starting local", LOCAL, "starting", null],
    ["evicted ssh", SSH, "evicted", null],
    ["dropped ssh", SSH, "disconnected", "reconnect"],
    ["failed ssh", SSH, "failed", "reconnect"],
    ["ended ssh shell", SSH, "exited", "reconnect"],
    ["exited local shell", LOCAL, "exited", "restart"],
    ["ended local shell", LOCAL, "disconnected", "restart"],
    ["local shell that failed to start", LOCAL, "failed", "restart"],
  ];
  it.each(cases)("%s", (_name, config, status, expected) => {
    expect(sessionMenuActionFor(makeTab(config), status)).toBe(expected);
  });

  it("offers a new shell for a session that could not be recovered (#2512)", () => {
    expect(sessionMenuActionFor(makeTab(SSH), "disconnected", true)).toBe("new-shell");
  });

  it("offers nothing on a tab that is not a terminal", () => {
    const tab = { ...makeTab(SSH), contentType: "settings" as const };
    expect(sessionMenuActionFor(tab, "disconnected")).toBeNull();
  });
});

function makeActions(): StripTabActions {
  const fn = () => vi.fn();
  return {
    activate: fn(),
    keyboardActivate: fn(),
    close: fn(),
    clear: fn(),
    reset: fn(),
    save: fn(),
    openInEditor: fn(),
    copyToClipboard: fn(),
    toggleHorizontalScrolling: fn(),
    rename: fn(),
    closeOthers: fn(),
    closeToRight: fn(),
    closeAll: fn(),
    togglePinned: fn(),
    toggleMaximize: fn(),
    setColor: fn(),
    disconnect: fn(),
    sessionAction: fn(),
    contextMenuOpenChange: fn(),
    moveToNewWindow: fn(),
    moveToWindow: fn(),
    movePanelToWindow: fn(),
    moveBy: fn(),
    moveToNewPanel: fn(),
    moveToPanel: fn(),
    moveToTabGroup: fn(),
    stopRecording: fn(),
    stopLogging: fn(),
    stopAutomation: fn(),
    runAutomation: fn(),
    focusOwningWindow: fn(),
  };
}

let root: Root | null = null;
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

function renderStripTab(
  tab: TerminalTab,
  actions: StripTabActions,
  state: { liveSession: boolean; sessionAction: SessionMenuAction | null }
) {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => {
    root!.render(
      <TooltipProvider delayDuration={0}>
        <StripTab
          tab={tab}
          actions={actions}
          index={0}
          count={1}
          pinnedCount={0}
          liveSession={state.liveSession}
          sessionAction={state.sessionAction}
          horizontalScrolling={false}
          isDirty={false}
          windows={[]}
          currentWindowLabel="main"
          displayTitle={tab.title}
          otherTitles=""
          isRecording={false}
          runningAutomation={null}
          controlledByWindow={null}
          moveTargets={[]}
        />
      </TooltipProvider>
    );
  });
  act(() => {
    q("tab-t1")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
  });
}

/** The test ids of the open menu's items, in order. */
function menuItemIds(): string[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[role="menu"] [data-testid]'))
    .map((el) => el.dataset.testid ?? "")
    .filter((id) => id.startsWith("tab-context-"));
}

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.innerHTML = "";
});

describe("the tab menu per session state (#7928)", () => {
  it("a connected session offers End session / Disconnect and no session action", () => {
    renderStripTab(makeTab(SSH), makeActions(), { liveSession: true, sessionAction: null });
    expect(q("tab-context-disconnect")!.textContent?.trim()).toBe("Disconnect");
    expect(q("tab-context-session-action")).toBeNull();
  });

  it("a dropped session offers Reconnect first and hides Disconnect", () => {
    const actions = makeActions();
    renderStripTab(makeTab(SSH), actions, { liveSession: false, sessionAction: "reconnect" });
    expect(menuItemIds()[0]).toBe("tab-context-session-action");
    expect(q("tab-context-session-action")!.textContent?.trim()).toBe("Reconnect");
    expect(q("tab-context-disconnect")).toBeNull();
    act(() => q("tab-context-session-action")!.click());
    expect(actions.sessionAction).toHaveBeenCalledWith("t1", "reconnect");
  });

  it("an exited local shell offers Restart", () => {
    const actions = makeActions();
    renderStripTab(makeTab(LOCAL), actions, { liveSession: false, sessionAction: "restart" });
    expect(q("tab-context-session-action")!.textContent?.trim()).toBe("Restart");
    act(() => q("tab-context-session-action")!.click());
    expect(actions.sessionAction).toHaveBeenCalledWith("t1", "restart");
  });

  it("a session that could not be recovered offers Start new shell", () => {
    renderStripTab(makeTab(SSH), makeActions(), { liveSession: false, sessionAction: "new-shell" });
    expect(q("tab-context-session-action")!.textContent?.trim()).toBe("Start new shell");
  });

  it("words the items once: Rename, Set color…, with the clear key", () => {
    renderStripTab(makeTab(SSH), makeActions(), { liveSession: true, sessionAction: null });
    // Rename carries its F2 key (#7929).
    expect(q("tab-context-rename")!.textContent?.trim()).toBe("RenameF2");
    expect(q("tab-context-set-color")!.textContent?.trim()).toBe("Set color…");
    expect(q("tab-context-clear")!.querySelector(".ui-menu__shortcut")).not.toBeNull();
  });

  it("offers Reset terminal right after Clear, acting on the tab (#8832)", () => {
    const actions = makeActions();
    renderStripTab(makeTab(SSH), actions, { liveSession: true, sessionAction: null });
    const reset = q("tab-context-reset")!;
    expect(reset.textContent?.trim()).toBe("Reset terminal");
    expect(q("tab-context-clear")!.nextElementSibling).toBe(reset);
    act(() => reset.click());
    expect(actions.reset).toHaveBeenCalledWith("t1");
  });
});

describe("Maximize panel in the tab menu (#8864)", () => {
  it("offers Maximize panel with its key and maximizes this tab", () => {
    const actions = makeActions();
    renderStripTab(makeTab(SSH), actions, { liveSession: true, sessionAction: null });
    const item = q("tab-context-maximize")!;
    expect(item.textContent).toContain("Maximize panel");
    expect(item.querySelector(".ui-menu__shortcut")).not.toBeNull();
    act(() => item.click());
    expect(actions.toggleMaximize).toHaveBeenCalledWith("t1");
  });
});

describe("the tab menu's Text size submenu (#8835, #8978)", () => {
  afterEach(() => act(() => useAppStore.getState().setTabTextSize("t1", null)));

  // The row's own words: without its shortcut and an off row's reason (#9023).
  const label = (id: string) =>
    [".ui-menu__shortcut", ".ui-menu__off-reason"].reduce(
      (text, part) => text.replace(q(id)!.querySelector(part)?.textContent ?? "", ""),
      q(id)!.textContent!
    );
  const openTextSize = () => act(() => q("tab-context-text-size")!.click());
  const ROWS = ["tab-context-text-bigger", "tab-context-text-smaller", "tab-context-text-reset"];

  it("folds the three rows into one Text size row of the menu", () => {
    renderStripTab(makeTab(SSH), makeActions(), { liveSession: true, sessionAction: null });
    expect(menuItemIds()).toContain("tab-context-text-size");
    expect(q("tab-context-text-size")!.textContent?.trim()).toBe("Text size");
    // None of the three is a row of the menu itself.
    for (const id of ROWS) expect(q(id)).toBeNull();
    openTextSize();
    const sub = q("tab-context-text-size-submenu")!;
    const rows = Array.from(sub.querySelectorAll<HTMLElement>('[role="menuitem"]')).map(
      (el) => el.dataset.testid
    );
    expect(rows).toEqual(ROWS);
  });

  it("offers bigger, smaller and reset, named and keyed as in the palette", () => {
    renderStripTab(makeTab(SSH), makeActions(), { liveSession: true, sessionAction: null });
    openTextSize();
    expect(label("tab-context-text-bigger").trim()).toBe(actionLabel("increase-terminal-text"));
    expect(label("tab-context-text-smaller").trim()).toBe(actionLabel("decrease-terminal-text"));
    expect(label("tab-context-text-reset").trim()).toBe(actionLabel("reset-terminal-text"));
    expect(q("tab-context-text-bigger")!.querySelector(".ui-menu__shortcut")?.textContent).toBe(
      getActionAccelerator("increase-terminal-text")
    );
    // Nothing to reset while the tab follows the setting: Reset is disabled, not hidden.
    expect(q("tab-context-text-reset")!.getAttribute("aria-disabled")).toBe("true");
    // Off with a reason (#9023): still reachable, and it says why.
    expect(offReasonOf(q("tab-context-text-reset"))).toBe("Already at the text size in Settings");
    expect(q("tab-context-text-bigger")!.hasAttribute("aria-disabled")).toBe(false);
  });

  it("steps this tab's size, not the focused one's", () => {
    renderStripTab(makeTab(SSH), makeActions(), { liveSession: true, sessionAction: null });
    openTextSize();
    act(() => q("tab-context-text-bigger")!.click());
    const bigger = useAppStore.getState().tabTextSize["t1"];
    expect(bigger).toBeGreaterThan(0);
    act(() => {
      q("tab-t1")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    });
    openTextSize();
    act(() => q("tab-context-text-smaller")!.click());
    expect(useAppStore.getState().tabTextSize["t1"]).toBeUndefined();
  });

  it("names the tab's size and enables Reset while it differs, and Reset drops it", () => {
    useAppStore.getState().setTabTextSize("t1", 20);
    renderStripTab(makeTab(SSH), makeActions(), { liveSession: true, sessionAction: null });
    const trigger = q("tab-context-text-size")!;
    expect(trigger.querySelector(".ui-menu__hint")?.textContent).toBe("20 px");
    openTextSize();
    const reset = q("tab-context-text-reset")!;
    expect(reset.hasAttribute("aria-disabled")).toBe(false);
    act(() => reset.click());
    expect(useAppStore.getState().tabTextSize["t1"]).toBeUndefined();
  });

  it("turns Bigger off at 32 px with its reason, Smaller still on (#9460)", () => {
    useAppStore.getState().setTabTextSize("t1", 32);
    renderStripTab(makeTab(SSH), makeActions(), { liveSession: true, sessionAction: null });
    openTextSize();
    const bigger = q("tab-context-text-bigger")!;
    expect(bigger.getAttribute("aria-disabled")).toBe("true");
    expect(offReasonOf(bigger)).toBe("Already the largest text size, 32 px");
    expect(q("tab-context-text-smaller")!.hasAttribute("aria-disabled")).toBe(false);
    act(() => bigger.click());
    expect(useAppStore.getState().tabTextSize["t1"]).toBe(32);
  });

  it("turns Smaller off at 8 px with its reason, Bigger still on (#9460)", () => {
    useAppStore.getState().setTabTextSize("t1", 8);
    renderStripTab(makeTab(SSH), makeActions(), { liveSession: true, sessionAction: null });
    openTextSize();
    const smaller = q("tab-context-text-smaller")!;
    expect(smaller.getAttribute("aria-disabled")).toBe("true");
    expect(offReasonOf(smaller)).toBe("Already the smallest text size, 8 px");
    expect(q("tab-context-text-bigger")!.hasAttribute("aria-disabled")).toBe(false);
    act(() => smaller.click());
    expect(useAppStore.getState().tabTextSize["t1"]).toBe(8);
  });

  it("shows no size on the row while the tab follows the setting", () => {
    renderStripTab(makeTab(SSH), makeActions(), { liveSession: true, sessionAction: null });
    expect(q("tab-context-text-size")!.querySelector(".ui-menu__hint")).toBeNull();
  });
});

describe("the tab menu's Output submenu (#8978)", () => {
  it("holds Copy all, Save to file… and Open in editor, acting on the tab", () => {
    const actions = makeActions();
    renderStripTab(makeTab(SSH), actions, { liveSession: true, sessionAction: null });
    expect(q("tab-context-output")!.textContent?.trim()).toBe("Output");
    expect(q("tab-context-copy")).toBeNull();
    act(() => q("tab-context-output")!.click());
    const rows = Array.from(
      q("tab-context-output-submenu")!.querySelectorAll<HTMLElement>('[role="menuitem"]')
    ).map((el) => [el.dataset.testid, el.textContent?.trim()]);
    expect(rows.map(([id]) => id)).toEqual([
      "tab-context-copy",
      "tab-context-save",
      "tab-context-open-in-editor",
      "tab-context-copy-last-output",
      "tab-context-select-last-output",
    ]);
    expect(rows.slice(0, 3).map(([, label]) => label)).toEqual([
      "Copy all",
      "Save to file…",
      "Open in editor",
    ]);
    act(() => q("tab-context-save")!.click());
    expect(actions.save).toHaveBeenCalledWith("t1");
  });

  describe("the last command's output (#9862)", () => {
    let unregister: (() => void) | null = null;
    afterEach(() => {
      unregister?.();
      unregister = null;
    });

    function openOutput() {
      renderStripTab(makeTab(SSH), makeActions(), { liveSession: true, sessionAction: null });
      act(() => q("tab-context-output")!.click());
    }

    it("offers Copy and Select last command output while the tab has marks", () => {
      unregister = registerCommandMarkTracker("t1", {
        hasMarks: () => true,
      } as unknown as CommandMarkTracker);
      const heard: string[] = [];
      const listen = (e: Event) =>
        heard.push(`${e.type}:${(e as CustomEvent<{ tabId: string }>).detail.tabId}`);
      window.addEventListener("termihub:copy-last-command-output", listen);
      window.addEventListener("termihub:select-last-command-output", listen);
      try {
        openOutput();
        const copy = q("tab-context-copy-last-output")!;
        expect(copy.textContent).toContain(actionLabel("copy-last-command-output"));
        expect(offReasonOf(copy)).toBeNull();
        expect(q("tab-context-select-last-output")!.textContent).toContain(
          actionLabel("select-last-command-output")
        );
        act(() => copy.click());
        expect(heard).toEqual(["termihub:copy-last-command-output:t1"]);
      } finally {
        window.removeEventListener("termihub:copy-last-command-output", listen);
        window.removeEventListener("termihub:select-last-command-output", listen);
      }
    });

    it("shows them off, saying how to get marks, while the tab has none", () => {
      openOutput();
      for (const id of ["tab-context-copy-last-output", "tab-context-select-last-output"]) {
        expect(offReasonOf(q(id))).toBe(NO_COMMAND_MARKS_REASON);
      }
    });
  });

  it("puts Maximize panel, Text size and Horizontal scrolling in one group", () => {
    renderStripTab(makeTab(SSH), makeActions(), { liveSession: true, sessionAction: null });
    const max = q("tab-context-maximize")!;
    expect(max.nextElementSibling).toBe(q("tab-context-text-size"));
    expect(q("tab-context-text-size")!.nextElementSibling).toBe(q("tab-context-horizontal-scroll"));
  });
});

describe("the tab's text size badge (#8835)", () => {
  afterEach(() => act(() => useAppStore.getState().setTabTextSize("t1", null)));

  it("shows nothing while the tab follows the setting", () => {
    renderStripTab(makeTab(SSH), makeActions(), { liveSession: true, sessionAction: null });
    expect(q("tab-text-size-badge-t1")).toBeNull();
  });

  it("names the size and the reset key while it differs, and its menu resets", () => {
    useAppStore.getState().setTabTextSize("t1", 18);
    renderStripTab(makeTab(SSH), makeActions(), { liveSession: true, sessionAction: null });
    const badge = q("tab-text-size-badge-t1")!;
    expect(badge.textContent).toBe("18 px");
    expect(badge.getAttribute("aria-label")).toBe(
      `Text 18 px · ${getActionAccelerator("reset-terminal-text")} resets`
    );
    act(() => badge.click());
    expect(useAppStore.getState().tabTextSize["t1"]).toBe(18);
    act(() => q("tab-text-size-badge-t1-action")!.click());
    expect(useAppStore.getState().tabTextSize["t1"]).toBeUndefined();
    expect(q("tab-text-size-badge-t1")).toBeNull();
  });

  it("appears as soon as a shortcut or the wheel changes the size", () => {
    renderStripTab(makeTab(SSH), makeActions(), { liveSession: true, sessionAction: null });
    act(() => useAppStore.getState().setTabTextSize("t1", 11));
    expect(q("tab-text-size-badge-t1")!.textContent).toBe("11 px");
  });
});
