/**
 * #6711: Escape closes a menu even while a tooltip opened before it is still
 * mounted.
 *
 * Focus return (#6593) can focus an activity-bar item, whose tooltip opens on
 * focus. Opening a tree row's menu from the keyboard right after moves focus
 * away, so the tooltip starts its exit, but it is still mounted when Escape
 * comes. Radix Tooltip and Radix Menu each brought their own copy of
 * `@radix-ui/react-dismissable-layer`, so each kept its own layer stack: the
 * tooltip, alone in its stack, counted as the top layer, took the Escape and
 * marked it handled, and the menu, top of the other stack, then ignored it.
 * With one shared stack the menu, opened last, is the top layer and closes.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import {
  ContextMenuContent,
  ContextMenuRoot,
  ContextMenuTrigger,
  DropdownMenuContent,
  DropdownMenuRoot,
  DropdownMenuTrigger,
  MenuItem,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
} from "./Menu";
import { Tooltip, TooltipProvider } from "./Tooltip";

let container: HTMLDivElement;
let root: Root;

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

function pressEscape(target: EventTarget): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key: "Escape",
    code: "Escape",
    bubbles: true,
    cancelable: true,
  });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

/** A button whose tooltip is held open, and a row with a context menu. */
function Shell() {
  return (
    <TooltipProvider>
      <Tooltip content="Connections" open data-testid="tip">
        <button type="button">Connections</button>
      </Tooltip>
      <ContextMenuRoot>
        <ContextMenuTrigger asChild>
          <button type="button" data-testid="row">
            Row
          </button>
        </ContextMenuTrigger>
        <ContextMenuContent data-testid="menu">
          <MenuItem data-testid="item">Rename</MenuItem>
        </ContextMenuContent>
      </ContextMenuRoot>
    </TooltipProvider>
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

describe("ui/Menu: Escape over a tooltip (#6711)", () => {
  it("closes a menu opened after a tooltip, not only the tooltip", () => {
    act(() => root.render(<Shell />));
    expect(q("tip")).not.toBeNull();

    act(() => {
      q("row")!.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })
      );
    });
    expect(q("menu")).not.toBeNull();

    // The bridge aims a bare Escape at the focused element, as a key does.
    pressEscape(document.activeElement ?? document);

    expect(q("menu")).toBeNull();
  });

  it("drops a trigger's own tooltip while its menu is open, so Escape closes the menu", () => {
    // A "…" toolbar button wraps its menu trigger in a tooltip. Its tooltip,
    // shown on hover or focus, stayed open over the menu the button opened,
    // as the top layer, and took the first Escape.
    act(() =>
      root.render(
        <TooltipProvider delayDuration={0}>
          <DropdownMenuRoot modal={false}>
            <Tooltip content="More" data-testid="tip">
              <DropdownMenuTrigger asChild>
                <button type="button" data-testid="trigger">
                  …
                </button>
              </DropdownMenuTrigger>
            </Tooltip>
            <DropdownMenuContent data-testid="menu">
              <MenuItem>Rename</MenuItem>
            </DropdownMenuContent>
          </DropdownMenuRoot>
        </TooltipProvider>
      )
    );
    act(() => q("trigger")!.focus());
    expect(q("tip")).not.toBeNull();

    act(() => {
      q("trigger")!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
      );
    });
    expect(q("menu")).not.toBeNull();
    expect(q("tip")).toBeNull();

    // Focus coming back to the trigger does not reopen it over the menu.
    act(() => q("trigger")!.focus());
    expect(q("tip")).toBeNull();

    pressEscape(document.activeElement ?? document);
    expect(q("menu")).toBeNull();
  });

  /** A row's name with its tooltip, and the row's "…" menu (#8114, run 50632833197). */
  function RowShell() {
    return (
      <TooltipProvider delayDuration={0}>
        <Tooltip content="Shop database" data-testid="name-tip">
          <button type="button" data-testid="name">
            Shop database
          </button>
        </Tooltip>
        <DropdownMenuRoot>
          <DropdownMenuTrigger asChild>
            <button type="button" data-testid="more">
              …
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent data-testid="menu">
            <MenuItem>Edit connection</MenuItem>
          </DropdownMenuContent>
        </DropdownMenuRoot>
      </TooltipProvider>
    );
  }

  function openMore(): void {
    act(() => {
      q("more")!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
      );
    });
  }

  it("closes another trigger's tooltip as a menu opens, so Escape closes the menu", () => {
    act(() => root.render(<RowShell />));
    act(() => q("name")!.focus());
    expect(q("name-tip")).not.toBeNull();

    openMore();
    expect(q("menu")).not.toBeNull();
    expect(q("name-tip")).toBeNull();

    pressEscape(document.activeElement ?? document);
    expect(q("menu")).toBeNull();
  });

  it("opens no tooltip outside an open menu, so Escape closes the menu", () => {
    // A row name's tooltip whose open landed after the row's menu opened (a
    // slow frame) became the top layer and took the Escape: the menu stayed.
    act(() => root.render(<RowShell />));
    openMore();
    expect(q("menu")).not.toBeNull();

    act(() => q("name")!.focus());
    expect(q("name-tip")).toBeNull();

    pressEscape(document.activeElement ?? document);
    expect(q("menu")).toBeNull();
  });
});

describe("ui/Menu: a tooltip inside an open sub-menu (#9874)", () => {
  it("opens on a sub-menu row, though the parent menu does not contain it", () => {
    act(() =>
      root.render(
        <TooltipProvider delayDuration={0}>
          <DropdownMenuRoot open>
            <DropdownMenuTrigger asChild>
              <button type="button">More</button>
            </DropdownMenuTrigger>
            <DropdownMenuContent data-testid="menu">
              <MenuSub open>
                <MenuSubTrigger>Bookmarks</MenuSubTrigger>
                <MenuSubContent data-testid="sub">
                  <Tooltip content="/srv/app" data-testid="sub-tip">
                    <MenuItem data-testid="sub-item">app</MenuItem>
                  </Tooltip>
                </MenuSubContent>
              </MenuSub>
            </DropdownMenuContent>
          </DropdownMenuRoot>
        </TooltipProvider>
      )
    );
    const item = q("sub-item")!;
    expect(q("menu")!.contains(item)).toBe(false);
    act(() => {
      item.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    });
    expect(q("sub-tip")?.textContent).toContain("/srv/app");
  });
});
