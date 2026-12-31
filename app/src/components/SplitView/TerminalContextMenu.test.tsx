/**
 * The terminal's right-click surface (#4915): the context menu (Copy selection /
 * Paste / Copy all …) by default, Quick Copy/Paste only when opted in. Shared by
 * the in-panel terminal and the zoom overlay, which previously had no terminal
 * menu at all — only the title's tab menu offered a copy.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

const registry = {
  getTerminalSelection: vi.fn<(tabId: string) => string | undefined>(() => undefined),
  clearTerminalSelection: vi.fn(),
  copySelectionToClipboard: vi.fn(),
  copyTerminalToClipboard: vi.fn(),
  pasteToTerminal: vi.fn(() => Promise.resolve()),
  selectAllInTerminal: vi.fn(),
  saveTerminalToFile: vi.fn(),
  openTerminalInEditor: vi.fn(),
  clearTerminal: vi.fn(),
  resetTerminal: vi.fn(),
  isMouseReportingActive: vi.fn(() => false),
  getTerminalHandles: vi.fn((_tabId: string): unknown => undefined),
};

vi.mock("@/components/Terminal/useTerminalTabMenuState", () => ({
  useTerminalTabMenuState: () => ({
    sessionAction: null,
    liveSession: true,
    automationRunning: false,
  }),
  runSessionMenuAction: vi.fn(),
  runAutomationIntoTab: vi.fn(),
}));

vi.mock("@/components/Terminal/TerminalRegistry", () => ({
  useTerminalRegistry: () => registry,
}));

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  writeText: vi.fn(() => Promise.resolve()),
}));

const { openExternalUrl } = vi.hoisted(() => ({
  openExternalUrl: vi.fn((_url: string) => Promise.resolve()),
}));
vi.mock("@/services/openExternalUrl", () => ({ openExternalUrl }));

// A file path opens in termiHub's editor (#8834), never through the OS opener.
const { openTerminalFileTarget, revealTerminalFileTarget } = vi.hoisted(() => ({
  openTerminalFileTarget: vi.fn((_target: unknown) => Promise.resolve(true)),
  revealTerminalFileTarget: vi.fn((_target: unknown) => undefined),
}));
vi.mock("@/components/Terminal/terminalPathLinks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/Terminal/terminalPathLinks")>()),
  openTerminalFileTarget,
  revealTerminalFileTarget,
}));

const store = {
  setTabPinned: vi.fn(),
  disconnectTerminal: vi.fn(),
  openTerminalSearch: vi.fn(),
  setActivePanel: vi.fn(),
  toggleZoomTab: vi.fn(),
  zoomedTabId: null as string | null,
  tabTextSize: {} as Record<string, number>,
  // The Text size rows (#9460) read the tab's connection font size for its limits.
  tabTerminalOptions: {} as Record<string, { fontSize?: number }>,
};
// The Broadcast rows (#9116) read the live broadcast region; here they show
// their idle row through the real entry builder and row.
vi.mock("@/components/Terminal/TerminalBroadcastMenuItems", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/components/Terminal/TerminalBroadcastMenuItems")>();
  const { TabMenuItemRow } = await import("@/components/Terminal/TabMenuItemRow");
  const noop = () => {};
  return {
    ...actual,
    TerminalBroadcastMenuItems: () =>
      actual
        .terminalBroadcastMenuEntries(
          { active: false, role: "none", inRange: false },
          { onStart: noop, onStop: noop, onAdd: noop, onRemove: noop }
        )
        .map((entry) => <TabMenuItemRow key={entry.testId} entry={entry} />),
  };
});

vi.mock("@/store/appStore", () => ({
  useAppStore: Object.assign(<T,>(selector: (s: typeof store) => T) => selector(store), {
    // The Text size rows read the tab's size when the menu opens (#9460).
    getState: () => store,
  }),
}));

// The split runs through the keyboard-command path, which focuses the new panel (#8592).
const { splitActivePanel } = vi.hoisted(() => ({
  splitActivePanel: vi.fn((_direction: "horizontal" | "vertical") => true),
}));
vi.mock("@/services/panelFocus", () => ({ splitActivePanel }));

// Merge panel (#9750): each test says whether the panel has a neighbour.
const merge = vi.hoisted(() => ({
  target: null as { id: string } | null,
  mergePanel: vi.fn((_panelId: string) => true),
}));
vi.mock("@/utils/panelMove", () => ({
  panelMergeTarget: () => merge.target,
  mergePanel: (panelId: string) => merge.mergePanel(panelId),
}));

// The panel's split check (#9034): each test says which directions it refuses.
const refused = vi.hoisted(() => ({ reasons: {} as Record<string, string | null> }));
vi.mock("./usePanelSplitRefusal", () => ({
  usePanelSplitRefusal: (_panelId: string | null | undefined, direction: string) =>
    refused.reasons[direction] ?? null,
}));

// The terminal's input rule (#9117): each test says whether input is paused.
const inputPause = vi.hoisted(() => ({
  reason: null as "reconnecting" | "ended" | "evicted" | null,
}));
vi.mock("@/components/Terminal/useInputPauseReason", () => ({
  useInputPauseReason: () => inputPause.reason,
}));

const TAB: TerminalTab = {
  id: "t1",
  sessionId: "sess-1",
  title: "bash",
  connectionType: "local",
  contentType: "terminal",
  config: { type: "local", config: {} },
  panelId: "p1",
  isActive: true,
};

let settings: { rightClickBehavior?: "contextMenu" | "quickAction" } = {};
vi.mock("@/store/useProjectedSettings", () => ({
  useProjectedSettings: () => settings,
}));

let windows = false;
vi.mock("@/utils/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/platform")>()),
  isWindows: () => windows,
  // Accelerators render in the Windows/Linux form, independent of the host.
  isMac: () => false,
}));

import { clearOverrides, getActionAccelerator, setOverride } from "@/services/keybindings";
import { actionLabel } from "@/services/actionLabel";
import type { TerminalTab } from "@/types/terminal";
import { TerminalContextMenu, useTerminalQuickActionMode } from "./TerminalContextMenu";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { registerCommandMarkTracker, type CommandMarkTracker } from "@/services/commandMarks";
import {
  answerTerminalLinkConfirm,
  clearHoveredTerminalLink,
  rememberHoveredTerminalLink,
  useTerminalLinkConfirmStore,
} from "@/components/Terminal/terminalLinks";

let container: HTMLDivElement;
let root: Root;

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

function rightClick(el: HTMLElement) {
  act(() => {
    el.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX: 10,
        clientY: 10,
      })
    );
  });
}

function Harness({ tabId = "t1", panelId }: { tabId?: string; panelId?: string }) {
  const quickAction = useTerminalQuickActionMode();
  return (
    <TerminalContextMenu
      tabId={tabId}
      tab={{ ...TAB, id: tabId }}
      quickAction={quickAction}
      triggerTestId={`trigger-${tabId}`}
      className="terminal-context-trigger"
      horizontalScrolling={false}
      onToggleHorizontalScrolling={vi.fn()}
      onRename={vi.fn()}
      onSetColor={vi.fn()}
      panelId={panelId}
    >
      <div data-testid="term">terminal</div>
    </TerminalContextMenu>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  settings = {};
  refused.reasons = {};
  inputPause.reason = null;
  windows = false;
  clearOverrides();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  clearOverrides();
  act(() => root.unmount());
  container.remove();
});

describe("TerminalContextMenu", () => {
  it("opens the context menu by default on macOS/Linux instead of pasting", () => {
    act(() => root.render(<Harness />));
    rightClick(q("term")!);

    expect(q("terminal-context-paste")).not.toBeNull();
    expect(q("tab-context-output")).not.toBeNull();
    expect(registry.pasteToTerminal).not.toHaveBeenCalled();
  });

  it("names the items as documented and offers Copy selection only with a selection", () => {
    registry.getTerminalSelection.mockReturnValue("picked");
    act(() => root.render(<Harness />));
    rightClick(q("term")!);

    expect(q("terminal-context-copy-selection")!.textContent).toContain("Copy selection");
    expect(q("terminal-context-paste")!.textContent).toContain("Paste");
    // Copy all sits in the Output ▸ submenu (#8978).
    act(() => q("tab-context-output")!.click());
    expect(q("tab-context-copy")!.textContent).toContain("Copy all");
  });

  it("runs Quick Copy/Paste only when the setting opts in", () => {
    settings = { rightClickBehavior: "quickAction" };
    act(() => root.render(<Harness />));
    rightClick(q("term")!);

    expect(q("terminal-context-paste")).toBeNull();
    expect(registry.pasteToTerminal).toHaveBeenCalledWith("t1");
  });

  it("keeps Quick Copy/Paste as the platform default on Windows", () => {
    windows = true;
    act(() => root.render(<Harness />));
    rightClick(q("term")!);

    expect(q("terminal-context-paste")).toBeNull();
    expect(registry.pasteToTerminal).toHaveBeenCalledWith("t1");
  });

  it("honours an explicit Context Menu choice on Windows", () => {
    windows = true;
    settings = { rightClickBehavior: "contextMenu" };
    act(() => root.render(<Harness />));
    rightClick(q("term")!);

    expect(q("terminal-context-paste")).not.toBeNull();
    expect(registry.pasteToTerminal).not.toHaveBeenCalled();
  });

  const shortcut = (testId: string) =>
    q(testId)!.querySelector(".ui-menu__shortcut")?.textContent ?? undefined;

  const select = (testId: string) => {
    act(() => {
      q(testId)!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
  };

  it("groups the items as selection and Find in terminal, Split, then the tab's item list (#6524, #7928)", () => {
    registry.getTerminalSelection.mockReturnValue("picked");
    act(() => root.render(<Harness panelId="p1" />));
    rightClick(q("term")!);

    const menu = document.querySelector<HTMLElement>(".ui-menu__content")!;
    // The menu's scroll cues (#6660) frame the rows; they are not rows.
    const rows = Array.from(menu.children)
      .filter((el) => !el.hasAttribute("data-scroll-cue"))
      .map((el) => (el.getAttribute("role") === "separator" ? "|" : (el.textContent ?? "").trim()));
    const labels = rows.map((r) =>
      r === "|" ? r : r.replace(/(Cmd|Ctrl|Shift|Alt|F2|\+).*$/, "")
    );
    expect(labels).toEqual([
      "Copy selection",
      "Paste",
      "Select all",
      "Find in terminal",
      "|",
      "Split right",
      "Split down",
      "|",
      "Rename",
      "Pin tab",
      "Session",
      "Run automation…",
      "End session",
      "|",
      "Maximize panel",
      "Text size",
      "Horizontal scrolling",
      "|",
      "Output",
      "Clear terminal",
      "Reset terminal",
      "|",
      "Set color…",
    ]);
  });

  it("shows each bound action's accelerator from the keybindings registry", () => {
    registry.getTerminalSelection.mockReturnValue("picked");
    act(() => root.render(<Harness panelId="p1" />));
    rightClick(q("term")!);

    const bound: Array<[string, string]> = [
      ["terminal-context-copy-selection", "copy"],
      ["terminal-context-paste", "paste"],
      ["terminal-context-select-all", "select-all"],
      ["terminal-context-find", "find-in-terminal"],
      ["tab-context-clear", "clear-terminal"],
      ["terminal-context-split-right", "split-right"],
      ["terminal-context-split-down", "split-down"],
    ];
    for (const [testId, action] of bound) {
      const expected = getActionAccelerator(action);
      expect(expected).toBeTruthy();
      expect(shortcut(testId)).toBe(expected);
    }
    // Rows without a keyboard action invent no shortcut.
    expect(shortcut("tab-context-output")).toBeUndefined();
    expect(shortcut("tab-context-horizontal-scroll")).toBeUndefined();
  });

  it("follows a user rebinding", () => {
    setOverride("find-in-terminal", { key: "F3" });
    setOverride("split-right", { key: "F7", ctrl: true });
    act(() => root.render(<Harness panelId="p1" />));
    rightClick(q("term")!);

    expect(shortcut("terminal-context-find")).toBe("F3");
    expect(shortcut("terminal-context-split-right")).toBe("Ctrl+F7");
  });

  it("Find in terminal opens this tab's search bar, or focuses it when open (#9457)", () => {
    act(() => root.render(<Harness />));
    rightClick(q("term")!);
    select("terminal-context-find");

    // A find request, not a visibility set: an open bar takes focus again.
    expect(store.openTerminalSearch).toHaveBeenCalledWith("t1");
  });

  it("Select all selects this tab's terminal buffer", () => {
    act(() => root.render(<Harness />));
    rightClick(q("term")!);
    select("terminal-context-select-all");

    expect(registry.selectAllInTerminal).toHaveBeenCalledWith("t1");
  });

  it("Split right / Split down activate this panel before splitting it", () => {
    act(() => root.render(<Harness panelId="p1" />));
    rightClick(q("term")!);
    select("terminal-context-split-right");

    expect(store.setActivePanel).toHaveBeenCalledWith("p1");
    expect(splitActivePanel).toHaveBeenCalledWith("horizontal");
    expect(store.setActivePanel.mock.invocationCallOrder[0]).toBeLessThan(
      splitActivePanel.mock.invocationCallOrder[0]
    );

    rightClick(q("term")!);
    select("terminal-context-split-down");
    expect(splitActivePanel).toHaveBeenLastCalledWith("vertical");
  });

  it("keeps Copy selection as the first row, off with a reason, without a selection (#9864)", () => {
    registry.getTerminalSelection.mockReturnValue(undefined);
    act(() => root.render(<Harness panelId="p1" />));
    rightClick(q("term")!);

    const items = Array.from(
      document.querySelectorAll<HTMLElement>("[data-testid^='terminal-context-']")
    );
    expect(items[0].dataset.testid).toBe("terminal-context-copy-selection");
    const copy = q("terminal-context-copy-selection")!;
    expect(copy.getAttribute("data-disabled")).not.toBeNull();
    expect(copy.textContent).toContain("Select text to copy");
    // It still shows its key, as Paste does while off.
    expect(shortcut("terminal-context-copy-selection")).toBe(getActionAccelerator("copy"));
    select("terminal-context-copy-selection");
    expect(registry.copySelectionToClipboard).not.toHaveBeenCalled();
  });

  it("turns Copy selection on with a selection and copies it (#9864)", () => {
    registry.getTerminalSelection.mockReturnValue("picked");
    act(() => root.render(<Harness panelId="p1" />));
    rightClick(q("term")!);

    const copy = q("terminal-context-copy-selection")!;
    expect(copy.getAttribute("data-disabled")).toBeNull();
    expect(copy.textContent).not.toContain("Select text to copy");
    select("terminal-context-copy-selection");
    expect(registry.copySelectionToClipboard).toHaveBeenCalledWith("t1");
  });

  it("offers Paste while the terminal takes input (#9117)", () => {
    act(() => root.render(<Harness panelId="p1" />));
    rightClick(q("term")!);

    const paste = q("terminal-context-paste")!;
    expect(paste.getAttribute("data-disabled")).toBeNull();
    select("terminal-context-paste");
    expect(registry.pasteToTerminal).toHaveBeenCalledWith("t1");
  });

  it.each([
    ["reconnecting", "The session is reconnecting"],
    ["ended", "The session has ended"],
    ["evicted", "Another window or computer controls this session"],
  ] as const)(
    "disables Paste with its reason while input is paused: %s (#9117)",
    (reason, text) => {
      inputPause.reason = reason;
      act(() => root.render(<Harness panelId="p1" />));
      rightClick(q("term")!);

      const paste = q("terminal-context-paste")!;
      expect(paste.getAttribute("data-disabled")).not.toBeNull();
      expect(paste.textContent).toContain(text);
      select("terminal-context-paste");
      expect(registry.pasteToTerminal).not.toHaveBeenCalled();
    }
  );

  it("disables Split right with its reason on a panel too narrow to split right (#9034)", () => {
    refused.reasons = { horizontal: "This panel is too narrow to split right" };
    act(() => root.render(<Harness panelId="p1" />));
    rightClick(q("term")!);

    const right = q("terminal-context-split-right")!;
    expect(right.getAttribute("data-disabled")).not.toBeNull();
    expect(right.textContent).toContain("This panel is too narrow to split right");
    const down = q("terminal-context-split-down")!;
    expect(down.getAttribute("data-disabled")).toBeNull();

    select("terminal-context-split-right");
    expect(splitActivePanel).not.toHaveBeenCalled();
  });

  it("offers Maximize panel, with its key, maximizing this tab (#8864)", () => {
    act(() => root.render(<Harness panelId="p1" />));
    rightClick(q("term")!);
    expect(q("tab-context-maximize")!.textContent).toContain("Maximize panel");
    expect(shortcut("tab-context-maximize")).toBe(getActionAccelerator("zoom-panel"));
    select("tab-context-maximize");
    expect(store.toggleZoomTab).toHaveBeenCalledWith("t1", "p1");
  });

  it("offers Restore panel inside the maximized view, never Close (#8864)", () => {
    store.zoomedTabId = "t1";
    try {
      act(() => root.render(<Harness />));
      rightClick(q("term")!);
      const item = q("tab-context-maximize")!;
      expect(item.textContent).toContain("Restore panel");
      expect(item.textContent).not.toMatch(/close/i);
      select("tab-context-maximize");
      expect(store.toggleZoomTab).toHaveBeenCalledWith("t1", "p1");
    } finally {
      store.zoomedTabId = null;
    }
  });

  it("offers Merge panel, with its key, after Split while the window is split (#9750)", () => {
    merge.target = { id: "p2" };
    act(() => root.render(<Harness panelId="p1" />));
    rightClick(q("term")!);
    const row = q("terminal-context-merge-panel")!;
    expect(row.textContent).toContain(actionLabel("merge-panel"));
    expect(shortcut("terminal-context-merge-panel")).toBe(
      getActionAccelerator("merge-panel") ?? undefined
    );
    expect(row.previousElementSibling?.getAttribute("data-testid")).toBe(
      "terminal-context-split-down"
    );
    select("terminal-context-merge-panel");
    expect(merge.mergePanel).toHaveBeenCalledWith("p1");
    merge.target = null;
  });

  it("offers no Merge panel in a window that is not split (#9750)", () => {
    merge.target = null;
    act(() => root.render(<Harness panelId="p1" />));
    rightClick(q("term")!);
    expect(q("terminal-context-split-right")).not.toBeNull();
    expect(q("terminal-context-merge-panel")).toBeNull();
  });

  it("offers no split without a panel (the zoom overlay)", () => {
    act(() => root.render(<Harness />));
    rightClick(q("term")!);

    expect(q("terminal-context-find")).not.toBeNull();
    expect(q("terminal-context-split-right")).toBeNull();
    expect(q("terminal-context-split-down")).toBeNull();
  });
});

describe("TerminalContextMenu on a link (#8494)", () => {
  const select = (testId: string) => {
    act(() => {
      q(testId)!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
  };
  /** Open the file path's "Path ▸" submenu (#9938). */
  const openPath = () => act(() => q("terminal-context-path")!.click());
  const flush = async () => {
    await act(async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });
  };

  afterEach(() => {
    clearHoveredTerminalLink("t1");
    answerTerminalLinkConfirm(false);
  });

  it("offers no link items when the right-click is not on a link", () => {
    act(() => root.render(<Harness />));
    rightClick(q("term")!);

    expect(q("terminal-context-paste")).not.toBeNull();
    expect(q("terminal-context-open-link")).toBeNull();
    expect(q("terminal-context-copy-link")).toBeNull();
  });

  it("puts Open link and Copy link address at the top", () => {
    rememberHoveredTerminalLink("t1", {
      uri: "https://example.com/x",
      text: "https://example.com/x",
    });
    act(() => root.render(<Harness />));
    rightClick(q("term")!);

    const items = Array.from(
      document.querySelectorAll<HTMLElement>("[data-testid^='terminal-context-']")
    );
    expect(items[0].dataset.testid).toBe("terminal-context-open-link");
    expect(items[0].textContent).toContain("Open link");
    expect(items[1].dataset.testid).toBe("terminal-context-copy-link");
    expect(items[1].textContent).toContain("Copy link address");
  });

  it("copies the whole address of a link that wraps over several rows", async () => {
    const url = "https://example.com/a/very/long/path/that/wraps/over/several/rows";
    rememberHoveredTerminalLink("t1", { uri: url, text: url });
    act(() => root.render(<Harness />));
    rightClick(q("term")!);
    select("terminal-context-copy-link");
    await flush();

    expect(writeText).toHaveBeenCalledWith(url);
  });

  it("opens a plain URL through safeOpenExternal", async () => {
    rememberHoveredTerminalLink("t1", {
      uri: "https://example.com/x",
      text: "https://example.com/x",
    });
    act(() => root.render(<Harness />));
    rightClick(q("term")!);
    select("terminal-context-open-link");
    await flush();

    expect(openExternalUrl).toHaveBeenCalledWith("https://example.com/x");
  });

  it("leads with Open file on a file path and folds Reveal and Copy path into Path ▸ (#8834, #9938)", () => {
    rememberHoveredTerminalLink("t1", {
      uri: "/work/repo/src/main.rs",
      text: "src/main.rs:42:7",
      file: { path: "/work/repo/src/main.rs", line: 42, col: 7 },
    });
    act(() => root.render(<Harness />));
    rightClick(q("term")!);

    const items = Array.from(
      document.querySelectorAll<HTMLElement>("[data-testid^='terminal-context-']")
    );
    expect(items[0].dataset.testid).toBe("terminal-context-open-file");
    expect(items[0].textContent).toContain("Open file");
    expect(items[1].dataset.testid).toBe("terminal-context-path");
    expect(items[1].textContent?.trim()).toBe("Path");
    // Neither is a row of the menu itself: the minimum window holds it whole (#8978).
    expect(q("terminal-context-reveal-in-file-browser")).toBeNull();
    expect(q("terminal-context-copy-path")).toBeNull();
    expect(q("terminal-context-open-link")).toBeNull();
    expect(q("terminal-context-copy-link")).toBeNull();

    openPath();
    const rows = Array.from(
      q("terminal-context-path-submenu")!.querySelectorAll<HTMLElement>('[role="menuitem"]')
    );
    expect(rows.map((el) => el.dataset.testid)).toEqual([
      "terminal-context-reveal-in-file-browser",
      "terminal-context-copy-path",
    ]);
    expect(rows[0].textContent).toContain("Reveal in file browser");
    expect(rows[1].textContent).toContain("Copy path");
  });

  it("leaves the off Copy selection row out under a path, whose own Copy path leads (#9864)", () => {
    // The minimum window holds the menu whole only without it (#8978).
    registry.getTerminalSelection.mockReturnValue(undefined);
    rememberHoveredTerminalLink("t1", {
      uri: "/work/repo/notes.txt",
      text: "notes.txt",
      file: { path: "/work/repo/notes.txt" },
    });
    act(() => root.render(<Harness panelId="p1" />));
    rightClick(q("term")!);

    expect(q("terminal-context-path")).not.toBeNull();
    expect(q("terminal-context-copy-selection")).toBeNull();
  });

  it("keeps Copy selection under a link while text is selected (#9864)", () => {
    registry.getTerminalSelection.mockReturnValue("picked");
    rememberHoveredTerminalLink("t1", {
      uri: "https://example.com/x",
      text: "https://example.com/x",
    });
    act(() => root.render(<Harness panelId="p1" />));
    rightClick(q("term")!);

    expect(q("terminal-context-copy-link")).not.toBeNull();
    expect(q("terminal-context-copy-selection")!.getAttribute("data-disabled")).toBeNull();
  });

  const hint = (testId: string) =>
    q(testId)!.querySelector(".ui-menu__shortcut")?.textContent ?? undefined;

  // The tests render the Windows/Linux form (isMac is mocked off).
  it("shows Ctrl+click, the click that opens it, on Open link (#9864)", () => {
    rememberHoveredTerminalLink("t1", {
      uri: "https://example.com/x",
      text: "https://example.com/x",
    });
    act(() => root.render(<Harness />));
    rightClick(q("term")!);
    expect(hint("terminal-context-open-link")).toBe("Ctrl+click");
  });

  it("shows Ctrl+click, the click that opens it, on Open file (#9864)", () => {
    rememberHoveredTerminalLink("t1", {
      uri: "/work/repo/src/main.rs",
      text: "src/main.rs",
      file: { path: "/work/repo/src/main.rs" },
    });
    act(() => root.render(<Harness />));
    rightClick(q("term")!);
    expect(hint("terminal-context-open-file")).toBe("Ctrl+click");
  });

  it("offers Reveal in file browser and Copy path, not Open file, on a folder (#8872)", async () => {
    const file = { path: "/srv/app/src", kind: "dir" as const, tabId: "t1" };
    rememberHoveredTerminalLink("t1", { uri: file.path, text: "src/", file });
    act(() => root.render(<Harness />));
    rightClick(q("term")!);

    expect(q("terminal-context-open-file")).toBeNull();
    // Two rows of its own, no Path ▸: a folder's group is already as short.
    expect(q("terminal-context-path")).toBeNull();
    expect(q("terminal-context-copy-path")).not.toBeNull();
    select("terminal-context-reveal-in-file-browser");
    await flush();
    expect(revealTerminalFileTarget).toHaveBeenCalledWith(file);
  });

  it("opens a file path in the editor at its line and column", async () => {
    const file = { path: "/work/repo/src/main.rs", line: 42, col: 7 };
    rememberHoveredTerminalLink("t1", { uri: file.path, text: "src/main.rs:42:7", file });
    act(() => root.render(<Harness />));
    rightClick(q("term")!);
    select("terminal-context-open-file");
    await flush();

    expect(openTerminalFileTarget).toHaveBeenCalledWith(file);
    expect(openExternalUrl).not.toHaveBeenCalled();
  });

  it("copies the resolved absolute path", async () => {
    const file = { path: "/work/repo/src/main.rs", line: 42 };
    rememberHoveredTerminalLink("t1", { uri: file.path, text: "src/main.rs:42", file });
    act(() => root.render(<Harness />));
    rightClick(q("term")!);
    openPath();
    select("terminal-context-copy-path");
    await flush();

    expect(writeText).toHaveBeenCalledWith("/work/repo/src/main.rs");
  });

  it("reveals a file path from Path ▸ (#9938)", async () => {
    const file = { path: "/work/repo/src/main.rs" };
    rememberHoveredTerminalLink("t1", { uri: file.path, text: "src/main.rs", file });
    act(() => root.render(<Harness />));
    rightClick(q("term")!);
    openPath();
    select("terminal-context-reveal-in-file-browser");
    await flush();

    expect(revealTerminalFileTarget).toHaveBeenCalledWith(file);
  });

  it("keeps the OSC 8 confirmation when the link text is not its target", async () => {
    rememberHoveredTerminalLink("t1", { uri: "https://evil.example/x", text: "docs" });
    act(() => root.render(<Harness />));
    rightClick(q("term")!);
    select("terminal-context-open-link");
    await flush();

    expect(useTerminalLinkConfirmStore.getState().pending).toEqual({
      uri: "https://evil.example/x",
      text: "docs",
    });
    expect(openExternalUrl).not.toHaveBeenCalled();
  });
});

describe("TerminalContextMenu inside a marked command (#9862)", () => {
  const command = { exitCode: 2 };
  const tracker = {
    commandAtLine: vi.fn((line: number) => (line === 3 ? command : null)),
    getCommandOutput: vi.fn(() => "alpha\nbeta"),
    selectCommandOutput: vi.fn(() => true),
    // Output ▸'s last-command rows read whether the shell marks commands.
    hasMarks: vi.fn(() => true),
  };
  let unregister: () => void;

  /** A terminal of 10 rows, 16px each, scrolled so its top row is buffer line 3. */
  function xtermAt(viewportY: number) {
    const element = document.createElement("div");
    element.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 400, height: 160, right: 400, bottom: 160 }) as DOMRect;
    return { element, rows: 10, buffer: { active: { viewportY } } };
  }

  beforeEach(() => {
    unregister = registerCommandMarkTracker("t1", tracker as unknown as CommandMarkTracker);
  });
  afterEach(() => {
    unregister();
    registry.getTerminalHandles.mockImplementation(() => undefined);
  });

  function withXterm(viewportY: number) {
    registry.getTerminalHandles.mockImplementation(() => ({ xterm: xtermAt(viewportY) }));
  }

  it("adds Copy output and Select output for the command under the pointer", async () => {
    withXterm(3); // the right-click at y=10 lands on row 0 = buffer line 3
    act(() => root.render(<Harness />));
    rightClick(q("term")!);

    expect(tracker.commandAtLine).toHaveBeenCalledWith(3);
    const copy = q("terminal-context-copy-output")!;
    expect(copy.textContent).toContain("Copy output");
    expect(q("terminal-context-select-output")!.textContent).toContain("Select output");
    // The command's rows lead the menu, above Paste.
    const rows = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    expect(rows.indexOf(copy)).toBeLessThan(rows.indexOf(q("terminal-context-paste")!));

    act(() => {
      copy.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    await act(async () => {});
    expect(tracker.getCommandOutput).toHaveBeenCalledWith(command);
    expect(writeText).toHaveBeenCalledWith("alpha\nbeta");
  });

  it("leaves the off Copy selection row out under a command, whose Copy output leads (#9864)", () => {
    registry.getTerminalSelection.mockReturnValue(undefined);
    withXterm(3);
    act(() => root.render(<Harness />));
    rightClick(q("term")!);

    expect(q("terminal-context-copy-output")).not.toBeNull();
    expect(q("terminal-context-copy-selection")).toBeNull();
  });

  describe("on a link or path inside the command (#9938)", () => {
    afterEach(() => clearHoveredTerminalLink("t1"));
    const rowIds = () =>
      Array.from(document.querySelectorAll<HTMLElement>('[role="menu"] > [role="menuitem"]')).map(
        (el) => el.dataset.testid
      );

    for (const selection of [undefined, "picked"]) {
      it(`leads with the path and moves the command's rows into Output ▸${selection ? ", with a selection" : ""}`, async () => {
        registry.getTerminalSelection.mockReturnValue(selection);
        withXterm(3);
        rememberHoveredTerminalLink("t1", {
          uri: "/work/repo/notes.txt",
          text: "notes.txt",
          file: { path: "/work/repo/notes.txt" },
        });
        act(() => root.render(<Harness panelId="p1" />));
        rightClick(q("term")!);

        const ids = rowIds();
        expect(ids.slice(0, 2)).toEqual(["terminal-context-open-file", "terminal-context-path"]);
        expect(ids).not.toContain("terminal-context-copy-output");
        expect(ids).not.toContain("terminal-context-select-output");
        expect(ids.includes("terminal-context-copy-selection")).toBe(selection !== undefined);

        act(() => q("tab-context-output")!.click());
        const sub = q("tab-context-output-submenu")!;
        const subIds = Array.from(sub.querySelectorAll<HTMLElement>('[role="menuitem"]')).map(
          (el) => el.dataset.testid
        );
        // After the whole output's rows, before the last command's.
        expect(subIds).toEqual([
          "tab-context-copy",
          "tab-context-save",
          "tab-context-open-in-editor",
          "terminal-context-copy-output",
          "terminal-context-select-output",
          "tab-context-copy-last-output",
          "tab-context-select-last-output",
        ]);
        expect(q("terminal-context-copy-output")!.textContent).toContain(
          "Copy this command's output"
        );
        expect(q("terminal-context-select-output")!.textContent).toContain(
          "Select this command's output"
        );

        act(() => {
          q("terminal-context-copy-output")!.dispatchEvent(
            new MouseEvent("click", { bubbles: true, cancelable: true })
          );
        });
        await act(async () => {});
        expect(writeText).toHaveBeenCalledWith("alpha\nbeta");
      });
    }

    it("keeps the command's rows leading without a link (#9862)", () => {
      registry.getTerminalSelection.mockReturnValue("picked");
      withXterm(3);
      act(() => root.render(<Harness panelId="p1" />));
      rightClick(q("term")!);

      expect(rowIds().slice(0, 3)).toEqual([
        "terminal-context-copy-output",
        "terminal-context-select-output",
        "terminal-context-copy-selection",
      ]);
      expect(q("terminal-context-copy-output")!.textContent).toContain("Copy output");
    });
  });

  it("adds nothing when the right-click is outside every marked command", () => {
    withXterm(20);
    act(() => root.render(<Harness />));
    rightClick(q("term")!);

    expect(q("terminal-context-paste")).not.toBeNull();
    expect(q("terminal-context-copy-output")).toBeNull();
  });
});

// On Windows the default right-click is Quick copy/paste. The terminal menu
// (link rows, Find, Split, Clear, Reset, Output) must still be reachable
// (#9859): Shift+right-click, a right-click on a link, or the keyboard
// context-menu key opens it. The Menu key never pastes.
describe("TerminalContextMenu quick copy/paste routes to the menu (#9859)", () => {
  function pointerRightClick(
    el: HTMLElement,
    init: { shiftKey?: boolean; ctrlKey?: boolean; button?: number } = {}
  ) {
    const button = init.button ?? 2;
    act(() => {
      el.dispatchEvent(
        new MouseEvent("mousedown", {
          bubbles: true,
          cancelable: true,
          button,
          shiftKey: init.shiftKey,
          ctrlKey: init.ctrlKey,
        })
      );
      el.dispatchEvent(
        new MouseEvent("mouseup", {
          bubbles: true,
          cancelable: true,
          button,
          shiftKey: init.shiftKey,
        })
      );
      el.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          button,
          shiftKey: init.shiftKey,
          ctrlKey: init.ctrlKey,
          clientX: 10,
          clientY: 10,
        })
      );
    });
  }

  /** The keyboard Menu key / Shift+F10: a contextmenu with no pointer press before it. */
  function keyboardContextMenu(el: HTMLElement, init: { shiftKey?: boolean } = {}) {
    act(() => {
      el.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          button: 0,
          shiftKey: init.shiftKey,
        })
      );
    });
  }

  beforeEach(() => {
    windows = true;
    registry.isMouseReportingActive.mockReturnValue(false);
  });

  afterEach(() => {
    clearHoveredTerminalLink("t1");
    registry.isMouseReportingActive.mockReturnValue(false);
  });

  it("a plain right-click still pastes and opens no menu", () => {
    act(() => root.render(<Harness />));
    pointerRightClick(q("term")!);

    expect(registry.pasteToTerminal).toHaveBeenCalledWith("t1");
    expect(q("terminal-context-paste")).toBeNull();
  });

  it("a plain right-click with a selection copies it and opens no menu", async () => {
    registry.getTerminalSelection.mockReturnValue("picked");
    act(() => root.render(<Harness />));
    const term = q("term")!;
    act(() => {
      term.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 2 }));
    });
    pointerRightClick(term);
    await act(async () => {
      await Promise.resolve();
    });

    expect(writeText).toHaveBeenCalledWith("picked");
    expect(registry.pasteToTerminal).not.toHaveBeenCalled();
    expect(q("terminal-context-paste")).toBeNull();
  });

  it("Shift+right-click opens the full terminal menu and does not paste", () => {
    act(() => root.render(<Harness panelId="p1" />));
    pointerRightClick(q("term")!, { shiftKey: true });

    expect(registry.pasteToTerminal).not.toHaveBeenCalled();
    expect(q("terminal-context-paste")).not.toBeNull();
    expect(q("terminal-context-find")).not.toBeNull();
    expect(q("terminal-context-split-right")).not.toBeNull();
    expect(q("tab-context-output")).not.toBeNull();
  });

  it("Shift+right-click opens the menu while the app has mouse reporting on", () => {
    registry.isMouseReportingActive.mockReturnValue(true);
    act(() => root.render(<Harness />));
    pointerRightClick(q("term")!, { shiftKey: true });

    expect(registry.pasteToTerminal).not.toHaveBeenCalled();
    expect(q("terminal-context-paste")).not.toBeNull();
  });

  it("a plain right-click with mouse reporting on still goes to the app only", () => {
    registry.isMouseReportingActive.mockReturnValue(true);
    act(() => root.render(<Harness />));
    pointerRightClick(q("term")!);

    expect(registry.pasteToTerminal).not.toHaveBeenCalled();
    expect(q("terminal-context-paste")).toBeNull();
  });

  it("a right-click on a link opens the menu with the link rows instead of pasting", () => {
    rememberHoveredTerminalLink("t1", {
      uri: "https://example.com/x",
      text: "https://example.com/x",
    });
    act(() => root.render(<Harness />));
    pointerRightClick(q("term")!);

    expect(registry.pasteToTerminal).not.toHaveBeenCalled();
    expect(q("terminal-context-open-link")).not.toBeNull();
    expect(q("terminal-context-copy-link")!.textContent).toContain("Copy link address");
  });

  it("a right-click on a file path offers Reveal in file browser", () => {
    const file = { path: "/work/repo/src/main.rs", line: 42 };
    rememberHoveredTerminalLink("t1", { uri: file.path, text: "src/main.rs:42", file });
    act(() => root.render(<Harness />));
    pointerRightClick(q("term")!);

    expect(registry.pasteToTerminal).not.toHaveBeenCalled();
    // Reveal sits in the path's Path ▸ (#9938).
    act(() => q("terminal-context-path")!.click());
    expect(q("terminal-context-reveal-in-file-browser")).not.toBeNull();
  });

  it("the keyboard Menu key opens the menu and never pastes", () => {
    act(() => root.render(<Harness />));
    keyboardContextMenu(q("term")!);

    expect(registry.pasteToTerminal).not.toHaveBeenCalled();
    expect(writeText).not.toHaveBeenCalled();
    expect(q("terminal-context-paste")).not.toBeNull();
  });

  it("Shift+F10 opens the menu and never pastes", () => {
    act(() => root.render(<Harness />));
    keyboardContextMenu(q("term")!, { shiftKey: true });

    expect(registry.pasteToTerminal).not.toHaveBeenCalled();
    expect(q("terminal-context-paste")).not.toBeNull();
  });

  it("the keyboard Menu key opens the menu even while the app has mouse reporting on", () => {
    registry.isMouseReportingActive.mockReturnValue(true);
    act(() => root.render(<Harness />));
    keyboardContextMenu(q("term")!);

    expect(registry.pasteToTerminal).not.toHaveBeenCalled();
    expect(q("terminal-context-paste")).not.toBeNull();
  });

  it("the keyboard Menu key after an earlier left click still opens the menu", () => {
    act(() => root.render(<Harness />));
    const term = q("term")!;
    act(() => {
      term.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
      term.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
    });
    keyboardContextMenu(term);

    expect(registry.pasteToTerminal).not.toHaveBeenCalled();
    expect(q("terminal-context-paste")).not.toBeNull();
  });

  it("a Control-click (the macOS right-click) runs the quick action when opted in", () => {
    windows = false;
    settings = { rightClickBehavior: "quickAction" };
    act(() => root.render(<Harness />));
    pointerRightClick(q("term")!, { button: 0, ctrlKey: true });

    expect(registry.pasteToTerminal).toHaveBeenCalledWith("t1");
    expect(q("terminal-context-paste")).toBeNull();
  });

  it("with the context menu behaviour, the Menu key opens the menu while mouse reporting is on", () => {
    windows = false;
    registry.isMouseReportingActive.mockReturnValue(true);
    act(() => root.render(<Harness />));
    keyboardContextMenu(q("term")!);

    expect(q("terminal-context-paste")).not.toBeNull();
    expect(registry.pasteToTerminal).not.toHaveBeenCalled();
  });

  describe("inside a marked command (#9862)", () => {
    const command = { exitCode: 1 };
    const tracker = {
      commandAtLine: vi.fn((line: number) => (line === 5 ? command : null)),
      getCommandOutput: vi.fn(() => "oops"),
      selectCommandOutput: vi.fn(() => true),
    };
    let unregister: () => void;

    beforeEach(() => {
      unregister = registerCommandMarkTracker("t1", tracker as unknown as CommandMarkTracker);
      // 10 rows of 16px, scrolled so the top row is buffer line 5.
      const element = document.createElement("div");
      element.getBoundingClientRect = () =>
        ({ left: 0, top: 0, width: 400, height: 160, right: 400, bottom: 160 }) as DOMRect;
      registry.getTerminalHandles.mockImplementation(() => ({
        xterm: { element, rows: 10, buffer: { active: { viewportY: 5 } } },
      }));
    });
    afterEach(() => {
      unregister();
      registry.getTerminalHandles.mockImplementation(() => undefined);
    });

    it("Shift+right-click on the command adds its output rows", () => {
      act(() => root.render(<Harness />));
      pointerRightClick(q("term")!, { shiftKey: true });

      expect(registry.pasteToTerminal).not.toHaveBeenCalled();
      expect(tracker.commandAtLine).toHaveBeenCalledWith(5);
      expect(q("terminal-context-copy-output")).not.toBeNull();
      expect(q("terminal-context-select-output")).not.toBeNull();
    });

    it("the Menu key adds the rows of the command at the menu's point", () => {
      act(() => root.render(<Harness />));
      keyboardContextMenu(q("term")!);

      expect(registry.pasteToTerminal).not.toHaveBeenCalled();
      expect(q("terminal-context-copy-output")).not.toBeNull();
    });

    it("a plain right-click still pastes and asks for no command", () => {
      act(() => root.render(<Harness />));
      pointerRightClick(q("term")!);

      expect(registry.pasteToTerminal).toHaveBeenCalledWith("t1");
      expect(q("terminal-context-copy-output")).toBeNull();
    });
  });
});
