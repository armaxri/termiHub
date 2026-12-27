/**
 * #9627: a terminal that becomes visible while a menu holds focus must leave
 * the focus there. On the Windows nightly the gear menu's "Move all tabs to
 * window ▸" submenu, opened in a window a group move had just created, closed
 * again the moment that window's terminals finished mounting and one took the
 * focus: Radix closes a submenu whose focus leaves it.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import {
  DropdownMenuContent,
  DropdownMenuRoot,
  DropdownMenuTrigger,
  MenuItem,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
} from "@/components/ui/Menu";
import { isFocusInOpenMenu } from "./focusGuard";

let container: HTMLDivElement;
let root: Root;

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

/** The gear menu's shape: an open dropdown with a "Move all tabs to window ▸" submenu. */
function GearMenu() {
  return (
    <>
      <button type="button" data-testid="terminal">
        terminal
      </button>
      <DropdownMenuRoot open modal={false}>
        <DropdownMenuTrigger aria-label="Settings">gear</DropdownMenuTrigger>
        <DropdownMenuContent data-testid="menu">
          <MenuItem data-testid="item">Open settings</MenuItem>
          <MenuSub>
            <MenuSubTrigger data-testid="move-all">Move all tabs to window</MenuSubTrigger>
            <MenuSubContent data-testid="move-all-submenu">
              <MenuItem data-testid="move-all-main">Main window</MenuItem>
            </MenuSubContent>
          </MenuSub>
        </DropdownMenuContent>
      </DropdownMenuRoot>
    </>
  );
}

/** Open the submenu the way a click does (Radix opens a sub trigger on click). */
function openSubmenu(): void {
  act(() => {
    q("move-all")!.click();
  });
  expect(q("move-all-submenu")).not.toBeNull();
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

describe("isFocusInOpenMenu (#9627)", () => {
  it("is false while nothing or a plain control holds focus", () => {
    act(() => root.render(<GearMenu />));
    (document.activeElement as HTMLElement | null)?.blur();
    expect(isFocusInOpenMenu()).toBe(false);
    act(() => q("terminal")!.focus());
    expect(isFocusInOpenMenu()).toBe(false);
  });

  it("is true while a row of an open menu holds focus", () => {
    act(() => root.render(<GearMenu />));
    act(() => q("item")!.focus());
    expect(isFocusInOpenMenu()).toBe(true);
  });

  it("is true on an open submenu's trigger", () => {
    act(() => root.render(<GearMenu />));
    openSubmenu();
    expect(document.activeElement).toBe(q("move-all"));
    expect(isFocusInOpenMenu()).toBe(true);
  });

  it("is false inside a menu that is closing", () => {
    const closing = document.createElement("div");
    closing.setAttribute("data-radix-menu-content", "");
    closing.setAttribute("data-state", "closed");
    const row = document.createElement("button");
    closing.appendChild(row);
    container.appendChild(closing);
    row.focus();
    expect(isFocusInOpenMenu()).toBe(false);
  });

  it("guards the submenu: focus taken from it closes the submenu", () => {
    // Why a terminal must not take the focus from an open menu.
    act(() => root.render(<GearMenu />));
    openSubmenu();
    act(() => q("terminal")!.focus());
    expect(q("move-all-submenu")).toBeNull();
  });
});
