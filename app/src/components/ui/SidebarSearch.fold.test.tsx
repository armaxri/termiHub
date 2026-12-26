import { describe, it, expect, beforeEach, afterEach } from "vitest";
import React, { act, useState } from "react";
import { createRoot, Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { SidebarSearch } from "./SidebarSearch";
import { TooltipProvider } from "./Tooltip";

/**
 * #9061: a foldable sidebar search is a search icon button until it is used.
 * A click expands the field and moves the focus into it; Escape or leaving it
 * empty folds it back; a query keeps it open. The field keeps its names.
 *
 * jsdom has no layout, so "folded" is read from the row's
 * `sidebar-search--folded` class, which the stylesheet turns into the icon.
 */

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement) {
  act(() => {
    root.render(ui);
  });
}

const row = () => container.querySelector<HTMLElement>(".sidebar-search")!;
const field = () => container.querySelector<HTMLInputElement>('[data-testid="search"]')!;
const toggle = () => container.querySelector<HTMLButtonElement>('[data-testid="search-toggle"]')!;
const folded = () => row().classList.contains("sidebar-search--folded");

function press(key: string) {
  act(() => {
    field().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

/** A view holding a foldable search, its query in state. */
function View({ initial = "", foldable = true }: { initial?: string; foldable?: boolean }) {
  const [value, setValue] = useState(initial);
  return (
    <TooltipProvider>
      <SidebarSearch
        things="files"
        hasItems
        value={value}
        onValueChange={setValue}
        foldable={foldable}
        data-testid="search"
        toggleTestId="search-toggle"
      />
      <button type="button" data-testid="elsewhere">
        elsewhere
      </button>
    </TooltipProvider>
  );
}

describe("SidebarSearch foldable (#9061)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("starts folded, with a search icon button in the row", () => {
    render(<View />);
    expect(folded()).toBe(true);
    expect(row().classList.contains("sidebar-search--foldable")).toBe(true);
    expect(toggle().parentElement).toBe(row());
  });

  it("expands on a click on the icon and moves the focus into the field", () => {
    render(<View />);
    act(() => toggle().click());
    expect(folded()).toBe(false);
    expect(document.activeElement).toBe(field());
  });

  it("folds back on Escape in the empty field, handing the focus to the icon", () => {
    render(<View />);
    act(() => toggle().click());
    press("Escape");
    expect(folded()).toBe(true);
    expect(document.activeElement).toBe(toggle());
  });

  it("folds back when the empty field loses the focus", () => {
    render(<View />);
    act(() => toggle().click());
    act(() => container.querySelector<HTMLButtonElement>('[data-testid="elsewhere"]')!.focus());
    expect(folded()).toBe(true);
  });

  it("stays open while it holds a query, focused or not", () => {
    render(<View initial="log" />);
    expect(folded()).toBe(false);
    act(() => field().focus());
    act(() => container.querySelector<HTMLButtonElement>('[data-testid="elsewhere"]')!.focus());
    expect(folded()).toBe(false);
  });

  it("Escape with a query clears it first and stays open; a second Escape folds", () => {
    render(<View initial="log" />);
    act(() => field().focus());
    press("Escape");
    expect(field().value).toBe("");
    expect(folded()).toBe(false);
    expect(document.activeElement).toBe(field());
    press("Escape");
    expect(folded()).toBe(true);
  });

  it("opens when the field gets the focus another way (Tab, Cmd/Ctrl+F)", () => {
    render(<View />);
    act(() => field().focus());
    expect(folded()).toBe(false);
  });

  it("keeps the field's keyboard and screen-reader names", () => {
    render(<View />);
    expect(field().getAttribute("type")).toBe("search");
    expect(field().getAttribute("aria-label")).toBe("Search files");
    expect(field().getAttribute("placeholder")).toBe("Search files");
    expect(field().getAttribute("aria-keyshortcuts")).toBe(
      "Enter ArrowDown Escape Control+F Meta+F"
    );
    // The icon says what it opens, and which field.
    expect(toggle().getAttribute("aria-label")).toBe("Search files");
    expect(toggle().getAttribute("aria-controls")).toBe(field().id);
    expect(field().id).not.toBe("");
  });

  it("a search that is not foldable has no icon and never folds", () => {
    render(<View foldable={false} />);
    expect(container.querySelector('[data-testid="search-toggle"]')).toBeNull();
    expect(folded()).toBe(false);
    expect(row().classList.contains("sidebar-search--foldable")).toBe(false);
  });
});

describe("the folded look is the view's to turn on (#9061)", () => {
  const css = readFileSync("app/src/components/ui/SidebarSearch.css", "utf8");

  /** The declarations of `selector` in `source`. */
  function rule(source: string, selector: string): string {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\>]/g, "\\$&");
    return source.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
  }

  it("hides the icon unless the row is folded and the view sets the property", () => {
    expect(rule(css, ".sidebar-search > .sidebar-search__toggle")).toMatch(/display:\s*none/);
    expect(rule(css, ".sidebar-search--folded > .sidebar-search__toggle")).toMatch(
      /display:\s*var\(--sidebar-search-folded-toggle,\s*none\)/
    );
  });

  it("keeps a folded row's field showing unless the view sets the property", () => {
    expect(rule(css, ".sidebar-search--folded > .ui-search-input")).toMatch(
      /display:\s*var\(--sidebar-search-folded-field,\s*flex\)/
    );
  });
});
