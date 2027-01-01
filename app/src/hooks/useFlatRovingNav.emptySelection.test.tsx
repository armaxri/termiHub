/**
 * An empty multi-selection draws no row selected (#10009), as in Connections:
 * a foldered list with a multi-selection (#9685) takes a row's selected state
 * from the selection alone. The roving row (the one focus was last on) is the
 * Tab stop and the range anchor, never a selection of its own, and the arrow
 * keys only move focus (#10021).
 *
 * The rows are pressed the way the real UI presses them: pointerdown, focus,
 * then click. A bare `click` (jsdom's `fireEvent.click`) skips the pointerdown
 * that picks the row, which is how this slipped past the component tests.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useFlatRovingNav } from "./useFlatRovingNav";
import { useTreeSelection, type TreeSelectionResult } from "./useTreeSelection";

interface Node {
  id: string;
  folder?: boolean;
}

const NODES: Node[] = [
  { id: "folder", folder: true },
  { id: "alpha" },
  { id: "bravo" },
  { id: "charlie" },
];
const SELECTABLE = NODES.filter((n) => !n.folder).map((n) => n.id);

let selectionRef: TreeSelectionResult;

function List() {
  const selection = useTreeSelection(SELECTABLE);
  selectionRef = selection;
  const nav = useFlatRovingNav<Node, HTMLDivElement>(
    NODES,
    (n) => n.id,
    () => {},
    { select: { selection, idOf: (n) => (n.folder ? null : n.id) } }
  );
  return (
    <div>
      <div role="tree" data-testid="list" onKeyDown={nav.onKeyDown}>
        {NODES.map((node, index) => {
          if (node.folder) {
            const { ref, ...props } = nav.getItemProps(index);
            return <div key={node.id} ref={ref} data-testid={`row-${node.id}`} {...props} />;
          }
          const { ref, selected, ...props } = nav.getRowProps(index);
          return (
            <div
              key={node.id}
              ref={ref}
              data-testid={`row-${node.id}`}
              aria-selected={selected}
              {...props}
            />
          );
        })}
      </div>
      <button data-testid="clear" onClick={() => selection.clearSelection()}>
        Clear
      </button>
    </div>
  );
}

let container: HTMLDivElement;
let root: Root;

const row = (id: string) => container.querySelector<HTMLElement>(`[data-testid="row-${id}"]`)!;
const selectedRows = () =>
  Array.from(container.querySelectorAll('[aria-selected="true"]')).map((el) =>
    el.getAttribute("data-testid")
  );

/** A real press: pointerdown, mousedown, focus, pointerup, mouseup, click. */
function press(el: HTMLElement, mods: { ctrlKey?: boolean; shiftKey?: boolean } = {}) {
  act(() => {
    el.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, ...mods }));
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, ...mods }));
    el.focus();
    el.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, ...mods }));
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, ...mods }));
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, ...mods }));
  });
}

function key(el: HTMLElement, k: string) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
  });
}

describe("useFlatRovingNav — an empty selection draws no row selected (#10009)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root.render(<List />));
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("draws the pressed rows selected", () => {
    press(row("alpha"));
    expect(selectedRows()).toEqual(["row-alpha"]);
    press(row("charlie"), { ctrlKey: true });
    expect(selectedRows()).toEqual(["row-alpha", "row-charlie"]);
  });

  it("draws no row selected after Clear", () => {
    press(row("alpha"));
    press(row("bravo"), { ctrlKey: true });
    press(container.querySelector<HTMLElement>('[data-testid="clear"]')!);
    expect(selectionRef.selectedIds.size).toBe(0);
    expect(selectedRows()).toEqual([]);
  });

  it("draws no row selected after a single selection is cleared", () => {
    press(row("bravo"));
    act(() => selectionRef.clearSelection());
    expect(selectedRows()).toEqual([]);
  });

  it("draws no row selected when focus returns to the row after the clear (a closed menu)", () => {
    press(row("alpha"));
    press(row("bravo"), { ctrlKey: true });
    act(() => selectionRef.clearSelection());
    act(() => row("bravo").focus());
    expect(selectedRows()).toEqual([]);
    expect(document.activeElement).toBe(row("bravo"));
    expect(row("bravo").tabIndex).toBe(0);
  });

  it("clears with Escape and keeps focus on the row, drawing none selected", () => {
    press(row("alpha"));
    key(row("alpha"), "Escape");
    expect(selectionRef.selectedIds.size).toBe(0);
    expect(selectedRows()).toEqual([]);
    expect(document.activeElement).toBe(row("alpha"));
  });

  it("does not draw the Tab-focused row selected while nothing is selected", () => {
    act(() => row("alpha").focus());
    expect(selectedRows()).toEqual([]);
    expect(row("alpha").tabIndex).toBe(0);
  });

  it("moves focus with the arrow keys and leaves the selection alone (#10021)", () => {
    press(row("alpha"));
    key(row("alpha"), "ArrowDown");
    expect(document.activeElement).toBe(row("bravo"));
    expect(selectedRows()).toEqual(["row-alpha"]);
    key(row("bravo"), "ArrowDown");
    key(row("charlie"), "ArrowUp");
    expect(document.activeElement).toBe(row("bravo"));
    expect(selectedRows()).toEqual(["row-alpha"]);
  });

  it("selects nothing with the arrow keys after Escape, as in Connections (#10021)", () => {
    press(row("alpha"));
    key(row("alpha"), "Escape");
    key(row("alpha"), "ArrowDown");
    expect(document.activeElement).toBe(row("bravo"));
    expect(selectionRef.selectedIds.size).toBe(0);
    expect(selectedRows()).toEqual([]);
    key(row("bravo"), "End");
    key(row("charlie"), "Home");
    expect(selectionRef.selectedIds.size).toBe(0);
  });

  it("does not range a Shift+click from the row pressed before the Clear", () => {
    press(row("alpha"));
    press(row("bravo"), { ctrlKey: true });
    press(container.querySelector<HTMLElement>('[data-testid="clear"]')!);
    press(row("charlie"), { shiftKey: true });
    expect(selectedRows()).toEqual(["row-charlie"]);
  });

  it("still ranges a Shift+click from the Tab-focused row (#9685)", () => {
    act(() => row("alpha").focus());
    press(row("charlie"), { shiftKey: true });
    expect(selectedRows()).toEqual(["row-alpha", "row-bravo", "row-charlie"]);
  });

  it("keeps the selection when focus moves onto a folder, as in Connections (#10021)", () => {
    press(row("alpha"));
    key(row("alpha"), "ArrowUp");
    expect(document.activeElement).toBe(row("folder"));
    expect(selectedRows()).toEqual(["row-alpha"]);
    press(row("folder"));
    expect(selectedRows()).toEqual(["row-alpha"]);
    expect(row("folder").tabIndex).toBe(0);
  });
});
