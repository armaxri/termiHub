/**
 * #10004: one Escape closes a menu inside a dialog, even right after the
 * layer stack changed.
 *
 * Radix's dismissable layer decided "am I the top layer?" from the index it
 * computed on its last render. A layer added or removed (a tooltip leaving as
 * the menu opens, the menu itself mounting) only updated that index on a
 * later, non-urgent re-render. An Escape in between found no top layer, or
 * took the dialog under the menu for the top one, and the menu stayed open.
 * The patched layer (patches/@radix-ui__react-dismissable-layer@1.1.11.patch)
 * reads the live stack instead.
 *
 * The tests leave React's act environment, so the non-urgent re-render stays
 * pending when the Escape comes, as it does in a browser between two tasks.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import * as RadixTooltip from "@radix-ui/react-tooltip";
import { flushMacrotask } from "@/test/flushAsync";
import { Modal, useModalPortalContainer } from "./Modal";
import { DropdownMenuContent, DropdownMenuRoot, DropdownMenuTrigger, MenuItem } from "./Menu";

let container: HTMLDivElement;
let root: Root;
const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  env.IS_REACT_ACT_ENVIRONMENT = true;
  act(() => root.unmount());
  container.remove();
});

/** A row's "…" menu, portaled into the dialog as the open-connections rows do. */
function RowMenu() {
  const portal = useModalPortalContainer();
  return (
    <DropdownMenuRoot>
      <DropdownMenuTrigger asChild>
        <button type="button" data-testid="more">
          …
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent container={portal} data-testid="menu">
        <MenuItem>Open</MenuItem>
      </DropdownMenuContent>
    </DropdownMenuRoot>
  );
}

/** A tooltip held open (outside or inside the dialog) and the dialog with the row menu. */
function Shell({
  tip,
  tipInside = false,
  onOpenChange,
}: {
  tip: boolean;
  tipInside?: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const tooltip = tip ? (
    <RadixTooltip.Root open>
      <RadixTooltip.Trigger>Name</RadixTooltip.Trigger>
      <RadixTooltip.Portal>
        <RadixTooltip.Content data-testid="tip">Shop health</RadixTooltip.Content>
      </RadixTooltip.Portal>
    </RadixTooltip.Root>
  ) : null;
  return (
    <RadixTooltip.Provider>
      {!tipInside && tooltip}
      <Modal open onOpenChange={onOpenChange} title="Open connections">
        <RowMenu />
        {tipInside && tooltip}
      </Modal>
    </RadixTooltip.Provider>
  );
}

function openMenu(): void {
  act(() => {
    q("more")!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
    );
  });
  expect(q("menu")).not.toBeNull();
  expect(q("menu")!.contains(document.activeElement)).toBe(true);
}

/** Press Escape on the focused element while React's follow-up render is still pending. */
async function escapeNow(): Promise<void> {
  (document.activeElement ?? document).dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
  );
  await flushMacrotask();
}

describe("ui/Menu: Escape right after the layer stack changed (#10004)", () => {
  it("closes the menu when a tooltip inside the dialog has just left", async () => {
    const onOpenChange = vi.fn();
    act(() => root.render(<Shell tip tipInside onOpenChange={onOpenChange} />));
    openMenu();

    env.IS_REACT_ACT_ENVIRONMENT = false;
    flushSync(() => root.render(<Shell tip={false} onOpenChange={onOpenChange} />));
    expect(q("tip")).toBeNull();
    await escapeNow();

    expect(q("menu")).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("closes the menu, not the dialog, when a tooltip under the dialog has just left", async () => {
    const onOpenChange = vi.fn();
    act(() => root.render(<Shell tip onOpenChange={onOpenChange} />));
    openMenu();

    env.IS_REACT_ACT_ENVIRONMENT = false;
    flushSync(() => root.render(<Shell tip={false} onOpenChange={onOpenChange} />));
    await escapeNow();

    expect(q("menu")).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});
