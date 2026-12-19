import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import { Disclosure } from "./Disclosure";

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

describe("Disclosure (#8120)", () => {
  it("leads its summary with the app's chevron", () => {
    act(() =>
      root.render(
        <Disclosure summary="Details" data-testid="d" summaryProps={{ "data-testid": "d-toggle" }}>
          <p>More</p>
        </Disclosure>
      )
    );
    const details = container.querySelector('[data-testid="d"]')!;
    const summary = container.querySelector('[data-testid="d-toggle"]')!;
    expect(details.tagName).toBe("DETAILS");
    expect(details.classList.contains("ui-disclosure")).toBe(true);
    expect(summary.tagName).toBe("SUMMARY");
    expect(summary.parentElement).toBe(details);
    expect(summary.classList.contains("ui-disclosure__summary")).toBe(true);
    const chevron = summary.firstElementChild!;
    expect(chevron.classList.contains("ui-disclosure__chevron")).toBe(true);
    expect(chevron.getAttribute("aria-hidden")).toBe("true");
    expect(summary.textContent).toBe("Details");
    expect(container.querySelectorAll("summary")).toHaveLength(1);
  });

  it("keeps the caller's classes and open state", () => {
    act(() =>
      root.render(
        <Disclosure
          className="caller"
          open
          summary={<code>cmd</code>}
          summaryProps={{ className: "caller-summary" }}
          data-testid="d"
        >
          <p>Body</p>
        </Disclosure>
      )
    );
    const details = container.querySelector<HTMLDetailsElement>('[data-testid="d"]')!;
    expect(details.className).toBe("ui-disclosure caller");
    expect(details.querySelector("summary")!.className).toBe(
      "ui-disclosure__summary caller-summary"
    );
    expect(details.querySelector("summary code")!.textContent).toBe("cmd");
    expect(details.open).toBe(true);
  });
});
