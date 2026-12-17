/**
 * One inline-action reveal (#7915): a SidebarListItem row, a tree row and a
 * file-list row all reveal their inline actions through the shared hook
 * (`rowClassName({ reveal: true })` on the row, `rowActionsClassName()` on each
 * action group), so `ui/row.css` shows them on hover, keyboard focus-within
 * and selection and hides them otherwise. jsdom has no pointer hover, so the
 * hover arm is checked on the shared selector's state list; focus and
 * selection are matched against the real DOM.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import {
  ROW_ACTIONS_CLASS,
  ROW_ACTIONS_PINNED_CLASS,
  ROW_REVEAL_CLASS,
  rowActionsClassName,
  rowClassName,
} from "./rowState";
import { SidebarListItem } from "@/components/SidebarListItem";
import { FavoriteToggleButton } from "@/components/Sidebar/FavoriteToggleButton";
import { TreeItemRow, treeItemRowClassName } from "@/components/Sidebar/TreeRow";
import { TooltipProvider } from "@/components/ui";

/** The shared reveal: the actions of a row that is focused-within or selected. */
const SHOWN = `.${ROW_REVEAL_CLASS}:is(:focus-within, .ui-row--selected) .${ROW_ACTIONS_CLASS}, .${ROW_ACTIONS_PINNED_CLASS}`;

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

function shown(el: Element): boolean {
  return el.matches(SHOWN);
}

describe("the shared reveal hook", () => {
  it("names the reveal row and its action groups", () => {
    expect(rowClassName({ reveal: true })).toBe("ui-row ui-row-reveal");
    expect(rowActionsClassName()).toBe("ui-row-actions");
    expect(rowActionsClassName({ pinned: true })).toBe("ui-row-actions ui-row-actions--pinned");
  });

  it("row.css reveals on hover, keyboard focus-within and selection", () => {
    const css = readFileSync("app/src/components/ui/row.css", "utf8").replace(/\s+/g, " ");
    expect(css).toContain(
      ".ui-row-reveal:is(:hover, :focus-within, .ui-row--selected) .ui-row-actions"
    );
  });
});

describe("SidebarListItem actions", () => {
  function render(props: Partial<React.ComponentProps<typeof SidebarListItem>> = {}) {
    act(() =>
      root.render(
        <SidebarListItem
          testId="row"
          name="Deploy"
          actions={<button data-testid="edit">Edit</button>}
          {...props}
        />
      )
    );
    const row = container.querySelector<HTMLElement>('[data-testid="row"]')!;
    const actions = row.querySelector<HTMLElement>(".sidebar-list-item__actions")!;
    return { row, actions };
  }

  it("are hidden at rest", () => {
    const { row, actions } = render();
    expect(row.classList.contains(ROW_REVEAL_CLASS)).toBe(true);
    expect(actions.classList.contains(ROW_ACTIONS_CLASS)).toBe(true);
    expect(shown(actions)).toBe(false);
  });

  it("show while keyboard focus is in the row", () => {
    const { actions } = render();
    act(() => container.querySelector<HTMLElement>('[data-testid="edit"]')!.focus());
    expect(shown(actions)).toBe(true);
  });

  it("show on the selected row", () => {
    const { actions } = render({ selected: true });
    expect(shown(actions)).toBe(true);
  });

  it("stay shown on an errored row", () => {
    const { actions } = render({ error: true });
    expect(shown(actions)).toBe(true);
  });

  it("keep a run control shown and reveal the rest", () => {
    const { row } = render({ primaryAction: <button>Run</button> });
    const primaryGroup = row.querySelector(".sidebar-list-item__actions")!;
    const more = row.querySelector(".sidebar-list-item__more")!;
    expect(shown(primaryGroup)).toBe(true);
    expect(more.classList.contains(ROW_ACTIONS_CLASS)).toBe(true);
    expect(shown(more)).toBe(false);
  });

  it("a row without actions does not reveal", () => {
    const { row } = render({ actions: undefined });
    expect(row.classList.contains(ROW_REVEAL_CLASS)).toBe(false);
  });
});

describe("tree row actions", () => {
  function render({ selected = false, pinned = false } = {}) {
    act(() =>
      root.render(
        <TooltipProvider>
          <div className={treeItemRowClassName({ selected })} data-testid="wrap" role="none">
            <TreeItemRow
              buttonRef={() => {}}
              indentPx={8}
              ariaLevel={1}
              tabIndex={0}
              selected={selected}
              testId="item"
            >
              Web
            </TreeItemRow>
            <FavoriteToggleButton
              starred={pinned}
              pinned={pinned}
              onToggle={() => {}}
              testId="star"
            />
          </div>
        </TooltipProvider>
      )
    );
    const star = container.querySelector<HTMLElement>(".connection-tree__favorite-toggle")!;
    return { star };
  }

  it("hide the star at rest", () => {
    const { star } = render();
    expect(star.classList.contains(ROW_ACTIONS_CLASS)).toBe(true);
    expect(shown(star)).toBe(false);
  });

  it("show while the row button has keyboard focus", () => {
    const { star } = render();
    act(() => container.querySelector<HTMLElement>('[data-testid="item"]')!.focus());
    expect(shown(star)).toBe(true);
  });

  it("show on the selected row, drawn by the wrapper", () => {
    const { star } = render({ selected: true });
    expect(shown(star)).toBe(true);
    const wrap = container.querySelector('[data-testid="wrap"]')!;
    expect(wrap.classList.contains("ui-row--selected")).toBe(true);
  });

  it("keep a starred row's star shown at rest", () => {
    const { star } = render({ pinned: true });
    expect(shown(star)).toBe(true);
  });
});
