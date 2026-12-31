import { describe, it, expect, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { ListEmptyState } from "./ListEmptyState";

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement) {
  act(() => {
    root.render(ui);
  });
}

const q = (selector: string) => container.querySelector<HTMLElement>(selector);

describe("ListEmptyState (#9990)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("renders the panel look with the title and the next-step line", () => {
    render(
      <ListEmptyState
        title="No custom rules yet"
        hint="Use Add rule to highlight your own patterns."
        data-testid="empty"
      />
    );
    const wrapper = q('[data-testid="empty"]');
    expect(wrapper?.className).toContain("ui-empty--panel");
    expect(q(".ui-empty__title")?.textContent).toBe("No custom rules yet");
    expect(q(".ui-empty__description")?.textContent).toBe(
      "Use Add rule to highlight your own patterns."
    );
  });

  it("renders no next-step line when none is given", () => {
    render(<ListEmptyState title="No plugins yet" />);
    expect(q(".ui-empty__description")).toBeNull();
  });

  it("renders an optional action under the text", () => {
    render(<ListEmptyState title="No plugins yet" action={<button type="button">Go</button>} />);
    expect(q(".ui-empty__actions button")?.textContent).toBe("Go");
  });

  it("is not a live region: a persistent empty list is not announced", () => {
    render(<ListEmptyState title="No plugins yet" data-testid="empty" />);
    expect(q('[data-testid="empty"]')?.getAttribute("role")).toBeNull();
  });
});
