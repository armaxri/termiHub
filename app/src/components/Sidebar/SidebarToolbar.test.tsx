/**
 * Unit tests for the shared sidebar toolbar chrome.
 *
 * These lock in the DOM parity contract the extraction relies on: the toolbar
 * renders the shared `sidebar-toolbar` wrapper, its alignment modifiers, and its
 * children verbatim, matching the per-file `X-sidebar__actions` strips it
 * replaces.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Plus } from "lucide-react";
import { withTooltip } from "@/test/tooltip";
import { SidebarToolbar } from "./SidebarToolbar";
import { folderTreeMenuEntries } from "./FolderTreeMenu";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function toolbar(): HTMLDivElement {
  const el = container.querySelector<HTMLDivElement>(".sidebar-toolbar");
  if (!el) throw new Error("no toolbar rendered");
  return el;
}

describe("SidebarToolbar", () => {
  it("renders the shared wrapper class, testid, and children verbatim", () => {
    act(() =>
      root.render(
        <SidebarToolbar data-testid="macro-sidebar-actions">
          <button data-testid="child-btn">New</button>
        </SidebarToolbar>
      )
    );
    const el = toolbar();
    expect(el.className).toBe("sidebar-toolbar");
    expect(el.getAttribute("data-testid")).toBe("macro-sidebar-actions");
    expect(el.querySelector('[data-testid="child-btn"]')?.textContent).toBe("New");
  });

  it("applies the align-center modifier", () => {
    act(() =>
      root.render(
        <SidebarToolbar align="center">
          <span>x</span>
        </SidebarToolbar>
      )
    );
    expect(toolbar().className).toBe("sidebar-toolbar sidebar-toolbar--align-center");
  });

  it("applies the justify-end modifier", () => {
    act(() =>
      root.render(
        <SidebarToolbar justify="end">
          <span>x</span>
        </SidebarToolbar>
      )
    );
    expect(toolbar().className).toBe("sidebar-toolbar sidebar-toolbar--justify-end");
  });

  it("appends caller-supplied className", () => {
    act(() =>
      root.render(
        <SidebarToolbar className="extra">
          <span>x</span>
        </SidebarToolbar>
      )
    );
    expect(toolbar().className).toBe("sidebar-toolbar extra");
  });

  describe("one layout: New first, one '…' at the end (#8144)", () => {
    const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const newAction = {
      id: "new",
      label: "New thing",
      icon: <Plus size={16} />,
      primary: true,
      testId: "new-btn",
    };
    const entries = (onCollapseAll = () => {}) =>
      folderTreeMenuEntries({
        testIdPrefix: "x-list",
        hasFolders: true,
        onCollapseAll,
        onExpandAll: () => {},
        onSortByName: () => {},
      });
    const triggers = () =>
      Array.from(container.querySelectorAll<HTMLButtonElement>("button:not([disabled])")).filter(
        (b) => b.querySelector(".lucide-ellipsis, .lucide-more-horizontal")
      );

    async function openOverflow() {
      const trigger = container.querySelector<HTMLButtonElement>('[data-testid="x-more"]');
      if (!trigger) throw new Error("no overflow trigger");
      await act(async () => {
        trigger.focus();
        trigger.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true })
        );
      });
      for (let i = 0; i < 20 && !document.querySelector('[data-testid="x-more-content"]'); i++) {
        await act(async () => {
          await Promise.resolve();
          await nextFrame();
        });
      }
    }

    it("shows the list's menu entries behind one '…' even when every action fits", async () => {
      act(() =>
        root.render(
          withTooltip(
            <SidebarToolbar
              aria-label="X actions"
              overflowLabel="More x actions"
              overflowTestId="x-more"
              overflowMenuTestId="x-more-content"
              actions={[newAction]}
              menuEntries={entries()}
            />
          )
        )
      );
      expect(triggers()).toHaveLength(1);
      const buttons = Array.from(toolbar().querySelectorAll(":scope > button"));
      expect(buttons.map((b) => b.getAttribute("data-testid"))).toEqual(["new-btn", "x-more"]);
      await openOverflow();
      const items = Array.from(
        document.querySelectorAll('[data-testid="x-more-content"] [role="menuitem"]'),
        (el) => el.getAttribute("data-testid")
      );
      expect(items).toEqual(["x-list-collapse-all", "x-list-expand-all", "x-list-sort-by-name"]);
    });

    it("never renders free-form children beside actions", () => {
      act(() =>
        root.render(
          withTooltip(
            <SidebarToolbar aria-label="X actions" actions={[newAction]}>
              <button data-testid="second-more">…</button>
            </SidebarToolbar>
          )
        )
      );
      expect(container.querySelector('[data-testid="second-more"]')).toBeNull();
    });

    it("without menu entries, shows no '…' while the actions fit", () => {
      act(() =>
        root.render(withTooltip(<SidebarToolbar aria-label="X actions" actions={[newAction]} />))
      );
      expect(triggers()).toHaveLength(0);
    });
  });
});
