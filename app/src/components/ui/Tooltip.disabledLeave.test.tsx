/**
 * #10090: a disabled button's tooltip, its reason for being off, stayed open
 * after the pointer left. Radix keeps a tooltip open past the trigger's
 * `pointerleave` while the pointer may be crossing to the content, and closes
 * it only on a later `pointermove` outside that path. A pointer that stops (or
 * jumps in one move) past the trigger sends none, so the reason stayed on
 * screen. A tooltip on an off trigger now closes on the leave itself.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Tooltip, TooltipProvider } from "./Tooltip";
import { Button } from "./Button";

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement) {
  act(() => root.render(<TooltipProvider delayDuration={0}>{ui}</TooltipProvider>));
}

function tooltip(): Element | null {
  return document.querySelector(".ui-tooltip__content");
}

/** Hover the trigger, as Radix opens on a mouse `pointermove`. */
function hover(trigger: HTMLElement) {
  act(() => {
    trigger.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse" }));
    vi.runOnlyPendingTimers();
  });
}

/** The pointer leaves the trigger, with no move after it. */
function leave(trigger: HTMLElement) {
  act(() => {
    // React builds onPointerLeave from pointerout; Radix listens to pointerleave.
    trigger.dispatchEvent(
      new PointerEvent("pointerout", {
        bubbles: true,
        pointerType: "mouse",
        relatedTarget: document.body,
      })
    );
    trigger.dispatchEvent(new PointerEvent("pointerleave", { pointerType: "mouse" }));
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe("ui/Tooltip: an off trigger's tooltip closes when the pointer leaves (#10090)", () => {
  it("closes an aria-disabled trigger's tooltip on pointer leave", () => {
    render(
      <Tooltip content="Open a remote connection first">
        <button aria-label="Copy" aria-disabled="true">
          icon
        </button>
      </Tooltip>
    );
    const trigger = document.querySelector("button") as HTMLButtonElement;
    hover(trigger);
    expect(tooltip()?.textContent).toContain("Open a remote connection first");
    leave(trigger);
    expect(tooltip()).toBeNull();
  });

  it("closes a Button's disabled-reason tooltip on pointer leave", () => {
    render(
      <Button tooltip="Copy (F5)" disabledReason="Open a remote connection first">
        Copy
      </Button>
    );
    const trigger = document.querySelector("button") as HTMLButtonElement;
    hover(trigger);
    expect(tooltip()?.textContent).toContain("Open a remote connection first");
    leave(trigger);
    expect(tooltip()).toBeNull();
  });

  it("still shows the reason on keyboard focus", () => {
    render(
      <Button tooltip="Copy (F5)" disabledReason="Open a remote connection first">
        Copy
      </Button>
    );
    const trigger = document.querySelector("button") as HTMLButtonElement;
    act(() => trigger.focus());
    expect(tooltip()?.textContent).toContain("Open a remote connection first");
    act(() => trigger.blur());
    expect(tooltip()).toBeNull();
  });
});
