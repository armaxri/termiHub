/**
 * The bulk row menu of a foldered list (#9685): its run items first (#9818),
 * then "Move N to folder" and "Delete N …", with a separator only between
 * groups that are there.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RowMenu } from "@/components/ui/RowMenu";
import { TooltipProvider } from "@/components/ui/Tooltip";
import { closeMenus, openMenuEntries } from "@/test/rowMenuContract";
import { BulkRowMenuItems, type BulkRowMenuItemsProps } from "./BulkRowMenuItems";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  closeMenus();
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

function open(props: Partial<BulkRowMenuItemsProps> = {}): string[] {
  const items = (
    <BulkRowMenuItems count={2} nouns="tunnels" onDelete={vi.fn()} testIdPrefix="bulk" {...props} />
  );
  act(() =>
    root.render(
      <TooltipProvider>
        <RowMenu items={items} label="More" buttonTestId="more">
          {(more) => (
            <div data-testid="row">
              Row
              {more}
            </div>
          )}
        </RowMenu>
      </TooltipProvider>
    )
  );
  const button = document.querySelector<HTMLElement>('[data-testid="more"]')!;
  act(() => {
    button.dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 })
    );
  });
  return openMenuEntries().map((entry) => entry.replace(/Delete$/, "").trim());
}

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

describe("BulkRowMenuItems", () => {
  it("has no separator above Delete when Delete is all it holds (#9818)", () => {
    expect(open()).toEqual(["Delete 2 tunnels…"]);
  });

  it("puts a separator above Delete after Move to folder", () => {
    expect(
      open({
        folderTargets: [{ id: "f", label: "F" }],
        onMoveToFolder: vi.fn(),
      })
    ).toEqual(["Move 2 to folder", "---", "Delete 2 tunnels…"]);
  });

  it("lists its run items first, then a line, then Move and Delete (#9818)", () => {
    const start = vi.fn();
    const entries = open({
      runItems: [
        { id: "start", label: "Start 2", icon: null, onSelect: start },
        {
          id: "stop",
          label: "Stop 0",
          icon: null,
          onSelect: vi.fn(),
          disabledReason: "None of them runs",
        },
      ],
      folderTargets: [{ id: "f", label: "F" }],
      onMoveToFolder: vi.fn(),
    });
    expect(entries[0]).toBe("Start 2");
    expect(entries[1]).toContain("Stop 0");
    expect(entries.slice(2)).toEqual(["---", "Move 2 to folder", "---", "Delete 2 tunnels…"]);
    expect(q("bulk-start")).not.toBeNull();
    // An item that does not apply stays reachable and says why (#9023).
    expect(q("bulk-stop")!.getAttribute("aria-disabled")).toBe("true");
    act(() => q("bulk-start")!.click());
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("shows an off item's reason under its label, for mouse users too (#9969)", () => {
    open({
      runItems: [
        {
          id: "start",
          label: "Start",
          icon: null,
          onSelect: vi.fn(),
          disabledReason: "All of them need setting up again",
        },
        { id: "stop", label: "Stop 2", icon: null, onSelect: vi.fn() },
      ],
    });
    const off = q("bulk-start")!.querySelector(".ui-menu__description");
    expect(off!.textContent).toBe("All of them need setting up again");
    // Read once, as its description, not twice.
    expect(q("bulk-start")!.textContent).toContain("Start");
    expect(q("bulk-stop")!.querySelector(".ui-menu__description")).toBeNull();
  });

  it("puts a line between its run items and Delete without folders", () => {
    const entries = open({
      runItems: [{ id: "start", label: "Start 2", icon: null, onSelect: vi.fn() }],
    });
    expect(entries).toEqual(["Start 2", "---", "Delete 2 tunnels…"]);
  });
});
