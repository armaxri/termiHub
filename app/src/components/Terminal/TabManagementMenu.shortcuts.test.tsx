/**
 * The tab menu shows the keys for its actions (#7173): a rebindable action its
 * live binding (nothing once unbound), Move left/right the focused tab's keys.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

vi.mock("@/utils/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/platform")>()),
  // Accelerators render in the Windows/Linux form, independent of the host.
  isMac: () => false,
}));

import { ContextMenuContent, ContextMenuRoot, ContextMenuTrigger } from "@/components/ui";
import {
  clearOverrides,
  getActionAccelerator,
  setOverride,
  unbindAction,
} from "@/services/keybindings";
import { TabManagementClose, TabManagementMove, TabManagementTop } from "./TabManagementMenu";
import type { PanelMoveTarget } from "@/utils/panelTargets";

let container: HTMLDivElement;
let root: Root;

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const shortcut = (testId: string) =>
  q(testId)!.querySelector(".ui-menu__shortcut")?.textContent ?? undefined;

const TARGETS: PanelMoveTarget[] = [
  { panelId: "p2", place: "Right", activeTitle: null, direction: "right" },
  { panelId: "p3", place: "Pane 3", activeTitle: null },
];

function Harness() {
  return (
    <ContextMenuRoot>
      <ContextMenuTrigger asChild>
        <div data-testid="tab">tab</div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <TabManagementTop onRename={vi.fn()} onPin={vi.fn()} />
        <TabManagementMove
          onMoveLeft={vi.fn()}
          onMoveRight={vi.fn()}
          moveTargets={TARGETS}
          onMoveToPanel={vi.fn()}
          onMoveToNewWindow={vi.fn()}
        />
        <TabManagementClose onClose={vi.fn()} onCloseOthers={vi.fn()} />
      </ContextMenuContent>
    </ContextMenuRoot>
  );
}

function openMenu() {
  act(() => root.render(<Harness />));
  act(() => {
    q("tab")!.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 })
    );
  });
}

function openPanelSubmenu() {
  // The destinations are in "Move to ▸" (#9916).
  const trigger = q("tab-context-move-to")!;
  act(() => trigger.focus());
  act(() => {
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })
    );
  });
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

describe("tab menu shortcut hints (#7173)", () => {
  it("shows each rebindable action's live accelerator", () => {
    openMenu();
    expect(shortcut("tab-context-pin")).toBe(getActionAccelerator("toggle-pin-tab"));
    expect(shortcut("tab-context-pin")).toBe("Shift+Alt+P");
    expect(shortcut("tab-context-close")).toBe(getActionAccelerator("close-tab"));
    expect(shortcut("tab-context-close")).toBeTruthy();
  });

  it("shows the focused tab's move keys on Move left / Move right", () => {
    openMenu();
    expect(shortcut("tab-context-move-left")).toBe("Ctrl+Shift+←");
    expect(shortcut("tab-context-move-right")).toBe("Ctrl+Shift+→");
  });

  it("follows a rebinding and shows nothing once the action is unbound", () => {
    setOverride("toggle-pin-tab", { key: "F8", ctrl: true });
    unbindAction("close-tab");
    openMenu();
    expect(shortcut("tab-context-pin")).toBe("Ctrl+F8");
    expect(shortcut("tab-context-close")).toBeUndefined();
    // Rename shows the focused tab's F2 (#7929); items without a key invent none.
    expect(shortcut("tab-context-rename")).toBe("F2");
    expect(shortcut("tab-context-close-others")).toBeUndefined();
  });

  it("shows Move to new window's key only once it is bound", () => {
    openMenu();
    openPanelSubmenu();
    expect(getActionAccelerator("move-tab-to-new-window")).toBeNull();
    expect(shortcut("tab-context-move-new-window")).toBeUndefined();
    act(() => root.unmount());
    root = createRoot(container);
    setOverride("move-tab-to-new-window", { key: "N", ctrl: true, alt: true });
    openMenu();
    openPanelSubmenu();
    expect(shortcut("tab-context-move-new-window")).toBe("Ctrl+Alt+N");
  });

  it("shows a panel's direction key in Move to, when it is bound", () => {
    setOverride("move-tab-to-panel-right", { key: "ArrowRight", ctrl: true, alt: true });
    openMenu();
    openPanelSubmenu();
    expect(shortcut("tab-context-move-panel-p2")).toBe("Ctrl+Alt+Right");
    // No single direction key reaches p3.
    expect(shortcut("tab-context-move-panel-p3")).toBeUndefined();
  });
});
