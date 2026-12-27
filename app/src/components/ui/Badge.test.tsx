import { describe, it, expect, beforeEach, afterEach } from "vitest";
import React, { act, createRef } from "react";
import { createRoot, Root } from "react-dom/client";
import { Badge, BADGE_TONES } from "./Badge";
import { checkA11y } from "@/test/axe";

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement) {
  act(() => {
    root.render(ui);
  });
}

function badge(): HTMLElement {
  return container.querySelector('[data-testid="badge"]') as HTMLElement;
}

describe("Badge", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("is a neutral read-only tag by default", () => {
    render(<Badge data-testid="badge">plugin</Badge>);
    const el = badge();
    expect(el.tagName).toBe("SPAN");
    expect(el.textContent).toBe("plugin");
    expect(el.className).toBe("ui-badge ui-badge--neutral");
    expect(el.getAttribute("tabindex")).toBeNull();
  });

  it.each(BADGE_TONES)("draws the %s tone with one modifier class", (tone) => {
    render(
      <Badge tone={tone} data-testid="badge">
        x
      </Badge>
    );
    expect(badge().classList.contains(`ui-badge--${tone}`)).toBe(true);
    expect([...badge().classList].filter((c) => c.startsWith("ui-badge--"))).toHaveLength(1);
  });

  it("hides its glyph from assistive technology, so the word carries the meaning", () => {
    render(
      <Badge tone="warning" icon={<svg data-testid="glyph" />} data-testid="badge">
        Read-only
      </Badge>
    );
    const icon = badge().querySelector(".ui-badge__icon")!;
    expect(icon.getAttribute("aria-hidden")).toBe("true");
    expect(icon.querySelector('[data-testid="glyph"]')).not.toBeNull();
    expect(badge().textContent).toBe("Read-only");
  });

  it("adds a monospace modifier and a caller's layout class", () => {
    render(
      <Badge mono className="row__mark" data-testid="badge">
        v0.1.0
      </Badge>
    );
    expect(badge().className).toBe("ui-badge ui-badge--neutral ui-badge--mono row__mark");
  });

  it("forwards its ref and attributes, so a tooltip trigger can wrap it", () => {
    const ref = createRef<HTMLSpanElement>();
    render(
      <Badge ref={ref} title="why" role="status" tabIndex={0} data-testid="badge">
        restart required
      </Badge>
    );
    expect(ref.current).toBe(badge());
    expect(badge().getAttribute("title")).toBe("why");
    expect(badge().getAttribute("role")).toBe("status");
    expect(badge().getAttribute("tabindex")).toBe("0");
  });

  it("has no accessibility violations", async () => {
    render(
      <div>
        {BADGE_TONES.map((tone) => (
          <Badge key={tone} tone={tone}>
            {tone}
          </Badge>
        ))}
      </div>
    );
    await checkA11y(container);
  });
});
