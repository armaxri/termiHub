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
});
