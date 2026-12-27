import { describe, it, expect, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { ListRow, LIST_ROW_CLASS } from "./ListRow";

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement) {
  act(() => {
    root.render(ui);
  });
}

function row(): HTMLElement {
  return container.querySelector('[data-testid="row"]') as HTMLElement;
}

describe("ListRow (#9677)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("renders a list item with the shared row class by default", () => {
    render(
      <ul>
        <ListRow data-testid="row">entry</ListRow>
      </ul>
    );
    expect(row().tagName).toBe("LI");
    expect(row().className).toBe(LIST_ROW_CLASS);
    expect(row().textContent).toBe("entry");
  });

  it("renders a div when asked, keeping the list's own class after the shared one", () => {
    render(
      <ListRow as="div" className="native-plugin-row" data-testid="row" aria-label="Plugin">
        entry
      </ListRow>
    );
    expect(row().tagName).toBe("DIV");
    expect(row().className).toBe(`${LIST_ROW_CLASS} native-plugin-row`);
    expect(row().getAttribute("aria-label")).toBe("Plugin");
  });
});
