/**
 * A row's tooltip never shows over the row's own menu (#8523): opening the
 * row's right-click menu with the pointer still on its name closes the name's
 * tooltip, and it stays closed while the menu is open. Every tree list
 * (Connections, Remote agents, Services, …) uses this one row.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { withTooltip } from "@/test/tooltip";
import { MenuItem } from "@/components/ui/Menu";
import { TreeListRow } from "./TreeListRow";

let container: HTMLDivElement;
let root: Root;

const tooltip = () => document.querySelector('[role="tooltip"]');
const menu = () => document.querySelector('[role="menu"]');
const nameTip = () => container.querySelector<HTMLElement>(".connection-tree__label-tip")!;
const row = () => container.querySelector<HTMLElement>('[data-testid="row"]')!;

/** Rest the pointer on the name: the tooltip opens (Radix opens on focusin in jsdom). */
function hoverName(): void {
  act(() => {
    nameTip().dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  });
}

function rightClickRow(): void {
  act(() => {
    row().dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })
    );
  });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root.render(
      withTooltip(
        <div role="tree" aria-label="List">
          <TreeListRow
            menu={<MenuItem>Rename</MenuItem>}
            name="Raspberry Pi in the lab"
            icon={null}
            details={["Connected", "ops@agent-lab.example.com:22"]}
            indentPx={0}
            testId="row"
            moreTestId="more"
          />
        </div>
      )
    )
  );
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("TreeListRow — no tooltip over the row's menu (#8523)", () => {
  it("closes the name's tooltip when the row's right-click menu opens", async () => {
    hoverName();
    expect(tooltip()?.textContent).toContain("Connected");

    rightClickRow();
    expect(menu()).not.toBeNull();
    // The close lands from a DOM observer: let it run.
    await act(async () => {
      await Promise.resolve();
    });
    expect(tooltip()).toBeNull();
  });

  it("does not reopen the name's tooltip while the menu is open", async () => {
    rightClickRow();
    expect(menu()).not.toBeNull();

    hoverName();
    await act(async () => {
      await Promise.resolve();
    });
    expect(tooltip()).toBeNull();
  });
});
