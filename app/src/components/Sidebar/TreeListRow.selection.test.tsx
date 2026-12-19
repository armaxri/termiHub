/**
 * The Tab entry row is not a selection (#8143): a list built on the shared row
 * draws no row selected until the user picks one (focus, a press, the arrow
 * keys), as Connections and Services do. The entry row stays the list's one
 * Tab stop.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TooltipProvider } from "@/components/ui";
import { useFlatRovingNav } from "@/hooks/useFlatRovingNav";
import { TreeListRow } from "./TreeListRow";

const NAMES = ["alpha", "bravo", "charlie"];

function List() {
  const nav = useFlatRovingNav<string, HTMLElement>(
    NAMES,
    (name) => name,
    () => {}
  );
  return (
    <div role="tree" aria-label="List" onKeyDown={nav.onKeyDown}>
      {NAMES.map((name, index) => (
        <TreeListRow
          key={name}
          menu={[]}
          name={name}
          icon={null}
          details={[]}
          indentPx={0}
          rowProps={nav.getRowProps(index)}
          wrapperTestId={`wrap-${name}`}
          testId={`row-${name}`}
          moreTestId={`more-${name}`}
        />
      ))}
    </div>
  );
}

let container: HTMLDivElement;
let root: Root;

const row = (name: string) => container.querySelector<HTMLElement>(`[data-testid="row-${name}"]`)!;
const wrap = (name: string) =>
  container.querySelector<HTMLElement>(`[data-testid="wrap-${name}"]`)!;
const selectedRows = () =>
  Array.from(container.querySelectorAll(".ui-row--selected, [aria-selected=true]"));

describe("TreeListRow — the entry row is not selected (#8143)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <List />
        </TooltipProvider>
      );
    });
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("draws no row selected at rest, and the first row is still the Tab stop", () => {
    expect(selectedRows()).toEqual([]);
    expect(row("alpha").tabIndex).toBe(0);
    expect(row("alpha").getAttribute("aria-selected")).toBe("false");
    expect(row("bravo").tabIndex).toBe(-1);
    expect(row("charlie").tabIndex).toBe(-1);
  });

  it("selects the row keyboard focus lands on, and the arrow keys move it", () => {
    act(() => row("alpha").focus());
    expect(wrap("alpha").classList).toContain("ui-row--selected");
    expect(row("alpha").getAttribute("aria-selected")).toBe("true");
    act(() => {
      row("alpha").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    expect(document.activeElement).toBe(row("bravo"));
    expect(wrap("bravo").classList).toContain("ui-row--selected");
    expect(wrap("alpha").classList).not.toContain("ui-row--selected");
    expect(selectedRows()).toHaveLength(2); // bravo's wrapper and its row button
  });

  it("selects a pressed row even where a press does not focus it", () => {
    act(() => {
      row("charlie").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    });
    expect(wrap("charlie").classList).toContain("ui-row--selected");
    expect(row("charlie").tabIndex).toBe(0);
    expect(wrap("alpha").classList).not.toContain("ui-row--selected");
  });

  it("keeps the pick when focus leaves the list", () => {
    act(() => row("bravo").focus());
    act(() => row("bravo").blur());
    expect(wrap("bravo").classList).toContain("ui-row--selected");
  });
});
