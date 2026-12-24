import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { SidebarSearch } from "./SidebarSearch";

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement) {
  act(() => {
    root.render(ui);
  });
}

const q = (id: string) => container.querySelector(`[data-testid="${id}"]`);

describe("SidebarSearch's one no-results block (#8175)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("shows no block while something matches", () => {
    render(
      <SidebarSearch
        things="connections"
        value="web"
        onValueChange={() => {}}
        hasItems
        nothingMatches={false}
        noResultsTestId="none"
      />
    );
    expect(q("none")).toBeNull();
  });

  it("shows the block right after the field row, with the whole query", () => {
    render(
      <SidebarSearch
        things="connections"
        value="  zzqxnomatch "
        onValueChange={() => {}}
        hasItems
        nothingMatches
        noResultsTestId="none"
      />
    );
    const block = q("none")!;
    expect(block.previousElementSibling?.className).toBe("sidebar-search");
    expect(block.querySelector(".ui-empty__title")?.textContent).toBe(
      "No connections match “zzqxnomatch”."
    );
    // The quoted query is one unit, cut in its middle when it does not fit.
    const query = block.querySelector('[data-testid="sidebar-no-results-query"]')!;
    expect(query.textContent).toBe("“zzqxnomatch”.");
    expect(query.querySelector(".ui-truncate")).not.toBeNull();
  });

  it("hides the match count while the block says it", () => {
    render(
      <SidebarSearch
        things="connections"
        value="zz"
        onValueChange={() => {}}
        hasItems
        matchCount="No matches"
        nothingMatches
        countTestId="count"
      />
    );
    expect(q("count")?.textContent).toBe("");
  });

  it("keeps the count for one match or more", () => {
    render(
      <SidebarSearch
        things="connections"
        value="web"
        onValueChange={() => {}}
        hasItems
        matchCount="2 matches"
        countTestId="count"
      />
    );
    expect(q("count")?.textContent).toBe("2 matches");
  });

  it("Clear search clears the query, or runs the view's own clear", () => {
    const onValueChange = vi.fn();
    const onClearSearch = vi.fn();
    const props = {
      things: "services",
      value: "zz",
      onValueChange,
      hasItems: true,
      nothingMatches: true,
      noResultsClearTestId: "clear",
    };
    render(<SidebarSearch {...props} />);
    act(() => (q("clear") as HTMLButtonElement).click());
    expect(onValueChange).toHaveBeenCalledWith("");

    render(<SidebarSearch {...props} onClearSearch={onClearSearch} />);
    act(() => (q("clear") as HTMLButtonElement).click());
    expect(onClearSearch).toHaveBeenCalledTimes(1);
  });

  it("shows a view's own actions before Clear search (#8467)", () => {
    render(
      <SidebarSearch
        things="connections"
        value="ops@newhost.example"
        onValueChange={() => {}}
        hasItems
        nothingMatches
        noResultsTestId="none"
        noResultsClearTestId="clear"
        noResultsActions={<button data-testid="own">Connect</button>}
      />
    );
    const buttons = [...q("none")!.querySelectorAll("button")].map((b) =>
      b.getAttribute("data-testid")
    );
    expect(buttons).toEqual(["own", "clear"]);
  });
});
