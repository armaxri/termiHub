/**
 * Tests for the "Move to window" tab context-menu commands (#1901).
 *
 * Covers that a session tab's context menu exposes "Move to new window" and,
 * when other windows exist, a "Move to window ▸" submenu, and that picking an
 * entry invokes the matching move handler with the right target.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Tab } from "./Tab";
import { TooltipProvider } from "@/components/ui";
import { TerminalTab } from "@/types/terminal";
import type { WindowInfo } from "@/types/window";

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

function makeTab(overrides: Partial<TerminalTab> = {}): TerminalTab {
  return {
    id: "t1",
    sessionId: "sess-1",
    title: "bash",
    connectionType: "local",
    contentType: "terminal",
    config: { type: "local", config: {} },
    panelId: PANEL_ID,
    isActive: true,
    ...overrides,
  };
}

interface RenderOpts {
  tab?: TerminalTab;
  windows?: WindowInfo[];
  currentWindowLabel?: string | null;
  onMoveToNewWindow?: () => void;
  onMoveToWindow?: (label: string) => void;
}

function renderTab(opts: RenderOpts = {}) {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <Tab
          tab={opts.tab ?? makeTab()}
          onActivate={() => {}}
          onClose={() => {}}
          windows={opts.windows ?? []}
          currentWindowLabel={opts.currentWindowLabel ?? "main"}
          onMoveToNewWindow={"onMoveToNewWindow" in opts ? opts.onMoveToNewWindow : () => undefined}
          onMoveToWindow={opts.onMoveToWindow}
        />
      </TooltipProvider>
    );
  });
  return root;
}

/** Open the tab's context menu by dispatching a contextmenu event. */
function openMenu() {
  const trigger = document.querySelector('[data-testid="tab-t1"]');
  act(() => {
    trigger!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
  });
  // The window moves are in "Move to ▸" (#9916); open it when it is there.
  const moveTo = document.querySelector<HTMLElement>('[data-testid="tab-context-move-to"]');
  if (!moveTo) return;
  act(() => moveTo.focus());
  act(() => {
    moveTo.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })
    );
  });
}

/** The listed windows other than the current one (#9916: rows of "Move to ▸"). */
const windowRow = (label: string) =>
  document.querySelector(`[data-testid="tab-context-move-window-${label}"]`);

describe("Tab — Move to window commands (#1901)", () => {
  let root: Root | null = null;

  beforeEach(() => {
    document.body.innerHTML = "";
  });

  afterEach(() => {
    if (root) act(() => root!.unmount());
    root = null;
    document.body.innerHTML = "";
  });

  it("shows 'Move to new window' in a session tab's context menu", () => {
    root = renderTab();
    openMenu();
    expect(document.querySelector('[data-testid="tab-context-move-new-window"]')).not.toBeNull();
  });

  it("invokes onMoveToNewWindow when 'Move to new window' is picked", () => {
    const onMoveToNewWindow = vi.fn();
    root = renderTab({ onMoveToNewWindow });
    openMenu();
    const item = document.querySelector(
      '[data-testid="tab-context-move-new-window"]'
    ) as HTMLElement;
    act(() => item.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(onMoveToNewWindow).toHaveBeenCalledOnce();
  });

  it("lists no windows when only the current window exists", () => {
    root = renderTab({ windows: [{ label: "main" }], currentWindowLabel: "main" });
    openMenu();
    expect(windowRow("main")).toBeNull();
    // The direct tear-out command is still present.
    expect(document.querySelector('[data-testid="tab-context-move-new-window"]')).not.toBeNull();
  });

  it("lists the windows once another window exists, the current one marked", () => {
    root = renderTab({
      windows: [{ label: "main" }, { label: "win-1" }],
      currentWindowLabel: "main",
    });
    openMenu();
    expect(windowRow("win-1")).not.toBeNull();
    expect(windowRow("main")?.textContent).toContain("current");
  });

  it("offers Move commands on a settings tab too (#7061)", () => {
    root = renderTab({
      tab: makeTab({ contentType: "settings", sessionId: null }),
      windows: [{ label: "main" }, { label: "win-1" }],
    });
    openMenu();
    expect(document.querySelector('[data-testid="tab-context-move-new-window"]')).not.toBeNull();
    expect(windowRow("win-1")).not.toBeNull();
  });

  it("omits Move commands when the kind cannot be moved (#7061)", () => {
    root = renderTab({
      windows: [{ label: "main" }, { label: "win-1" }],
      onMoveToNewWindow: undefined,
    });
    openMenu();
    expect(document.querySelector('[data-testid="tab-context-move-new-window"]')).toBeNull();
    expect(windowRow("win-1")).toBeNull();
  });
});
