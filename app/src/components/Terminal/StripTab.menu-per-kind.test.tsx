/**
 * Every tab kind's context menu offers the same tab-management items (#7061):
 * Rename, the move items (left/right, panel, new window, window ▸), Set color,
 * Close tab, Close others and Close tabs to the right. Terminal-only items
 * appear only on terminals, and double-click rename is bound exactly where
 * Rename is offered.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { StripTab, type StripTabActions } from "./StripTab";
import { canMoveTabToWindow, tabMenuCapabilities } from "./tabMenuCapabilities";
import { TooltipProvider } from "@/components/ui";
import type { TerminalTab, TabContentType } from "@/types/terminal";
import type { RunningAutomationInfo } from "@/utils/automationTabBadge";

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

const PANEL_ID = "panel-1";

/** One tab of each kind, with the metadata its kind carries (shapes trimmed to what matters). */
const RAW_KINDS: Array<{ kind: TabContentType; extra: Record<string, unknown> }> = [
  { kind: "terminal", extra: { sessionId: "sess-1" } },
  { kind: "settings", extra: {} },
  { kind: "log-viewer", extra: {} },
  { kind: "editor", extra: { editorMeta: { filePath: "/tmp/a.txt", isRemote: false } } },
  { kind: "connection-editor", extra: { connectionEditorMeta: { connectionId: "c1" } } },
  { kind: "tunnel-editor", extra: { tunnelEditorMeta: { tunnelId: "t1" } } },
  { kind: "server-editor", extra: { serverEditorMeta: { serverId: "s1" } } },
  { kind: "workspace-editor", extra: { workspaceEditorMeta: { workspaceId: "w1" } } },
  { kind: "network-diagnostic", extra: { networkDiagnosticMeta: { tool: "ping" } } },
  { kind: "plugin-detail", extra: { pluginDetailMeta: { pluginId: "p1" } } },
  { kind: "transfer-view", extra: { transferViewMeta: { remoteTabId: null } } },
  { kind: "agent-error", extra: { agentErrorMeta: { agentId: "a1" } } },
  { kind: "file-browser", extra: { sessionId: "sess-fb" } },
  { kind: "remote-desktop", extra: { sessionId: "sess-rd" } },
];
const KINDS = RAW_KINDS.map((k) => ({ kind: k.kind, extra: k.extra as Partial<TerminalTab> }));

const SHARED_ITEMS = [
  "tab-context-rename",
  "tab-context-pin",
  "tab-context-move-left",
  "tab-context-move-right",
  "tab-context-move-new-panel",
  "tab-context-move-new-window",
  "tab-context-move-to",
  "tab-context-set-color",
  "tab-context-close",
  "tab-context-close-others",
  "tab-context-close-right",
  "tab-context-close-all",
];

const TERMINAL_ONLY_ITEMS = [
  "tab-context-output",
  "tab-context-clear",
  "tab-context-text-size",
  "tab-context-horizontal-scroll",
  "tab-context-run-automation",
];

function makeTab(kind: TabContentType, extra: Partial<TerminalTab>): TerminalTab {
  return {
    id: "t1",
    sessionId: null,
    title: kind,
    connectionType: "local",
    contentType: kind,
    config: { type: "local", config: {} },
    panelId: PANEL_ID,
    isActive: true,
    ...extra,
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

/** A middle tab of three, so every move and bulk-close item applies. */
function renderStripTab(
  tab: TerminalTab,
  actions: StripTabActions,
  runningAutomation: RunningAutomationInfo | null = null
) {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => {
    root!.render(
      <TooltipProvider delayDuration={0}>
        <StripTab
          tab={tab}
          actions={actions}
          index={1}
          count={3}
          pinnedCount={0}
          liveSession={false}
          horizontalScrolling={false}
          isDirty={false}
          windows={[{ label: "main" }, { label: "win-1" }]}
          currentWindowLabel="main"
          displayTitle={tab.title}
          otherTitles=""
          isRecording={false}
          runningAutomation={runningAutomation}
          controlledByWindow={null}
          moveTargets={[]}
        />
      </TooltipProvider>
    );
  });
}

const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

function openMenu() {
  act(() => {
    q("tab-t1")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
  });
  // The destinations are rows of "Move to ▸" (#9916); open it when it is there.
  const moveTo = q("tab-context-move-to");
  if (!moveTo) return;
  act(() => moveTo.focus());
  act(() => {
    moveTo.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })
    );
  });
}

function click(id: string) {
  act(() => {
    q(id)!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.innerHTML = "";
});

describe("tab menu per tab kind (#7061)", () => {
  it.each(KINDS)("$kind offers every shared tab-management item", ({ kind, extra }) => {
    renderStripTab(makeTab(kind, extra), makeActions());
    openMenu();
    for (const id of SHARED_ITEMS) {
      expect(q(id), `${kind}: ${id}`).not.toBeNull();
    }
  });

  it.each(KINDS)("$kind shows terminal items only on a terminal", ({ kind, extra }) => {
    renderStripTab(makeTab(kind, extra), makeActions());
    openMenu();
    for (const id of TERMINAL_ONLY_ITEMS) {
      if (kind === "terminal") expect(q(id), `${kind}: ${id}`).not.toBeNull();
      else expect(q(id), `${kind}: ${id}`).toBeNull();
    }
  });

  it.each(KINDS)("$kind: the shared items call the tab's actions", async ({ kind, extra }) => {
    const actions = makeActions();
    renderStripTab(makeTab(kind, extra), actions);
    openMenu();
    click("tab-context-rename");
    // Rename starts once the menu has closed (#7929), so its focus return
    // never ends the inline field.
    await vi.waitFor(() => expect(actions.rename).toHaveBeenCalledWith("t1"));
    openMenu();
    click("tab-context-move-new-window");
    expect(actions.moveToNewWindow).toHaveBeenCalledWith("t1");
    openMenu();
    click("tab-context-close-others");
    expect(actions.closeOthers).toHaveBeenCalledWith("t1");
    openMenu();
    click("tab-context-close-right");
    expect(actions.closeToRight).toHaveBeenCalledWith("t1");
  });

  it.each(KINDS)("$kind renames on double-click, as the menu offers", ({ kind, extra }) => {
    const actions = makeActions();
    renderStripTab(makeTab(kind, extra), actions);
    act(() => {
      q("tab-t1")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(actions.rename).toHaveBeenCalledWith("t1");
  });

  it("omits Move to window for a tab the hand-off cannot describe", () => {
    // A file editor without its file metadata has nothing to reopen elsewhere.
    renderStripTab(makeTab("editor", {}), makeActions());
    openMenu();
    expect(q("tab-context-move-new-window")).toBeNull();
    expect(document.querySelector('[data-testid^="tab-context-move-window-"]')).toBeNull();
    // The rest of the shared section stays.
    expect(q("tab-context-rename")).not.toBeNull();
    expect(q("tab-context-close-others")).not.toBeNull();
  });
});

describe("Run automation… on a terminal tab (#7159)", () => {
  it("opens the run picker for that tab", () => {
    const actions = makeActions();
    renderStripTab(makeTab("terminal", { sessionId: "sess-1" }), actions);
    openMenu();
    expect(q("tab-context-run-automation")!.textContent).toContain("Run automation…");
    click("tab-context-run-automation");
    expect(actions.runAutomation).toHaveBeenCalledWith("t1");
  });

  it("offers Stop instead while an automation runs there", () => {
    const running: RunningAutomationInfo = {
      name: "Deploy",
      progress: "1/3",
      progressText: "step 1 of 3",
      waiting: false,
      stop: { kind: "macro" },
    };
    renderStripTab(makeTab("terminal", { sessionId: "sess-1" }), makeActions(), running);
    openMenu();
    expect(q("tab-context-run-automation")).toBeNull();
    expect(q("tab-context-stop-automation")).not.toBeNull();
  });
});

describe("tabMenuCapabilities (#7061)", () => {
  it.each(KINDS)("$kind can be renamed and moved to a window", ({ kind, extra }) => {
    expect(tabMenuCapabilities(makeTab(kind, extra))).toMatchObject({
      rename: true,
      moveToWindow: true,
    });
  });

  it.each(["terminal", "remote-desktop", "file-browser"] as const)(
    "a %s tab moves even before its session exists",
    (kind) => {
      expect(canMoveTabToWindow(makeTab(kind, { sessionId: null }))).toBe(true);
    }
  );

  it("a session-less kind without its metadata does not move", () => {
    expect(canMoveTabToWindow(makeTab("editor", {}))).toBe(false);
    expect(canMoveTabToWindow(makeTab("network-diagnostic", {}))).toBe(false);
  });
});
