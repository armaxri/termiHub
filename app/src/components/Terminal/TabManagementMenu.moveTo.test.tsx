/**
 * The tab menu's moves fit one "Move to ▸" row (#9916): Move left and Move
 * right stay at the top level with their keys, and every destination (a new
 * or existing panel, tab group or window, and the whole panel to a window)
 * is one submenu, so a split, a second window or a closed tab no longer
 * pushes the close rows off a small window.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

vi.mock("@/utils/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/platform")>()),
  isMac: () => false,
}));

import { ContextMenuContent, ContextMenuRoot, ContextMenuTrigger } from "@/components/ui";
import { clearOverrides, setOverride } from "@/services/keybindings";
import { TabManagementMove, type TabManagementActions } from "./TabManagementMenu";
import { STRIP_ONLY_TAB_ITEMS } from "./terminalTabMenuItems";
import type { PanelMoveTarget } from "@/utils/panelTargets";
import type { WindowInfo } from "@/types/window";

let container: HTMLDivElement;
let root: Root;

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const shortcut = (testId: string) =>
  q(testId)!.querySelector(".ui-menu__shortcut")?.textContent ?? undefined;

const TARGETS: PanelMoveTarget[] = [
  { panelId: "p2", place: "Right", activeTitle: "logs", direction: "right" },
  { panelId: "p3", place: "Pane 3", activeTitle: null },
];
const WINDOWS: WindowInfo[] = [
  { label: "main", tabCount: 2, activeTabTitle: "zsh" },
  { label: "win-2", tabCount: 3, activeTabTitle: "build-server" },
];

type MoveProps = Parameters<typeof TabManagementMove>[0];

function openMenu(props: Partial<MoveProps> & Partial<TabManagementActions> = {}) {
  act(() =>
    root.render(
      <ContextMenuRoot>
        <ContextMenuTrigger asChild>
          <div data-testid="tab">tab</div>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <TabManagementMove {...props} />
        </ContextMenuContent>
      </ContextMenuRoot>
    )
  );
  act(() => {
    q("tab")!.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 })
    );
  });
}

function openSubmenu(testId: string) {
  const trigger = q(testId)!;
  act(() => trigger.focus());
  act(() => {
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })
    );
  });
}

function select(testId: string) {
  act(() => {
    q(testId)!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
    );
  });
}

function everyMove() {
  return {
    onMoveLeft: vi.fn(),
    onMoveRight: vi.fn(),
    onMoveToNewPanel: vi.fn(),
    moveTargets: TARGETS,
    onMoveToPanel: vi.fn(),
    tabGroupTargets: [{ id: "g-lab", name: "Lab", color: "#f00" }],
    onMoveToTabGroup: vi.fn(),
    onMoveToNewWindow: vi.fn(),
    onMoveToWindow: vi.fn(),
    onMovePanelToWindow: vi.fn(),
    windows: WINDOWS,
    currentWindowLabel: "main",
  };
}

/** The menu's own top-level rows: those not inside a submenu. */
function topLevelRows(): string[] {
  const menu = document.querySelector('[role="menu"]')!;
  return Array.from(menu.querySelectorAll<HTMLElement>("[data-testid]"))
    .filter((el) => el.closest('[role="menu"]') === menu)
    .map((el) => el.dataset.testid!);
}

beforeEach(() => {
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

describe("Move to ▸ (#9916)", () => {
  it("keeps Move left / Move right and folds every destination into one row", () => {
    openMenu(everyMove());
    expect(topLevelRows()).toEqual([
      "tab-context-move-left",
      "tab-context-move-right",
      "tab-context-move-to",
    ]);
    expect(q("tab-context-move-to")!.textContent).toContain("Move to");
  });

  it("lists the panels, tab groups and windows in the submenu, by kind", () => {
    openMenu(everyMove());
    openSubmenu("tab-context-move-to");
    const sub = q("tab-context-move-to-submenu")!;
    const rows = Array.from(sub.querySelectorAll<HTMLElement>("[data-testid]"))
      .filter((el) => el.closest('[role="menu"]') === sub)
      .map((el) => el.dataset.testid);
    expect(rows).toEqual([
      "tab-context-move-new-panel",
      "tab-context-move-panel-p2",
      "tab-context-move-panel-p3",
      "tab-context-move-group-new",
      "tab-context-move-group-g-lab",
      "tab-context-move-new-window",
      "tab-context-move-window-main",
      "tab-context-move-window-win-2",
      "tab-context-move-all-window",
    ]);
    expect(q("tab-context-move-new-panel")!.textContent).toContain("New panel");
    expect(q("tab-context-move-panel-p2")!.textContent).toContain("Right panel");
    expect(q("tab-context-move-panel-p2")!.textContent).toContain("logs");
    expect(q("tab-context-move-panel-p3")!.textContent).toContain("Pane 3");
    expect(q("tab-context-move-group-g-lab")!.textContent).toContain("Lab");
    expect(q("tab-context-move-group-new")!.textContent).toContain("New tab group");
    expect(q("tab-context-move-new-window")!.textContent).toContain("New window");
    expect(q("tab-context-move-window-win-2")!.textContent).toContain("build-server · 3 tabs");
    // The window the menu opened in is listed, off, and says so.
    expect(q("tab-context-move-window-main")!.getAttribute("data-disabled")).not.toBeNull();
    expect(q("tab-context-move-window-main")!.textContent).toContain("current");
    expect(q("tab-context-move-all-window")!.textContent).toContain("Whole panel to window");
  });

  it("shows each destination's key", () => {
    setOverride("move-tab-to-panel-right", { key: "ArrowRight", ctrl: true, alt: true });
    setOverride("move-tab-to-new-window", { key: "N", ctrl: true, alt: true });
    openMenu(everyMove());
    openSubmenu("tab-context-move-to");
    expect(shortcut("tab-context-move-panel-p2")).toBe("Ctrl+Alt+Right");
    expect(shortcut("tab-context-move-panel-p3")).toBeUndefined();
    expect(shortcut("tab-context-move-new-window")).toBe("Ctrl+Alt+N");
  });

  it("runs the move a row names", () => {
    const moves = everyMove();
    openMenu(moves);
    openSubmenu("tab-context-move-to");
    select("tab-context-move-panel-p2");
    expect(moves.onMoveToPanel).toHaveBeenCalledWith("p2");

    openMenu(moves);
    openSubmenu("tab-context-move-to");
    select("tab-context-move-window-win-2");
    expect(moves.onMoveToWindow).toHaveBeenCalledWith("win-2");

    openMenu(moves);
    openSubmenu("tab-context-move-to");
    select("tab-context-move-group-new");
    expect(moves.onMoveToTabGroup).toHaveBeenCalledWith({ kind: "new" });

    openMenu(moves);
    openSubmenu("tab-context-move-to");
    select("tab-context-move-new-window");
    expect(moves.onMoveToNewWindow).toHaveBeenCalled();

    openMenu(moves);
    openSubmenu("tab-context-move-to");
    openSubmenu("tab-context-move-all-window");
    select("tab-context-move-all-window-win-2");
    expect(moves.onMovePanelToWindow).toHaveBeenCalledWith({ kind: "existing", label: "win-2" });
  });

  it("lists the windows only when another one is open", () => {
    openMenu({ ...everyMove(), windows: [WINDOWS[0]] });
    openSubmenu("tab-context-move-to");
    expect(q("tab-context-move-new-window")).not.toBeNull();
    expect(q("tab-context-move-window-main")).toBeNull();
  });

  it("leaves Move to out when the tab has nowhere to go", () => {
    openMenu({ onMoveLeft: vi.fn() });
    expect(topLevelRows()).toEqual(["tab-context-move-left", "tab-context-move-right"]);
    expect(q("tab-context-move-to")).toBeNull();
  });

  it("keeps the reasons of a greyed Move left / Move right", () => {
    openMenu({ onMoveRight: vi.fn(), moveOffReasons: { left: "Pinned tabs stay first" } });
    expect(q("tab-context-move-left")!.getAttribute("aria-disabled")).toBe("true");
    expect(q("tab-context-move-left")!.textContent).toContain("Move left");
    expect(document.body.textContent).toContain("Pinned tabs stay first");
  });

  it("is a strip-only row the in-terminal menu leaves out", () => {
    expect(STRIP_ONLY_TAB_ITEMS).toContain("tab-context-move-to");
  });
});
