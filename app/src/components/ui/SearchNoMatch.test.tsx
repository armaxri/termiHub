import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { SearchNoMatch } from "./SearchNoMatch";

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement) {
  act(() => {
    root.render(ui);
  });
}

describe("SearchNoMatch (#10101)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("says nothing matched, then the ways on, then a quiet Clear search last", () => {
    const onClear = vi.fn();
    render(
      <SearchNoMatch
        title="No results match “x”"
        description="Try fewer or other words."
        onClear={onClear}
        clearTestId="clear"
        data-testid="empty"
      >
        <button data-testid="way-on">Go</button>
      </SearchNoMatch>
    );
    const empty = container.querySelector('[data-testid="empty"]');
    expect(empty?.classList.contains("search-no-match")).toBe(true);
    expect(empty?.textContent).toContain("No results match “x”");
    expect(empty?.textContent).toContain("Try fewer or other words.");
    const buttons = Array.from(empty?.querySelectorAll("button") ?? []);
    expect(buttons.map((b) => b.getAttribute("data-testid"))).toEqual(["way-on", "clear"]);
    expect(buttons[1].textContent).toBe("Clear search");
    expect(buttons[1].className).toContain("link");
    act(() => buttons[1].click());
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it("shows no actions when there is no way on and nothing to clear", () => {
    render(<SearchNoMatch title="Nothing here" data-testid="empty" />);
    expect(container.querySelector(".ui-empty__actions")).toBeNull();
  });
});
