import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Tooltip, TooltipLines, TooltipProvider } from "./Tooltip";

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement) {
  act(() => {
    root.render(ui);
  });
}

/** Wrap in a zero-delay provider so hover reveals the tooltip synchronously. */
function withProvider(ui: React.ReactElement): React.ReactElement {
  return <TooltipProvider delayDuration={0}>{ui}</TooltipProvider>;
}

describe("Tooltip", () => {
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

  it("works outside the app's provider, opening on focus (#9861)", () => {
    render(
      <Tooltip content="Copy error">
        <button data-testid="lone" aria-label="Copy error">
          icon
        </button>
      </Tooltip>
    );
    const trigger = document.querySelector('[data-testid="lone"]') as HTMLButtonElement;
    act(() => trigger.focus());
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe("Copy error");
  });

  it("renders the trigger child and keeps it focusable", () => {
    render(
      withProvider(
        <Tooltip content="Connections">
          <button data-testid="trigger" aria-label="Connections">
            icon
          </button>
        </Tooltip>
      )
    );
    const trigger = document.querySelector('[data-testid="trigger"]') as HTMLButtonElement;
    expect(trigger).toBeTruthy();
    expect(trigger.tagName).toBe("BUTTON");
    // Trigger is reachable without an injected tabindex removing it from tab order.
    expect(trigger.getAttribute("tabindex")).not.toBe("-1");
    act(() => trigger.focus());
    expect(document.activeElement).toBe(trigger);
  });

  it("shows the content on focus and forwards data-testid to the content", () => {
    render(
      withProvider(
        <Tooltip content="Settings" data-testid="tt-content">
          <button aria-label="Settings">icon</button>
        </Tooltip>
      )
    );
    const trigger = document.querySelector("button") as HTMLButtonElement;
    act(() => {
      trigger.focus();
      trigger.dispatchEvent(new FocusEvent("focus", { bubbles: true }));
    });
    const content = document.querySelector('[data-testid="tt-content"]');
    expect(content).toBeTruthy();
    expect(content?.textContent).toContain("Settings");
    expect(content?.classList.contains("ui-tooltip__content")).toBe(true);
  });

  it("shows the content on pointer hover after the group delay", () => {
    // Radix opens hover-triggered tooltips through the provider's delay timer,
    // so drive it with fake timers rather than relying on wall-clock timing.
    vi.useFakeTimers();
    try {
      render(
        withProvider(
          <Tooltip content="Log Viewer" data-testid="tt-content">
            <button aria-label="Log Viewer">icon</button>
          </Tooltip>
        )
      );
      const trigger = document.querySelector("button") as HTMLButtonElement;
      act(() => {
        trigger.dispatchEvent(
          new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse" })
        );
      });
      act(() => {
        vi.runOnlyPendingTimers();
      });
      const content = document.querySelector('[data-testid="tt-content"]');
      expect(content?.textContent).toContain("Log Viewer");
    } finally {
      vi.useRealTimers();
    }
  });

  it("wires the trigger to its tooltip via aria-describedby when open", () => {
    render(
      withProvider(
        <Tooltip content="Connections">
          <button aria-label="Connections">icon</button>
        </Tooltip>
      )
    );
    const trigger = document.querySelector("button") as HTMLButtonElement;
    act(() => {
      trigger.focus();
      trigger.dispatchEvent(new FocusEvent("focus", { bubbles: true }));
    });
    // Radix associates the visible tooltip with its trigger for screen readers.
    expect(trigger.getAttribute("aria-describedby")).toBeTruthy();
  });
  it("wraps a long URL at its joints, inside the tooltip (#6493)", () => {
    const url = "https://api.staging.example.com/v2/health/readiness";
    render(
      withProvider(
        <Tooltip content={url} data-testid="tt-url">
          <button aria-label="Monitor">icon</button>
        </Tooltip>
      )
    );
    const trigger = document.querySelector("button") as HTMLButtonElement;
    act(() => {
      trigger.focus();
      trigger.dispatchEvent(new FocusEvent("focus", { bubbles: true }));
    });
    const content = document.querySelector('[data-testid="tt-url"]');
    const token = content?.querySelector(".ui-wrap-token");
    expect(token?.textContent).toBe(url);
    expect(token?.querySelectorAll("wbr").length).toBeGreaterThan(3);
  });

  it("wraps each line of multi-line help at its joints (#6493)", () => {
    render(<TooltipLines lines={["build-01.staging.example.com", "Agent 1.2.3"]} />);
    const lines = container.querySelectorAll(".ui-tooltip__line");
    expect(lines).toHaveLength(2);
    expect(lines[0].classList.contains("ui-wrap-token")).toBe(true);
    expect(lines[0].textContent).toBe("build-01.staging.example.com");
    expect(lines[0].querySelectorAll("wbr").length).toBeGreaterThan(0);
  });

  it("opens nothing left over when a hold shut lifts (#9292)", () => {
    // Focused while its caller held it shut: Radix asked to open, was refused,
    // and never reports the matching close. Lifting the hold must not show it.
    const ui = (held: boolean) =>
      withProvider(
        <Tooltip content="Files" open={held ? false : undefined}>
          <button aria-label="Files">icon</button>
        </Tooltip>
      );
    render(ui(true));
    const trigger = document.querySelector("button") as HTMLButtonElement;
    act(() => trigger.focus());
    expect(document.querySelector(".ui-tooltip__content")).toBeNull();
    act(() => trigger.blur());
    render(ui(false));
    expect(document.querySelector(".ui-tooltip__content")).toBeNull();
    // Unheld, it opens on focus as ever.
    act(() => trigger.focus());
    expect(document.querySelector(".ui-tooltip__content")?.textContent).toContain("Files");
  });
  it("closes on a leave in the same frame as the move that opened it", () => {
    // A row's actions revealed under the pointer shrink the name it just
    // entered: the leave comes before React renders the open, and Radix,
    // comparing with the `open` it last rendered, drops the close.
    function Controlled() {
      const [open, setOpen] = React.useState(false);
      return (
        <Tooltip content="Release" closeOnLeave open={open} onOpenChange={setOpen}>
          <span data-testid="name">Release</span>
        </Tooltip>
      );
    }
    vi.useFakeTimers();
    try {
      render(withProvider(<Controlled />));
      const trigger = document.querySelector("[data-testid=name]") as HTMLElement;
      act(() => {
        trigger.dispatchEvent(
          new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse" })
        );
        vi.runOnlyPendingTimers();
        // React builds onPointerLeave from pointerout.
        trigger.dispatchEvent(
          new PointerEvent("pointerout", {
            bubbles: true,
            pointerType: "mouse",
            relatedTarget: document.body,
          })
        );
      });
      expect(document.querySelector(".ui-tooltip__content")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
