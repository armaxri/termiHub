/**
 * Radix layers share one stack (#6219): a tooltip that still shows when a
 * dialog opens sits below the dialog, so Escape closes the dialog.
 *
 * Radix keeps its stack of dismissable layers in module state. With two copies
 * of `@radix-ui/react-dismissable-layer` installed, a tooltip and a dialog sit
 * in separate stacks: each thinks it is the top layer, the tooltip's handler
 * runs first and marks the Escape handled, and the dialog stays open.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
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

describe("Modal among other Radix layers", () => {
  it("closes on Escape while a tooltip opened before it still shows", () => {
    const onOpenChange = vi.fn();
    const ui = (open: boolean) => (
      <TooltipProvider delayDuration={0}>
        <Tooltip content="More actions" open>
          <button type="button">…</button>
        </Tooltip>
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
