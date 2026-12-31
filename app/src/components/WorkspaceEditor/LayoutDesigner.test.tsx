import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { LayoutDesigner } from "./LayoutDesigner";
import { withTooltip } from "@/test/tooltip";
import { WorkspaceLayoutNode, WorkspaceLeafNode, WorkspaceTabDef } from "@/types/workspace";
import { getWorkspaceLeaves } from "@/utils/workspaceLayout";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(vi.fn()),
}));

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(),
}));

function tab(ref?: string): WorkspaceTabDef {
  return { connectionRef: ref };
}

function leaf(...tabs: WorkspaceTabDef[]): WorkspaceLeafNode {
  return { type: "leaf", tabs };
}

function hsplit(...children: WorkspaceLayoutNode[]): WorkspaceLayoutNode {
  return { type: "split", direction: "horizontal", children };
}

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

/** Drive a controlled input the way a real keystroke would. */
function setValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("LayoutDesigner", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it("renders with a single leaf", () => {
    const onChange = vi.fn();
    act(() => {
      root.render(withTooltip(<LayoutDesigner layout={leaf(tab("a"))} onChange={onChange} />));
    });

    expect(query("layout-designer")).not.toBeNull();
    expect(query("layout-leaf-0")).not.toBeNull();
  });

  it("does not show X button when only one leaf exists", () => {
    const onChange = vi.fn();
    act(() => {
      root.render(withTooltip(<LayoutDesigner layout={leaf(tab("a"))} onChange={onChange} />));
    });

    expect(query("layout-remove-leaf-0")).toBeNull();
  });

  it("shows X button when multiple leaves exist", () => {
    const onChange = vi.fn();
    const layout = hsplit(leaf(tab("a")), leaf(tab("b")));
    act(() => {
      root.render(withTooltip(<LayoutDesigner layout={layout} onChange={onChange} />));
    });

    expect(query("layout-remove-leaf-0")).not.toBeNull();
    expect(query("layout-remove-leaf-1")).not.toBeNull();
  });

  it("inline split button creates a new panel", () => {
    let lastLayout: WorkspaceLayoutNode | null = null;
    const onChange = vi.fn((l: WorkspaceLayoutNode) => {
      lastLayout = l;
    });

    act(() => {
      root.render(withTooltip(<LayoutDesigner layout={leaf(tab("a"))} onChange={onChange} />));
    });

    act(() => {
      query("layout-leaf-split-h-0")?.click();
    });

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(lastLayout).not.toBeNull();
    const leaves = getWorkspaceLeaves(lastLayout!);
    expect(leaves).toHaveLength(2);
  });

  it("auto-selects new panel after split", () => {
    let lastLayout: WorkspaceLayoutNode | null = null;
    const onChange = vi.fn((l: WorkspaceLayoutNode) => {
      lastLayout = l;
    });

    act(() => {
      root.render(withTooltip(<LayoutDesigner layout={leaf(tab("a"))} onChange={onChange} />));
    });

    act(() => {
      query("layout-leaf-split-h-0")?.click();
    });

    // Re-render with new layout — new leaf (index 1) should be selected
    act(() => {
      root.render(withTooltip(<LayoutDesigner layout={lastLayout!} onChange={onChange} />));
    });

    const leaf1 = query("layout-leaf-1");
    expect(leaf1?.classList.contains("layout-leaf--selected")).toBe(true);
  });

  it("selects a panel when the keyboard focus enters it (#6190)", () => {
    const layout = hsplit(leaf(tab("a")), leaf(tab("b")));
    act(() => {
      root.render(withTooltip(<LayoutDesigner layout={layout} onChange={vi.fn()} />));
    });
    const leaf1 = query("layout-leaf-1")!;
    expect(leaf1.getAttribute("role")).toBe("group");
    expect(leaf1.getAttribute("aria-label")).toBe("Panel 2");
    expect(leaf1.classList.contains("layout-leaf--selected")).toBe(false);
    act(() => (query("layout-leaf-split-h-1") as HTMLElement).focus());
    expect(leaf1.classList.contains("layout-leaf--selected")).toBe(true);
    expect(query("layout-leaf-0")!.classList.contains("layout-leaf--selected")).toBe(false);
  });

  it("splits the correct panel when using inline button", () => {
    let lastLayout: WorkspaceLayoutNode | null = null;
    const onChange = vi.fn((l: WorkspaceLayoutNode) => {
      lastLayout = l;
    });

    const layout = hsplit(leaf(tab("a")), leaf(tab("b")));
    act(() => {
      root.render(withTooltip(<LayoutDesigner layout={layout} onChange={onChange} />));
    });

    // Split the second panel using its inline button
    act(() => {
      query("layout-leaf-split-v-1")?.click();
    });

    expect(onChange).toHaveBeenCalledTimes(1);
    const leaves = getWorkspaceLeaves(lastLayout!);
    expect(leaves).toHaveLength(3);
    expect(leaves[0].tabs[0]?.connectionRef).toBe("a");
    expect(leaves[1].tabs[0]?.connectionRef).toBe("b");
    expect(leaves[2].tabs).toHaveLength(0);
  });

  it("does not show 'Panel N' labels", () => {
    const onChange = vi.fn();
    const layout = hsplit(leaf(tab("a")), leaf(tab("b")));
    act(() => {
      root.render(withTooltip(<LayoutDesigner layout={layout} onChange={onChange} />));
    });

    const allText = container.textContent ?? "";
    expect(allText).not.toContain("Panel 1");
    expect(allText).not.toContain("Panel 2");
  });

  it("shows the empty panel's Add connection button for an empty leaf (#9947)", () => {
    const onChange = vi.fn();
    act(() => {
      root.render(withTooltip(<LayoutDesigner layout={leaf()} onChange={onChange} />));
    });

    const emptyEl = container.querySelector('[data-testid="layout-leaf-empty"]');
    expect(emptyEl?.textContent).toContain("No connections in this panel");
    expect(query("layout-leaf-empty-add-0")?.textContent).toContain("Add connection");
  });

  it("shows inline split and add buttons on each leaf", () => {
    const onChange = vi.fn();
    const layout = hsplit(leaf(tab("a")), leaf(tab("b")));
    act(() => {
      root.render(withTooltip(<LayoutDesigner layout={layout} onChange={onChange} />));
    });

    expect(query("layout-leaf-split-h-0")).not.toBeNull();
    expect(query("layout-leaf-split-v-0")).not.toBeNull();
    expect(query("layout-leaf-add-tab-0")).not.toBeNull();
    expect(query("layout-leaf-split-h-1")).not.toBeNull();
    expect(query("layout-leaf-split-v-1")).not.toBeNull();
    expect(query("layout-leaf-add-tab-1")).not.toBeNull();
  });

  it("displays tab names in each leaf", () => {
    const onChange = vi.fn();
    const layout = leaf(
      { connectionRef: "my-connection", title: "Dev Server" },
      { connectionRef: "other-conn" }
    );
    act(() => {
      root.render(withTooltip(<LayoutDesigner layout={layout} onChange={onChange} />));
    });

    const tabNames = container.querySelectorAll(".layout-tab__name");
    expect(tabNames).toHaveLength(2);
    expect(tabNames[0].textContent).toBe("Dev Server");
    // No saved connection has that id: it was deleted (#8544).
    expect(tabNames[1].textContent).toBe("Deleted connection “other-conn”");
  });

  it("can remove a tab", () => {
    let lastLayout: WorkspaceLayoutNode | null = null;
    const onChange = vi.fn((l: WorkspaceLayoutNode) => {
      lastLayout = l;
    });

    act(() => {
      root.render(
        withTooltip(<LayoutDesigner layout={leaf(tab("a"), tab("b"))} onChange={onChange} />)
      );
    });

    act(() => {
      query("layout-remove-tab-0-0")?.click();
    });

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(lastLayout).not.toBeNull();
    expect(lastLayout!.type).toBe("leaf");
    const resultLeaf = lastLayout! as unknown as WorkspaceLeafNode;
    expect(resultLeaf.tabs).toHaveLength(1);
    expect(resultLeaf.tabs[0].connectionRef).toBe("b");
  });

  it("edits a panel size through the shared NumberInput and commits on blur (#1453)", () => {
    let lastLayout: WorkspaceLayoutNode | null = null;
    const onChange = vi.fn((l: WorkspaceLayoutNode) => {
      lastLayout = l;
    });
    const layout = hsplit(leaf(tab("a")), leaf(tab("b")));
    act(() => {
      root.render(withTooltip(<LayoutDesigner layout={layout} onChange={onChange} />));
    });

    act(() => {
      query("layout-size-badge")?.click();
    });
    const input = query("layout-size-input") as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(input.type).toBe("number");
    expect(input.classList.contains("ui-input")).toBe(true);

    setValue(input, "70");
    act(() => {
      input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(lastLayout!.type).toBe("split");
    const split = lastLayout! as unknown as { sizes?: number[] };
    expect(split.sizes?.[0]).toBe(70);
  });

  it("committing a blank size does not change the layout (#1453)", () => {
    const onChange = vi.fn();
    const layout = hsplit(leaf(tab("a")), leaf(tab("b")));
    act(() => {
      root.render(withTooltip(<LayoutDesigner layout={layout} onChange={onChange} />));
    });

    act(() => {
      query("layout-size-badge")?.click();
    });
    const input = query("layout-size-input") as HTMLInputElement;
    setValue(input, "");
    act(() => {
      input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });

    expect(onChange).not.toHaveBeenCalled();
  });
  describe("Add Connection picker (#4332)", () => {
    function openPicker(): HTMLButtonElement {
      const onChange = vi.fn();
      act(() => {
        root.render(withTooltip(<LayoutDesigner layout={leaf(tab("a"))} onChange={onChange} />));
      });
      const trigger = query("layout-leaf-add-tab-0") as HTMLButtonElement;
      act(() => trigger.focus());
      act(() => trigger.click());
      return trigger;
    }

    function picker(): HTMLElement | null {
      return document.querySelector('[data-testid="connection-picker"]');
    }

    function pressOnSearch(key: string): void {
      const input = document.querySelector<HTMLInputElement>(
        '[data-testid="connection-picker-search"]'
      )!;
      act(() => {
        input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      });
    }

    it("opens the picker as a dialog from the panel's Add Connection button", () => {
      openPicker();
      expect(picker()?.getAttribute("role")).toBe("dialog");
    });

    it("closes on Escape and returns focus to the Add Connection button", async () => {
      const trigger = openPicker();
      expect(picker()?.contains(document.activeElement)).toBe(true);
      pressOnSearch("Escape");
      expect(picker()).toBeNull();
      // Radix restores focus on the next task once the focus scope unmounts.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(document.activeElement).toBe(trigger);
    });

    it("adds the keyboard-selected connection to the panel and closes", () => {
      const onChange = vi.fn();
      act(() => {
        root.render(withTooltip(<LayoutDesigner layout={leaf(tab("a"))} onChange={onChange} />));
      });
      act(() => (query("layout-leaf-add-tab-0") as HTMLButtonElement).click());
      // The always-offered Local Shell is the first (active) option.
      pressOnSearch("Enter");
      expect(onChange).toHaveBeenCalledTimes(1);
      const next = onChange.mock.calls[0][0] as WorkspaceLayoutNode;
      const tabs = getWorkspaceLeaves(next)[0].tabs;
      expect(tabs).toHaveLength(2);
      expect(tabs[1]).toMatchObject({ title: "Local shell", inlineConfig: { type: "local" } });
      expect(picker()).toBeNull();
    });
  });
});
