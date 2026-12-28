/**
 * A pinned tab in the strip (#7060): a pin instead of the close X, a Pin/Unpin
 * menu item, bulk closes that name the pinned tabs they keep, and moves that
 * stop at the pinned boundary.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { StripTab, type StripTabActions } from "./StripTab";
import { TooltipProvider } from "@/components/ui";
import { offReasonOf } from "@/test/offReason";
import type { TerminalTab, TabContentType } from "@/types/terminal";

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

/** Tab `index` of a strip of `count` whose first `pinnedCount` are pinned. */
function renderStripTab(
  tab: TerminalTab,
  actions: StripTabActions,
  index: number,
  count: number,
  pinnedCount: number
) {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => {
    root!.render(
      <TooltipProvider delayDuration={0}>
        <StripTab
          tab={tab}
          actions={actions}
          index={index}
          count={count}
          pinnedCount={pinnedCount}
          liveSession={false}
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
}

const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

function openMenu() {
  act(() => {
    q("tab-t1")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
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

describe("a pinned tab in the strip (#7060)", () => {
  it("shows a pin instead of the close X and says it is pinned", () => {
    renderStripTab(makeTab("terminal", { pinned: true }), makeActions(), 0, 3, 1);
    expect(q("tab-close-t1")).toBeNull();
    const glyph = q("tab-pin-t1");
    expect(glyph).not.toBeNull();
    expect(glyph!.getAttribute("aria-label")).toBe("Pinned");
    expect(q("tab-t1")!.className).toContain("tab--pinned");
  });

  it("keeps the close X on an unpinned tab", () => {
    renderStripTab(makeTab("terminal", {}), makeActions(), 1, 3, 1);
    expect(q("tab-close-t1")).not.toBeNull();
    expect(q("tab-pin-t1")).toBeNull();
  });

  it("offers Pin tab, or Unpin tab when pinned, and calls the toggle", () => {
    const actions = makeActions();
    renderStripTab(makeTab("settings", {}), actions, 1, 3, 0);
    openMenu();
    expect(q("tab-context-pin")!.textContent).toContain("Pin tab");
    click("tab-context-pin");
    expect(actions.togglePinned).toHaveBeenCalledWith("t1");
    act(() => root!.unmount());
    root = null;
    document.body.innerHTML = "";
    renderStripTab(makeTab("settings", { pinned: true }), makeActions(), 0, 3, 1);
    openMenu();
    expect(q("tab-context-pin")!.textContent).toContain("Unpin tab");
  });

  it("names the pinned tabs each bulk close keeps", () => {
    // [P, P(this), u, u]: others keep 1, right keeps 0, all keeps 2.
    const actions = makeActions();
    renderStripTab(makeTab("terminal", { pinned: true }), actions, 1, 4, 2);
    openMenu();
    expect(q("tab-context-close-others")!.textContent).toContain("keeps 1 pinned");
    expect(q("tab-context-close-right")!.textContent).not.toContain("pinned");
    expect(q("tab-context-close-all")!.textContent).toContain("keeps 2 pinned");
    click("tab-context-close-all");
    expect(actions.closeAll).toHaveBeenCalledWith("t1");
  });

  it("leaves out a bulk close that would close nothing", () => {
    // [P, P(this)]: every other tab is pinned.
    renderStripTab(makeTab("terminal", { pinned: true }), makeActions(), 1, 2, 2);
    openMenu();
    expect(q("tab-context-close-others")).toBeNull();
    expect(q("tab-context-close-right")).toBeNull();
    expect(q("tab-context-close-all")).toBeNull();
  });

  it("does not move a tab across the pinned boundary", () => {
    // The last pinned tab cannot move right, the first unpinned one not left.
    renderStripTab(makeTab("terminal", { pinned: true }), makeActions(), 1, 4, 2);
    openMenu();
    expect(q("tab-context-move-right")!.hasAttribute("data-disabled")).toBe(true);
    expect(q("tab-context-move-left")!.hasAttribute("data-disabled")).toBe(false);
    // Off with a reason (#9752), not a dead row.
    expect(offReasonOf(q("tab-context-move-right"))).toBe("Pinned tabs stay before the others");
    expect(offReasonOf(q("tab-context-move-left"))).toBeNull();
    act(() => root!.unmount());
    root = null;
    document.body.innerHTML = "";
    renderStripTab(makeTab("terminal", {}), makeActions(), 2, 4, 2);
    openMenu();
    expect(q("tab-context-move-left")!.hasAttribute("data-disabled")).toBe(true);
    expect(q("tab-context-move-right")!.hasAttribute("data-disabled")).toBe(false);
    expect(offReasonOf(q("tab-context-move-left"))).toBe("Pinned tabs stay before the others");
  });

  it("says a strip end's move is off because the tab is first or last (#9752)", () => {
    renderStripTab(makeTab("terminal", {}), makeActions(), 0, 3, 0);
    openMenu();
    expect(offReasonOf(q("tab-context-move-left"))).toBe("Already the first tab");
    expect(offReasonOf(q("tab-context-move-right"))).toBeNull();
    act(() => root!.unmount());
    root = null;
    document.body.innerHTML = "";
    renderStripTab(makeTab("terminal", {}), makeActions(), 2, 3, 0);
    openMenu();
    expect(offReasonOf(q("tab-context-move-right"))).toBe("Already the last tab");
    expect(offReasonOf(q("tab-context-move-left"))).toBeNull();
  });
});
