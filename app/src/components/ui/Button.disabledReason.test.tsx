/**
 * #9023: one "off with a reason" contract for buttons. A Button given a
 * `disabledReason` is aria-disabled, not natively disabled, so Tab still
 * reaches it; keyboard focus on the button itself opens the reason's tooltip;
 * the reason is its `aria-describedby` description; and a click does nothing.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { Button } from "./Button";
import { tooltipOf, withTooltip } from "@/test/tooltip";
import { offReasonOf } from "@/test/offReason";

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

const UI_CSS = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "ui.css"), "utf8");

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement): void {
  act(() => {
    root.render(withTooltip(ui));
  });
}

function byTestId(id: string): HTMLButtonElement {
  return container.querySelector(`[data-testid="${id}"]`) as HTMLButtonElement;
}

/** What Tab can land on, in document order (no positive tabindex is used). */
function tabbables(): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>("button, [tabindex]")].filter(
    (el) => !(el as HTMLButtonElement).disabled && el.tabIndex >= 0 && !el.hidden
  );
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("Button disabledReason (#9023)", () => {
  it("stays in the tab order, aria-disabled rather than disabled", () => {
    render(
      <>
        <Button data-testid="before">Before</Button>
        <Button data-testid="off" disabledReason="Select items first">
          Copy
        </Button>
      </>
    );
    const off = byTestId("off");
    expect(off.disabled).toBe(false);
    expect(off.getAttribute("aria-disabled")).toBe("true");
    expect(tabbables()).toContain(off);
    act(() => off.focus());
    expect(document.activeElement).toBe(off);
  });

  it("describes itself by the reason and shows it in the tooltip on focus", () => {
    render(
      <Button data-testid="off" aria-label="Copy" tooltip="Copy (F5)" disabledReason="Select first">
        Copy
      </Button>
    );
    const off = byTestId("off");
    // The name stays the action's; the reason is the description.
    expect(off.getAttribute("aria-label")).toBe("Copy");
    expect(offReasonOf(off)).toBe("Select first");
    expect(tooltipOf(off)).toBe("Select first");
  });

  it("does nothing on click, and does not submit its form", () => {
    const onClick = vi.fn();
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <Button data-testid="off" type="submit" onClick={onClick} disabledReason="Fix the form">
          Save
        </Button>
      </form>
    );
    act(() => byTestId("off").click());
    expect(onClick).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("shows its own tooltip while on, and the reason while off, without remounting", () => {
    const onClick = vi.fn();
    const view = (reason: string | null) => (
      <Button
        data-testid="nav"
        aria-label="Next match"
        tooltip="Next (Enter)"
        disabledReason={reason}
        onClick={onClick}
      />
    );
    render(view(null));
    const on = byTestId("nav");
    expect(on.hasAttribute("aria-disabled")).toBe(false);
    expect(on.hasAttribute("aria-describedby")).toBe(false);
    expect(tooltipOf(on)).toBe("Next (Enter)");
    act(() => on.click());
    expect(onClick).toHaveBeenCalledTimes(1);

    render(view("No matches to go to"));
    // The same node: focus is not lost when the reason comes and goes.
    expect(byTestId("nav")).toBe(on);
    expect(offReasonOf(on)).toBe("No matches to go to");
    expect(tooltipOf(on)).toBe("No matches to go to");
  });

  it("points at a reason already on screen, with no tooltip of its own", () => {
    render(
      <>
        <span id="why">Tick at least one tab</span>
        <Button data-testid="off" disabledReasonId="why">
          Reopen
        </Button>
      </>
    );
    const off = byTestId("off");
    expect(off.getAttribute("aria-disabled")).toBe("true");
    expect(off.getAttribute("aria-describedby")).toBe("why");
    expect(tooltipOf(off)).toBeNull();
  });

  it("keeps a caller's own description after the reason, once each", () => {
    render(
      <>
        <span id="row-reason">Disk full.</span>
        <Button
          data-testid="off"
          aria-describedby="row-reason"
          disabledReason="Free some space"
          disabledReasonId="row-reason"
        >
          Retry
        </Button>
      </>
    );
    expect(byTestId("off").getAttribute("aria-describedby")).toBe("row-reason");
  });

  it("looks exactly like a natively disabled button, keeping pointer events", () => {
    render(
      <Button data-testid="off" variant="ghost" disabledReason="Nothing to do">
        X
      </Button>
    );
    expect(byTestId("off").classList.contains("ui-btn--off")).toBe(true);
    const offRule = UI_CSS.match(
      /\.ui-btn--off\[aria-disabled="true"\]:not\(\[disabled\]\):not\(\.ui-btn--primary\)\s*\{([^}]*)\}/
    );
    expect(offRule?.[1]).toContain("background: var(--bg-tertiary)");
    expect(offRule?.[1]).toContain("color: var(--text-muted)");
    expect(offRule?.[1]).not.toContain("pointer-events");
    expect(UI_CSS).toMatch(
      /\.ui-btn--ghost\.ui-btn--off\[aria-disabled="true"\]:not\(\[disabled\]\),\s*\.ui-btn--link\.ui-btn--off[^{]*\{[^}]*color: var\(--text-disabled\)/
    );
  });
});
