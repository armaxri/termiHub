/**
 * The active pane follows the user (#10044): any pointer press (right-click
 * included) and any focus move into a pane of a split makes it the active one,
 * so the frame, the toolbar and every tab shortcut act on the pane the user is
 * working in, never on the pane they left.
 */
import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { seedLayoutState } from "@/test/layoutState";
import { clearOverrides, setOverride } from "@/services/keybindings";
import { getActivePanelId, getLayoutRenderTree } from "@/store/layoutSelectors";
import type { LeafPanel, PanelNode } from "@/types/terminal";
import App from "@/App";

vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  listSessionOwners: vi.fn(() => Promise.resolve({})),
}));

// A focusable stand-in for the pane's content (settings tab).
vi.mock("@/components/Settings/SettingsPanel", () => ({
  SettingsPanel: ({ tabId }: { tabId: string }) => (
    <input data-testid={`settings-field-${tabId}`} aria-label={`field ${tabId}`} />
  ),
}));

function leaf(id: string): LeafPanel {
  const tabId = `${id}-tab`;
  return {
    type: "leaf",
    id,
    tabs: [
      {
        id: tabId,
        sessionId: null,
        title: "Settings",
        connectionType: "local",
        contentType: "settings",
        config: { type: "local", config: { shell: "zsh" } },
        panelId: id,
        isActive: true,
      },
    ],
    activeTabId: tabId,
  };
}

function sideBySide(): PanelNode {
  return {
    type: "split",
    id: "split-root",
    direction: "horizontal",
    sizes: [50, 50],
    children: [leaf("left"), leaf("right")],
  };
}

describe("the active pane follows pointer and focus (#10044)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(1200);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(800);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState({
      ...useAppStore.getInitialState(),
      loadFromBackend: async () => {},
    });
    clearOverrides();
    // A fixed binding, so the test does not depend on the platform's default.
    setOverride("close-tab", { key: "w", ctrl: true, shift: true });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    clearOverrides();
    vi.restoreAllMocks();
  });

  async function render(): Promise<void> {
    seedLayoutState({ rootPanel: sideBySide(), activePanelId: "left" });
    await act(async () => {
      root.render(<App />);
    });
  }

  const pane = (id: string) =>
    container.querySelector<HTMLElement>(`[data-testid="panel-content-${id}"]`)!;
  const field = (id: string) =>
    container.querySelector<HTMLInputElement>(`[data-testid="settings-field-${id}-tab"]`)!;
  const activeId = () => getActivePanelId();

  /** A real right-click: pointerdown / mousedown with the secondary button, then contextmenu. */
  async function rightClick(el: HTMLElement): Promise<void> {
    await act(async () => {
      el.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 2, buttons: 2 })
      );
      el.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 2, buttons: 2 })
      );
      el.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 })
      );
    });
  }

  async function pressCloseTab(): Promise<void> {
    await act(async () => {
      (document.activeElement ?? document.body).dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "W",
          code: "KeyW",
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        })
      );
    });
  }

  const tabIdsOf = (panelId: string): string[] => {
    const find = (node: PanelNode): LeafPanel | null => {
      if (node.type === "leaf") return node.id === panelId ? node : null;
      for (const c of node.children) {
        const hit = find(c);
        if (hit) return hit;
      }
      return null;
    };
    return find(getLayoutRenderTree())?.tabs.map((t) => t.id) ?? [];
  };

  it("a right-click in the inactive pane makes it active, and Close tab acts on it", async () => {
    await render();
    expect(activeId()).toBe("left");

    await rightClick(field("right"));
    expect(activeId()).toBe("right");
    expect(pane("right").classList.contains("split-view__panel-content--active")).toBe(true);
    expect(pane("left").classList.contains("split-view__panel-content--active")).toBe(false);

    await act(async () => field("right").focus());
    await pressCloseTab();
    expect(tabIdsOf("right")).toEqual([]);
    expect(tabIdsOf("left")).toEqual(["left-tab"]);
  });

  it("a focus move into the inactive pane (Tab, F6, a menu row) makes it active", async () => {
    await render();
    await act(async () => field("left").focus());
    expect(activeId()).toBe("left");

    // Focus reaching the other pane by any route fires focusin there.
    await act(async () => field("right").focus());
    expect(activeId()).toBe("right");

    await pressCloseTab();
    expect(tabIdsOf("right")).toEqual([]);
    expect(tabIdsOf("left")).toEqual(["left-tab"]);
  });

  it("a focus move back to the first pane makes it active again", async () => {
    await render();
    await act(async () => field("right").focus());
    expect(activeId()).toBe("right");
    await act(async () => field("left").focus());
    expect(activeId()).toBe("left");
  });

  it("does not touch the store when the pane is already active", async () => {
    await render();
    const setActivePanel = vi.spyOn(useAppStore.getState(), "setActivePanel");
    useAppStore.setState({ setActivePanel });
    await rightClick(field("left"));
    await act(async () => field("left").focus());
    expect(setActivePanel).not.toHaveBeenCalled();
  });

  it("focus in a portal opened from a pane does not activate that pane", async () => {
    await render();
    // A dialog or menu portalled to the body sits outside the pane's DOM even
    // when React bubbles its events through the pane.
    const outside = document.createElement("input");
    document.body.appendChild(outside);
    await act(async () => outside.focus());
    expect(activeId()).toBe("left");
    outside.remove();
  });
});
