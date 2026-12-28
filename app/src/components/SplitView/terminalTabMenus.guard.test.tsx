/**
 * Guard (#7928): the tab's right-click menu and the in-terminal context menu
 * are built from the one terminal-tab item list, so they offer the same tab
 * actions in the same order, words and key hints. Only the items that need the
 * strip around a tab (STRIP_ONLY_TAB_ITEMS) are left out of the in-terminal
 * menu, which adds its selection and split items above the list.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { SessionMenuAction } from "@/components/Terminal/terminalTabMenuItems";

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
  getTerminalHandles: vi.fn(() => undefined),
};
vi.mock("@/components/Terminal/TerminalRegistry", () => ({
  useTerminalRegistry: () => registry,
}));

const menuState = {
  sessionAction: null as SessionMenuAction | null,
  liveSession: true,
  automationRunning: false,
};
const runSessionMenuAction = vi.fn();
vi.mock("@/components/Terminal/useTerminalTabMenuState", () => ({
  useTerminalTabMenuState: () => menuState,
  runSessionMenuAction: (...args: unknown[]) => runSessionMenuAction(...args),
  runAutomationIntoTab: vi.fn(),
}));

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

vi.mock("@/utils/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/platform")>()),
  isWindows: () => false,
  isMac: () => false,
}));

import { TooltipProvider } from "@/components/ui";
import { StripTab, type StripTabActions } from "@/components/Terminal/StripTab";
import { STRIP_ONLY_TAB_ITEMS } from "@/components/Terminal/terminalTabMenuItems";
import type { TerminalTab } from "@/types/terminal";
import { TerminalContextMenu } from "./TerminalContextMenu";
import { TerminalTabMenuSection } from "./TerminalTabMenuSection";
import { ZoomOverlay } from "./ZoomOverlay";
import { useAppStore } from "@/store/appStore";

const SSH = {
  type: "ssh",
  config: { host: "h", port: 22, username: "u" },
} as TerminalTab["config"];
const LOCAL = { type: "local", config: {} } as TerminalTab["config"];

function makeTab(
  config: TerminalTab["config"] = SSH,
  contentType: TerminalTab["contentType"] = "terminal"
): TerminalTab {
  return {
    id: "t1",
    sessionId: "sess-1",
    title: "server",
    connectionType: config.type,
    contentType,
    config,
    panelId: "panel-1",
    isActive: true,
  };
}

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

function mount(node: React.ReactNode) {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root!.render(<TooltipProvider delayDuration={0}>{node}</TooltipProvider>));
}

function contextMenu(el: HTMLElement) {
  act(() => {
    el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }));
  });
}

/** The open menu's tab items: test id, words and key hint, in order. */
function tabItems(): Array<{ id: string; label: string; key: string | null }> {
  return Array.from(document.querySelectorAll<HTMLElement>('[role="menu"] [data-testid]'))
    .filter((el) => (el.dataset.testid ?? "").startsWith("tab-context-"))
    .map((el) => {
      const key = el.querySelector(".ui-menu__shortcut")?.textContent ?? null;
      const hint = el.querySelector(".ui-menu__hint")?.textContent ?? "";
      const text = (el.textContent ?? "").replace(key ?? "", "").replace(hint, "");
      return { id: el.dataset.testid ?? "", label: text.trim(), key };
    });
}

function openTabMenu(state: { liveSession: boolean; sessionAction: SessionMenuAction | null }) {
  const tab = makeTab(currentConfig, currentKind);
  mount(
    <StripTab
      tab={tab}
      actions={makeActions()}
      index={1}
      count={3}
      pinnedCount={0}
      liveSession={state.liveSession}
      sessionAction={state.sessionAction}
      horizontalScrolling={false}
      isDirty={false}
      windows={[{ label: "main" }, { label: "win-1" }]}
      currentWindowLabel="main"
      displayTitle={tab.title}
      otherTitles=""
      isRecording={false}
      runningAutomation={null}
      controlledByWindow={null}
      moveTargets={[]}
    />
  );
  contextMenu(q("tab-t1")!);
  const items = tabItems();
  act(() => root!.unmount());
  root = null;
  document.body.innerHTML = "";
  return items;
}

function openTerminalMenu() {
  mount(
    <TerminalContextMenu
      tab={makeTab(currentConfig)}
      tabId="t1"
      quickAction={false}
      triggerTestId="trigger"
      className="terminal-context-trigger"
      horizontalScrolling={false}
      onToggleHorizontalScrolling={vi.fn()}
      onRename={vi.fn()}
      onSetColor={vi.fn()}
      onClose={vi.fn()}
      panelId="panel-1"
    >
      <div data-testid="term">terminal</div>
    </TerminalContextMenu>
  );
  contextMenu(q("term")!);
  return tabItems();
}

/**
 * The maximized view's title menu (#9032), built the way SplitView builds it:
 * the overlay's `menu` is the shared tab section of the zoomed tab.
 */
function openMaximizedTitleMenu() {
  const tab = makeTab(currentConfig, currentKind);
  act(() => useAppStore.setState({ zoomedTabId: tab.id }));
  mount(
    <ZoomOverlay
      title={tab.title}
      icon={null}
      onClose={vi.fn()}
      menu={
        <TerminalTabMenuSection
          tab={tab}
          horizontalScrolling={false}
          onToggleHorizontalScrolling={vi.fn()}
          onRename={vi.fn()}
          onSetColor={vi.fn()}
          onClose={vi.fn()}
        />
      }
    >
      <div />
    </ZoomOverlay>
  );
  contextMenu(q("zoom-overlay-title")!);
  return tabItems();
}

let currentConfig: TerminalTab["config"] = SSH;
let currentKind: TerminalTab["contentType"] = "terminal";

beforeEach(() => {
  vi.clearAllMocks();
  currentConfig = SSH;
  currentKind = "terminal";
  useAppStore.setState({ zoomedTabId: null });
  menuState.sessionAction = null;
  menuState.liveSession = true;
  menuState.automationRunning = false;
});

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.innerHTML = "";
});

const STATES: Array<{
  name: string;
  config: TerminalTab["config"];
  liveSession: boolean;
  sessionAction: SessionMenuAction | null;
}> = [
  { name: "connected", config: SSH, liveSession: true, sessionAction: null },
  { name: "dropped", config: SSH, liveSession: false, sessionAction: "reconnect" },
  { name: "exited local shell", config: LOCAL, liveSession: false, sessionAction: "restart" },
];

describe("one item list for both terminal-tab menus (#7928)", () => {
  it.each(STATES)(
    "$name: the in-terminal menu shows the tab menu's items, in order, words and keys",
    ({ config, liveSession, sessionAction }) => {
      currentConfig = config;
      menuState.liveSession = liveSession;
      menuState.sessionAction = sessionAction;
      const fromTab = openTabMenu({ liveSession, sessionAction }).filter(
        (item) => !STRIP_ONLY_TAB_ITEMS.includes(item.id)
      );
      const fromTerminal = openTerminalMenu();
      expect(fromTab.length).toBeGreaterThan(8);
      expect(fromTerminal).toEqual(fromTab);
    }
  );

  it("a dropped session's in-terminal menu offers Reconnect and runs the overlay's action", () => {
    menuState.liveSession = false;
    menuState.sessionAction = "reconnect";
    openTerminalMenu();
    expect(q("tab-context-session-action")!.textContent?.trim()).toBe("Reconnect");
    expect(q("tab-context-disconnect")).toBeNull();
    act(() => q("tab-context-session-action")!.click());
    expect(runSessionMenuAction).toHaveBeenCalledWith("t1", "reconnect");
  });

  it("an exited local shell's in-terminal menu offers Restart", () => {
    currentConfig = LOCAL;
    menuState.liveSession = false;
    menuState.sessionAction = "restart";
    openTerminalMenu();
    expect(q("tab-context-session-action")!.textContent?.trim()).toBe("Restart");
    act(() => q("tab-context-session-action")!.click());
    expect(runSessionMenuAction).toHaveBeenCalledWith("t1", "restart");
  });

  it.each([
    ...STATES.map((state) => ({ ...state, kind: "terminal" as const })),
    {
      name: "settings tab",
      config: LOCAL,
      liveSession: false,
      sessionAction: null,
      kind: "settings",
    },
    { name: "editor tab", config: LOCAL, liveSession: false, sessionAction: null, kind: "editor" },
  ] as const)(
    "$name: the maximized title menu shows the tab menu's items, minus the strip-only ones (#9032)",
    ({ config, liveSession, sessionAction, kind }) => {
      currentConfig = config;
      currentKind = kind;
      menuState.liveSession = liveSession;
      menuState.sessionAction = sessionAction;
      const fromTab = openTabMenu({ liveSession, sessionAction })
        .filter((item) => !STRIP_ONLY_TAB_ITEMS.includes(item.id))
        // The maximized tab's item restores the panel; same key, other word.
        .map((item) =>
          item.id === "tab-context-maximize" ? { ...item, label: "Restore panel" } : item
        );
      const fromTitle = openMaximizedTitleMenu();
      expect(fromTitle).toEqual(fromTab);
      const ids = fromTitle.map((item) => item.id);
      expect(ids).toContain("tab-context-maximize");
      expect(ids).toContain("tab-context-close");
      expect(fromTitle.find((item) => item.id === "tab-context-maximize")?.key).toBeTruthy();
      expect(fromTitle.find((item) => item.id === "tab-context-close")?.key).toBeTruthy();
    }
  );

  it("the maximized title menu is the shared tab section, not a hand-built list (#9032)", () => {
    const src = readFileSync(resolve(__dirname, "./SplitView.tsx"), "utf8");
    const menu = src.slice(src.indexOf("<ZoomOverlay"), src.indexOf("<PanelErrorBoundary"));
    expect(menu).toContain("<TerminalTabMenuSection");
    expect(src).not.toContain("zoom-context-");
  });

  it("neither menu hand-builds the tab items", () => {
    const read = (file: string) => readFileSync(resolve(__dirname, file), "utf8");
    // Both menus build their tab items with the one list…
    for (const file of ["../Terminal/Tab.tsx", "./TerminalTabMenuSection.tsx"]) {
      expect(read(file), file).toContain("terminalTabMenuItems(");
    }
    expect(read("./TerminalContextMenu.tsx")).toContain("<TerminalTabMenuSection");
    // …and neither spells out an item of it.
    for (const file of ["../Terminal/Tab.tsx", "./TerminalContextMenu.tsx"]) {
      const src = read(file);
      for (const word of ["Save to file", "Copy all", "Clear terminal", "Rename", "Set color"]) {
        expect(src, `${file}: ${word}`).not.toMatch(new RegExp(`>\\s*${word}`));
      }
      for (const id of ["save", "copy", "clear", "rename", "horizontal-scroll", "disconnect"]) {
        expect(src, `${file}: tab-context-${id}`).not.toContain(`"tab-context-${id}"`);
      }
    }
  });
});
