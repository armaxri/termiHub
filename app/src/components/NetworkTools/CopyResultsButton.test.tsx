/**
 * The Copy results button's hint is the shared `Tooltip`, not a native
 * `title=` (#9813), and it works without an app-level provider.
 */
import { describe, it, expect, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { tooltipOf } from "@/test/tooltip";
import { CopyResultsButton } from "./CopyResultsButton";

let container: HTMLDivElement;
let root: Root;

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("CopyResultsButton (#9813)", () => {
  it("names its action in the shared tooltip and carries no native title", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(<CopyResultsButton getText={() => "x"} disabled={false} data-testid="copy" />);
    });
    const button = container.querySelector('[data-testid="copy"]');
    expect(button?.getAttribute("title")).toBeNull();
    expect(tooltipOf(button)).toBe("Copy the results as text");
  });
});
