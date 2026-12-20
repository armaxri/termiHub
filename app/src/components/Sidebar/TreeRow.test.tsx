/**
 * Unit tests for the shared sidebar tree-row primitives.
 *
 * These lock in the DOM parity contract the extraction relies on: for a given
 * set of props the rows must render the exact classes, ARIA, indentation, and
 * test hooks the previous inline markup in `ConnectionList` / `AgentNode`
 * produced.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { withTooltip } from "@/test/tooltip";
import {
  TREE_CHEVRON_COLUMN_PX,
  TreeFolderRow,
  TreeItemRow,
  TreeLabel,
  treeItemPaddingLeft,
  treeRowPaddingLeft,
} from "./TreeRow";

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

/** Hover a row's name and return its styled tooltip's text (#8147); null when none opens. */
function hoverTooltip(): string | null {
  const tip = () => container.querySelector<HTMLElement>(".connection-tree__label-tip");
  if (!tip()) return null;
  // Radix opens on focus in jsdom, where pointer hover does not open it.
  act(() => {
    tip()!.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  });
  return document.querySelector('[role="tooltip"]')?.textContent ?? null;
}

function treeitem(): HTMLButtonElement {
  const el = container.querySelector<HTMLButtonElement>('[role="treeitem"]');
  if (!el) throw new Error("no treeitem rendered");
  return el;
}

describe("treeRowPaddingLeft", () => {
  it("matches the shared depth * 16 + 8 indent formula", () => {
    expect(treeRowPaddingLeft(0)).toBe(8);
    expect(treeRowPaddingLeft(1)).toBe(24);
    expect(treeRowPaddingLeft(2)).toBe(40);
  });
});

describe("treeItemPaddingLeft (#5855)", () => {
  it("reserves the folder chevron column so item icons line up with folder icons", () => {
    expect(TREE_CHEVRON_COLUMN_PX).toBe(20);
    expect(treeItemPaddingLeft(0)).toBe(28);
    expect(treeItemPaddingLeft(1)).toBe(44);
  });
});

describe("TreeFolderRow", () => {
  it("renders the shared folder shell with tree ARIA, indent, and label", () => {
    act(() =>
      root.render(
        <TreeFolderRow
          buttonRef={() => {}}
          label="Servers"
          expanded={false}
          indentPx={treeRowPaddingLeft(1)}
          ariaLevel={2}
          tabIndex={-1}
          testId="folder-toggle-f1"
        />
      )
    );
    const btn = treeitem();
    expect(btn.classList.contains("connection-tree__folder")).toBe(true);
    expect(btn.classList.contains("ui-row--drop-over")).toBe(false);
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    expect(btn.getAttribute("aria-level")).toBe("2");
    // A folder never joins the selection, and says so (#6190).
    expect(btn.getAttribute("aria-selected")).toBe("false");
    expect(btn.tabIndex).toBe(-1);
    expect(btn.style.paddingLeft).toBe("24px");
    expect(btn.getAttribute("data-testid")).toBe("folder-toggle-f1");
    expect(btn.querySelector(".connection-tree__label")?.textContent).toBe("Servers");
    expect(btn.querySelector(".connection-tree__chevron")).not.toBeNull();
  });

  it("leads with the chevron, like the section headers (#5855)", () => {
    act(() =>
      root.render(
        <TreeFolderRow
          buttonRef={() => {}}
          label="Servers"
          expanded={true}
          indentPx={8}
          ariaLevel={1}
          tabIndex={0}
          testId="folder-toggle-f1"
        />
      )
    );
    const children = Array.from(treeitem().children);
    expect(children[0].classList.contains("connection-tree__chevron")).toBe(true);
    expect(children[0].getAttribute("data-testid")).toBe("folder-toggle-f1-chevron");
    expect(children[0].getAttribute("aria-hidden")).toBe("true");
    const labelIdx = children.findIndex((el) => el.classList.contains("connection-tree__label"));
    expect(labelIdx).toBe(2);
    expect(children[labelIdx].getAttribute("data-testid")).toBe("folder-toggle-f1-label");
  });

  it("applies the drop-over modifier and omits data-testid when not provided", () => {
    act(() =>
      root.render(
        <TreeFolderRow
          buttonRef={() => {}}
          label="Servers"
          expanded
          indentPx={8}
          ariaLevel={1}
          tabIndex={0}
          dropOver
        />
      )
    );
    const btn = treeitem();
    expect(btn.classList.contains("ui-row--drop-over")).toBe(true);
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    expect(btn.tabIndex).toBe(0);
    expect(btn.hasAttribute("data-testid")).toBe(false);
  });

  it("draws a refused drop with the shared refused look, not the drop-over one (#7993)", () => {
    act(() =>
      root.render(
        <TreeFolderRow
          buttonRef={() => {}}
          label="Servers"
          expanded
          indentPx={8}
          ariaLevel={1}
          tabIndex={0}
          dropOver
          dropRefused
        />
      )
    );
    const btn = treeitem();
    expect(btn.classList.contains("ui-row--drop-refused")).toBe(true);
    expect(btn.classList.contains("ui-row--drop-over")).toBe(false);
  });

  it("wires up the click handler", () => {
    const onClick = vi.fn();
    act(() =>
      root.render(
        <TreeFolderRow
          buttonRef={() => {}}
          label="F"
          expanded={false}
          indentPx={8}
          ariaLevel={1}
          tabIndex={0}
          onClick={onClick}
        />
      )
    );
    act(() => treeitem().click());
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("draws a labelled contains-active marker only when asked (#5706)", () => {
    const render = (containsActiveLabel?: string) =>
      act(() =>
        root.render(
          withTooltip(
            <TreeFolderRow
              buttonRef={() => {}}
              label="Lab"
              expanded={false}
              indentPx={8}
              ariaLevel={1}
              tabIndex={0}
              testId="folder-toggle-lab"
              containsActiveLabel={containsActiveLabel}
            />
          )
        )
      );
    render();
    expect(treeitem().classList.contains("connection-tree__folder--contains-active")).toBe(false);
    expect(container.querySelector(".connection-tree__active-marker")).toBeNull();
    expect(treeitem().hasAttribute("title")).toBe(false);
    expect(treeitem().hasAttribute("aria-description")).toBe(false);

    render("Contains the active connection");
    const btn = treeitem();
    expect(btn.classList.contains("connection-tree__folder--contains-active")).toBe(true);
    const marker = container.querySelector('[data-testid="folder-toggle-lab-active-marker"]');
    expect(marker?.getAttribute("role")).toBe("img");
    expect(marker?.getAttribute("aria-label")).toBe("Contains the active connection");
    // #5855: the row explains the dot, which sits right after the name; the
    // tooltip leads with the full folder name, which may be cut (#6393).
    // The styled tooltip, never a native title (#8147).
    expect(btn.hasAttribute("title")).toBe(false);
    expect(hoverTooltip()).toContain("LabContains the active connection");
    // The tooltip's lines are the row's description (#8147).
    expect(btn.getAttribute("aria-description")).toBe("Lab\nContains the active connection");
    expect(marker?.previousElementSibling?.classList.contains("connection-tree__label-tip")).toBe(
      true
    );
    expect(marker?.nextElementSibling).toBeNull();
  });

  it("keeps a caller's own title over the contains-active tooltip", () => {
    act(() =>
      root.render(
        withTooltip(
          <TreeFolderRow
            buttonRef={() => {}}
            label="Lab"
            expanded={false}
            indentPx={8}
            ariaLevel={1}
            tabIndex={0}
            title="Custom"
            containsActiveLabel="Contains the active connection"
          />
        )
      )
    );
    expect(treeitem().hasAttribute("title")).toBe(false);
    expect(treeitem().getAttribute("aria-description")).toBe("Custom");
    expect(hoverTooltip()).toContain("Custom");
  });
});

describe("TreeFolderRow — truncated names (#6393)", () => {
  const LONG = "Customer environments in the Frankfurt data centre";

  function renderLong() {
    act(() =>
      root.render(
        withTooltip(
          <TreeFolderRow
            buttonRef={() => {}}
            label={LONG}
            expanded={false}
            indentPx={8}
            ariaLevel={1}
            tabIndex={0}
            testId="folder-toggle-long"
          />
        )
      )
    );
  }

  const label = () =>
    container.querySelector<HTMLElement>('[data-testid="folder-toggle-long-label"]')!;

  /** Cut the name: its head is what clips, the tail stays whole (#6413). */
  function clip(el: HTMLElement) {
    const head = el.querySelector<HTMLElement>(".ui-truncate__head")!;
    Object.defineProperty(head, "scrollWidth", { configurable: true, value: 400 });
    Object.defineProperty(head, "clientWidth", { configurable: true, value: 120 });
  }

  it("cuts the name in its middle, keeping its end (#6413)", () => {
    renderLong();
    expect(label().classList.contains("ui-truncate--middle")).toBe(true);
    expect(label().querySelector(".ui-truncate__tail")?.textContent).toBe("data centre");
  });

  it("shows the full name in a tooltip when the name is cut", () => {
    renderLong();
    clip(label());
    act(() => {
      label().dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
    });
    // The tooltip mounts on the first clipped hover; re-query the label.
    clip(label());
    act(() => {
      label().dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    });
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain(LONG);
  });

  it("stays quiet while the name fits", () => {
    renderLong();
    act(() => {
      label().dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
    });
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    expect(treeitem().hasAttribute("title")).toBe(false);
  });
});

describe("TreeItemRow", () => {
  it("renders the base item shell with tree ARIA, indent, and children", () => {
    act(() =>
      root.render(
        <TreeItemRow
          buttonRef={() => {}}
          indentPx={treeRowPaddingLeft(1)}
          ariaLevel={2}
          tabIndex={-1}
          ariaSelected={false}
          testId="connection-item-c1"
        >
          <span className="connection-tree__label">host</span>
        </TreeItemRow>
      )
    );
    const btn = treeitem();
    // The shared row states first (#7905), then the tree's own classes.
    expect(btn.className).toBe("ui-row ui-row--tree connection-tree__item");
    expect(btn.getAttribute("aria-level")).toBe("2");
    expect(btn.getAttribute("aria-selected")).toBe("false");
    expect(btn.tabIndex).toBe(-1);
    expect(btn.style.paddingLeft).toBe("24px");
    expect(btn.getAttribute("data-testid")).toBe("connection-item-c1");
    expect(btn.querySelector(".connection-tree__label")?.textContent).toBe("host");
  });

  it("assembles modifier classes in order: dragging, selected, persistent, reorder-over", () => {
    act(() =>
      root.render(
        <TreeItemRow
          buttonRef={() => {}}
          indentPx={8}
          ariaLevel={1}
          tabIndex={0}
          dragging
          selected
          persistent
          reorderOver
        >
          x
        </TreeItemRow>
      )
    );
    expect(treeitem().className).toBe(
      "ui-row ui-row--tree ui-row--selected connection-tree__item connection-tree__item--selected connection-tree__item--persistent ui-row--dragging ui-row--reorder-over"
    );
  });

  it("maps individual modifier flags to the right classes", () => {
    act(() =>
      root.render(
        <TreeItemRow buttonRef={() => {}} indentPx={8} ariaLevel={1} tabIndex={0} selected>
          x
        </TreeItemRow>
      )
    );
    const btn = treeitem();
    expect(btn.classList.contains("connection-tree__item--selected")).toBe(true);
    expect(btn.classList.contains("ui-row--dragging")).toBe(false);
    expect(btn.classList.contains("ui-row--reorder-over")).toBe(false);
  });

  it("omits aria-selected and data-testid when not provided (e.g. session rows)", () => {
    act(() =>
      root.render(
        <TreeItemRow buttonRef={() => {}} indentPx={32} ariaLevel={1} tabIndex={-1}>
          x
        </TreeItemRow>
      )
    );
    const btn = treeitem();
    expect(btn.hasAttribute("aria-selected")).toBe(false);
    expect(btn.hasAttribute("data-testid")).toBe(false);
    expect(btn.style.paddingLeft).toBe("32px");
  });

  it("forwards a ref to the button and composes it with buttonRef (Radix asChild)", () => {
    const forwarded = { current: null as HTMLButtonElement | null };
    const viaButtonRef: HTMLButtonElement[] = [];
    act(() =>
      root.render(
        <TreeItemRow
          ref={forwarded}
          buttonRef={(el) => {
            if (el) viaButtonRef.push(el);
          }}
          indentPx={8}
          ariaLevel={1}
          tabIndex={0}
        >
          x
        </TreeItemRow>
      )
    );
    const btn = treeitem();
    expect(forwarded.current).toBe(btn);
    expect(viaButtonRef[0]).toBe(btn);
  });

  it("forwards injected props (e.g. onContextMenu, data-state) to the button", () => {
    const onContextMenu = vi.fn();
    act(() =>
      root.render(
        <TreeItemRow
          buttonRef={() => {}}
          indentPx={8}
          ariaLevel={1}
          tabIndex={0}
          onContextMenu={onContextMenu}
          data-state="open"
        >
          x
        </TreeItemRow>
      )
    );
    const btn = treeitem();
    expect(btn.getAttribute("data-state")).toBe("open");
    act(() => btn.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })));
    expect(onContextMenu).toHaveBeenCalledTimes(1);
  });

  it("composes an injected onPointerDown (Radix) with dnd-kit's onPointerDown", () => {
    const radixPointerDown = vi.fn();
    const dndPointerDown = vi.fn();
    act(() =>
      root.render(
        <TreeItemRow
          buttonRef={() => {}}
          indentPx={8}
          ariaLevel={1}
          tabIndex={0}
          onPointerDown={radixPointerDown}
          dragListeners={{ onPointerDown: dndPointerDown }}
        >
          x
        </TreeItemRow>
      )
    );
    act(() => {
      // jsdom lacks PointerEvent; React's onPointerDown fires from a pointerdown MouseEvent.
      treeitem().dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    });
    expect(radixPointerDown).toHaveBeenCalledTimes(1);
    expect(dndPointerDown).toHaveBeenCalledTimes(1);
  });

  it("spreads drag attributes/listeners while explicit tree ARIA wins over them", () => {
    act(() =>
      root.render(
        <TreeItemRow
          buttonRef={() => {}}
          indentPx={8}
          ariaLevel={3}
          tabIndex={0}
          ariaSelected
          dragAttributes={{
            role: "button",
            tabIndex: 0,
            "aria-disabled": false,
            "aria-pressed": undefined,
            "aria-roledescription": "draggable",
            "aria-describedby": "dnd-1",
          }}
          dragListeners={{ onPointerDown: vi.fn() }}
        >
          x
        </TreeItemRow>
      )
    );
    // The explicit role="treeitem" / aria-level must override dnd's role="button".
    const btn = treeitem();
    expect(btn.getAttribute("role")).toBe("treeitem");
    expect(btn.getAttribute("aria-level")).toBe("3");
    expect(btn.getAttribute("aria-roledescription")).toBe("draggable");
    expect(btn.getAttribute("aria-describedby")).toBe("dnd-1");
  });
});

describe("TreeItemRow — the styled tooltip (#8147)", () => {
  function renderTitled(title?: string) {
    act(() =>
      root.render(
        withTooltip(
          <TreeItemRow buttonRef={() => {}} indentPx={8} ariaLevel={1} tabIndex={0} title={title}>
            <TreeLabel>build-box</TreeLabel>
          </TreeItemRow>
        )
      )
    );
  }

  it("shows the row's title in the shared tooltip on its name, never as a native title", () => {
    renderTitled("build-box\nWhen it connects: runs Nightly");
    expect(treeitem().hasAttribute("title")).toBe(false);
    const lines = () =>
      Array.from(document.querySelectorAll('[role="tooltip"] .ui-tooltip__line')).map(
        (line) => line.textContent
      );
    expect(lines()).toEqual([]);
    expect(hoverTooltip()).not.toBeNull();
    expect(lines()).toEqual(["build-box", "When it connects: runs Nightly"]);
  });

  it("says the title as the row's accessible description", () => {
    renderTitled("build-box (connected)");
    expect(treeitem().getAttribute("aria-description")).toBe("build-box (connected)");
  });

  it("has no tooltip without a title", () => {
    renderTitled();
    expect(container.querySelector(".connection-tree__label-tip")).toBeNull();
    expect(treeitem().hasAttribute("aria-description")).toBe(false);
  });
});
