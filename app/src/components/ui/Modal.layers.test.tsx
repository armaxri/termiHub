/**
 * A tooltip still showing when a dialog opens must not take its Escape (#6219).
 *
 * The tooltip's Escape listener was registered first. It closed the tooltip and
 * marked the Escape handled, so the dialog stayed open until a second Escape.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Modal } from "./Modal";
import { Tooltip, TooltipProvider } from "./Tooltip";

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

/** A tooltip that shows until Radix asks it to close, as one under the pointer does. */
function ShownTooltip() {
  const [open, setOpen] = useState(true);
  return (
    <Tooltip content="More actions" open={open} onOpenChange={setOpen}>
      <button type="button">…</button>
    </Tooltip>
  );
}

describe("Modal among other Radix layers", () => {
  it("closes on Escape while a tooltip opened before it still shows", () => {
    const onOpenChange = vi.fn();
    const ui = (open: boolean) => (
      <TooltipProvider delayDuration={0}>
        <ShownTooltip />
        <Modal open={open} onOpenChange={onOpenChange} title="Save recording">
          <input data-testid="name" />
        </Modal>
      </TooltipProvider>
    );
    // The tooltip shows first; the dialog opens over it.
    act(() => root.render(ui(false)));
    expect(document.querySelector("[role=tooltip]")).not.toBeNull();
    act(() => root.render(ui(true)));
    const name = document.querySelector('[data-testid="name"]')!;
    act(() => {
      name.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
      );
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  // #6353 / #6360: the tooltip Modal closed stayed mounted for its exit
  // animation, so its layer still took the Escape pressed right after the
  // dialog opened. jsdom never fires `animationend`, so here the exit lasts.
  it("closes on Escape while the tooltip it closed would still be animating out", () => {
    const style = document.createElement("style");
    style.textContent =
      '.ui-tooltip__content[data-state="closed"] { animation-name: ui-fade-out; }';
    document.head.appendChild(style);
    // A browser's computed style is live; jsdom's is a snapshot. Radix Presence
    // reads the exit animation from the style it took at mount, so make it live.
    const snapshot = window.getComputedStyle.bind(window);
    const live = vi.spyOn(window, "getComputedStyle").mockImplementation(
      (el: Element) =>
        new Proxy({} as CSSStyleDeclaration, {
          get: (_target, prop) => Reflect.get(snapshot(el), prop),
        })
    );
    try {
      const onOpenChange = vi.fn();
      const ui = (open: boolean) => (
        <TooltipProvider delayDuration={0}>
          <ShownTooltip />
          <Modal open={open} onOpenChange={onOpenChange} title="Export connections">
            <input data-testid="name" />
          </Modal>
        </TooltipProvider>
      );
      act(() => root.render(ui(false)));
      expect(document.querySelector("[role=tooltip]")).not.toBeNull();
      act(() => root.render(ui(true)));
      // The closed tooltip is gone at once, not left to animate out.
      expect(document.querySelector(".ui-tooltip__content")).toBeNull();
      const name = document.querySelector('[data-testid="name"]')!;
      act(() => {
        name.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
        );
      });
      expect(onOpenChange).toHaveBeenCalledWith(false);
    } finally {
      live.mockRestore();
      style.remove();
    }
  });

  // #6422: a tooltip already fading out when the dialog opened was restyled to
  // `animation-name: none`. That cancelled its exit, but Radix Presence only
  // unmounts on the end of the *current* animation, now "none", so the tooltip
  // stayed on screen for good and took every Escape (nightly 47353353809).
  it("removes a tooltip that was already fading out when the dialog opened", () => {
    const style = document.createElement("style");
    style.textContent =
      '.ui-tooltip__content[data-state="instant-open"] { animation-name: ui-fade-in; }' +
      '.ui-tooltip__content[data-state="closed"] { animation-name: ui-fade-out; }';
    document.head.appendChild(style);
    const snapshot = window.getComputedStyle.bind(window);
    const live = vi.spyOn(window, "getComputedStyle").mockImplementation(
      (el: Element) =>
        new Proxy({} as CSSStyleDeclaration, {
          get: (_target, prop) => {
            // Inline styles win, as in a browser (jsdom's snapshot ignores them here).
            if (prop === "animationName" && el instanceof HTMLElement && el.style.animationName) {
              return el.style.animationName;
            }
            return Reflect.get(snapshot(el), prop);
          },
        })
    );
    try {
      const onOpenChange = vi.fn();
      const ui = (tooltipOpen: boolean, dialogOpen: boolean) => (
        <TooltipProvider delayDuration={0}>
          <Tooltip content="Settings" open={tooltipOpen}>
            <button type="button">gear</button>
          </Tooltip>
          <Modal open={dialogOpen} onOpenChange={onOpenChange} title="Export connections">
            <input data-testid="name" />
          </Modal>
        </TooltipProvider>
      );
      act(() => root.render(ui(true, false)));
      expect(document.querySelector(".ui-tooltip__content")).not.toBeNull();
      // The tooltip closes and starts fading out (jsdom never ends the fade).
      act(() => root.render(ui(false, false)));
      expect(document.querySelector(".ui-tooltip__content")).not.toBeNull();
      // The dialog opens during the fade.
      act(() => root.render(ui(false, true)));
      expect(document.querySelector(".ui-tooltip__content")).toBeNull();
      const name = document.querySelector('[data-testid="name"]')!;
      act(() => {
        name.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
        );
      });
      expect(onOpenChange).toHaveBeenCalledWith(false);
    } finally {
      live.mockRestore();
      style.remove();
    }
  });

  it("shows a tooltip again when it next opens after a dialog closed it", () => {
    const ui = (tooltipOpen: boolean, dialogOpen: boolean) => (
      <TooltipProvider delayDuration={0}>
        <Tooltip content="Settings" open={tooltipOpen}>
          <button type="button">gear</button>
        </Tooltip>
        <Modal open={dialogOpen} onOpenChange={() => {}} title="Export connections">
          <input />
        </Modal>
      </TooltipProvider>
    );
    act(() => root.render(ui(false, false)));
    act(() => root.render(ui(false, true)));
    act(() => root.render(ui(false, false)));
    act(() => root.render(ui(true, false)));
    expect(document.querySelector(".ui-tooltip__content")).not.toBeNull();
  });

  // #10011: the dialog focuses its first control when it opens. A control with
  // a tooltip opened it on that focus, after the open-time close above had run,
  // so the tooltip was the top layer and took the first Escape (the tab colour
  // dialog's swatches, #9871).
  it("closes on one Escape when its first control carries a tooltip", () => {
    const onOpenChange = vi.fn();
    const ui = (open: boolean) => (
      <TooltipProvider delayDuration={0}>
        <Modal open={open} onOpenChange={onOpenChange} title="Tab color">
          <Tooltip content="#ef4444" side="top">
            <button type="button" aria-label="#ef4444" data-testid="swatch" />
          </Tooltip>
        </Modal>
      </TooltipProvider>
    );
    act(() => root.render(ui(false)));
    act(() => root.render(ui(true)));
    const swatch = document.querySelector('[data-testid="swatch"]')!;
    expect(document.activeElement).toBe(swatch);
    // The opening focus shows no tooltip.
    expect(document.querySelector("[role=tooltip]")).toBeNull();
    act(() => {
      swatch.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
      );
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("still shows a tooltip when the user tabs back to that control", () => {
    const ui = (
      <TooltipProvider delayDuration={0}>
        <Modal open onOpenChange={() => {}} title="Tab color">
          <Tooltip content="#ef4444" side="top">
            <button type="button" aria-label="#ef4444" data-testid="swatch" />
          </Tooltip>
          <input data-testid="hex" />
        </Modal>
      </TooltipProvider>
    );
    act(() => root.render(ui));
    const swatch = document.querySelector<HTMLElement>('[data-testid="swatch"]')!;
    act(() => document.querySelector<HTMLElement>('[data-testid="hex"]')!.focus());
    act(() => swatch.focus());
    expect(document.querySelector("[role=tooltip]")).not.toBeNull();
  });

  // #10011, as it ran in the app: the closed tab menu hands focus back to the
  // tab behind the dialog, and the dialog's focus trap pulls it back onto the
  // first control. That focus, arriving from outside the dialog, opened the
  // tooltip again. (jsdom does not replay the browser's refocus, so the focus
  // the trap causes is dispatched here as the swatch receives it.)
  it("shows no tooltip for focus arriving from outside the dialog", () => {
    const onOpenChange = vi.fn();
    act(() =>
      root.render(
        <TooltipProvider delayDuration={0}>
          <button type="button" data-testid="tab">
            tab
          </button>
          <Modal open onOpenChange={onOpenChange} title="Tab color">
            <Tooltip content="#ef4444" side="top">
              <button type="button" aria-label="#ef4444" data-testid="swatch" />
            </Tooltip>
          </Modal>
        </TooltipProvider>
      )
    );
    const swatch = document.querySelector<HTMLElement>('[data-testid="swatch"]')!;
    const tab = document.querySelector<HTMLElement>('[data-testid="tab"]')!;
    act(() => {
      swatch.dispatchEvent(new FocusEvent("focusin", { bubbles: true, relatedTarget: tab }));
    });
    expect(document.querySelector("[role=tooltip]")).toBeNull();
    act(() => {
      swatch.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
      );
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
