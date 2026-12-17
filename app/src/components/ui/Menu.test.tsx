/**
 * Shared Menu primitive (#4383): token-styled skins over Radix
 * ContextMenu / DropdownMenu. The item parts read the menu kind from the
 * enclosing content, so one item tree renders in either family.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { checkA11y } from "@/test/axe";
import {
  ContextMenuContent,
  ContextMenuRoot,
  ContextMenuTrigger,
  DropdownMenuContent,
  DropdownMenuRoot,
  DropdownMenuTrigger,
  MenuCheckboxItem,
  MenuCheckSlot,
  MenuItem,
  MenuItemIndicator,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
} from "./Menu";

let container: HTMLDivElement;
let root: Root;

const q = <T extends HTMLElement = HTMLElement>(testId: string) =>
  document.querySelector<T>(`[data-testid="${testId}"]`);

/** Always-open, non-modal dropdown hosting `children`. */
function OpenDropdown({ children }: { children: React.ReactNode }) {
  return (
    <DropdownMenuRoot open modal={false}>
      <DropdownMenuTrigger aria-label="Actions">⋯</DropdownMenuTrigger>
      <DropdownMenuContent data-testid="menu">{children}</DropdownMenuContent>
    </DropdownMenuRoot>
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

describe("ui/Menu", () => {
  it("renders the dropdown surface with the shared skin, portaled to the body", () => {
    act(() =>
      root.render(
        <OpenDropdown>
          <MenuItem data-testid="item">Rename</MenuItem>
        </OpenDropdown>
      )
    );
    const menu = q("menu")!;
    expect(menu).not.toBeNull();
    expect(menu.classList.contains("ui-menu__content")).toBe(true);
    expect(container.contains(menu)).toBe(false);
    expect(q("item")!.classList.contains("ui-menu__item")).toBe(true);
    expect(q("item")!.getAttribute("role")).toBe("menuitem");
  });

  it("appends a caller className and the wide width modifier", () => {
    act(() =>
      root.render(
        <DropdownMenuRoot open modal={false}>
          <DropdownMenuTrigger aria-label="Actions" />
          <DropdownMenuContent data-testid="menu" width="wide" className="extra">
            <MenuItem>One</MenuItem>
          </DropdownMenuContent>
        </DropdownMenuRoot>
      )
    );
    const cls = q("menu")!.classList;
    expect(cls.contains("ui-menu__content")).toBe(true);
    expect(cls.contains("ui-menu__content--wide")).toBe(true);
    expect(cls.contains("extra")).toBe(true);
  });

  it("renders a danger item with the danger modifier", () => {
    act(() =>
      root.render(
        <OpenDropdown>
          <MenuItem danger data-testid="del">
            Delete
          </MenuItem>
          <MenuItem data-testid="plain">Rename</MenuItem>
        </OpenDropdown>
      )
    );
    expect(q("del")!.classList.contains("ui-menu__item--danger")).toBe(true);
    expect(q("plain")!.classList.contains("ui-menu__item--danger")).toBe(false);
  });

  it("renders icon, label, hint and shortcut in order", () => {
    act(() =>
      root.render(
        <OpenDropdown>
          <MenuItem
            data-testid="row"
            icon={<svg data-testid="icon" />}
            hint="current"
            shortcut="⌘,"
          >
            Settings
          </MenuItem>
        </OpenDropdown>
      )
    );
    const row = q("row")!;
    expect(row.firstElementChild).toBe(q("icon"));
    expect(row.textContent).toBe("Settingscurrent⌘,");
    expect(row.querySelector(".ui-menu__hint")!.textContent).toBe("current");
    expect(row.querySelector(".ui-menu__shortcut")!.textContent).toBe("⌘,");
  });

  it("omits the shortcut and hint slots when empty", () => {
    act(() =>
      root.render(
        <OpenDropdown>
          <MenuItem data-testid="row" shortcut={null} hint="">
            Settings
          </MenuItem>
        </OpenDropdown>
      )
    );
    expect(q("row")!.querySelector(".ui-menu__shortcut")).toBeNull();
    expect(q("row")!.querySelector(".ui-menu__hint")).toBeNull();
  });

  it("stacks a muted description line under the label (#5840)", () => {
    act(() =>
      root.render(
        <OpenDropdown>
          <MenuItem data-testid="row" description="Freezes the numbers">
            Pause
          </MenuItem>
          <MenuItem data-testid="plain">Stop</MenuItem>
        </OpenDropdown>
      )
    );
    const row = q("row")!;
    expect(row.querySelector(".ui-menu__title")!.textContent).toBe("Pause");
    expect(row.querySelector(".ui-menu__description")!.textContent).toBe("Freezes the numbers");
    expect(q("plain")!.querySelector(".ui-menu__text")).toBeNull();
    expect(q("plain")!.textContent).toBe("Stop");
  });

  it("renders a skinned separator and label", () => {
    act(() =>
      root.render(
        <OpenDropdown>
          <MenuLabel data-testid="label">Section</MenuLabel>
          <MenuItem>One</MenuItem>
          <MenuSeparator data-testid="sep" />
          <MenuItem>Two</MenuItem>
        </OpenDropdown>
      )
    );
    const sep = q("sep")!;
    expect(sep.classList.contains("ui-menu__separator")).toBe(true);
    expect(sep.getAttribute("role")).toBe("separator");
    expect(q("label")!.classList.contains("ui-menu__label")).toBe(true);
  });

  it("fires onSelect for an item", () => {
    const onSelect = vi.fn();
    act(() =>
      root.render(
        <OpenDropdown>
          <MenuItem data-testid="row" onSelect={onSelect}>
            Rename
          </MenuItem>
        </OpenDropdown>
      )
    );
    act(() => q("row")!.click());
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("draws a ticked check box on a checked on/off row (#8044)", () => {
    act(() =>
      root.render(
        <OpenDropdown>
          <MenuCheckboxItem checked data-testid="check">
            Wrap
          </MenuCheckboxItem>
        </OpenDropdown>
      )
    );
    const row = q("check")!;
    expect(row.getAttribute("role")).toBe("menuitemcheckbox");
    expect(row.getAttribute("aria-checked")).toBe("true");
    const box = row.querySelector(".ui-menu__check")!;
    expect(box.getAttribute("data-menu-check")).toBe("checked");
    expect(box.classList.contains("ui-menu__check--on")).toBe(true);
    expect(box.getAttribute("aria-hidden")).toBe("true");
    expect(box.querySelector(".lucide-square-check")).not.toBeNull();
  });

  it("draws an empty check box on an unchecked on/off row, before its icon (#8044)", () => {
    act(() =>
      root.render(
        <OpenDropdown>
          <MenuCheckboxItem checked={false} icon={<span data-testid="glyph" />} data-testid="check">
            Wrap
          </MenuCheckboxItem>
        </OpenDropdown>
      )
    );
    const row = q("check")!;
    expect(row.getAttribute("aria-checked")).toBe("false");
    const box = row.querySelector(".ui-menu__check")!;
    expect(box.getAttribute("data-menu-check")).toBe("unchecked");
    expect(box.classList.contains("ui-menu__check--on")).toBe(false);
    expect(box.querySelector(".lucide-square")).not.toBeNull();
    // The box leads the row, then the icon, then the label.
    expect(row.firstElementChild).toBe(box);
    expect(box.nextElementSibling).toBe(q("glyph"));
  });

  it("draws the same check box in a context menu", () => {
    act(() =>
      root.render(
        <ContextMenuRoot>
          <ContextMenuTrigger data-testid="area">area</ContextMenuTrigger>
          <ContextMenuContent>
            <MenuCheckboxItem checked data-testid="check">
              Wrap
            </MenuCheckboxItem>
          </ContextMenuContent>
        </ContextMenuRoot>
      )
    );
    act(() => {
      q("area")!.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, clientX: 10, clientY: 10 })
      );
    });
    const row = q("check")!;
    expect(row.getAttribute("role")).toBe("menuitemcheckbox");
    expect(row.querySelector(".ui-menu__check")?.getAttribute("data-menu-check")).toBe("checked");
  });

  it.each(["Enter", " "])("toggles an on/off row with %j from the keyboard", (key) => {
    const onCheckedChange = vi.fn();
    act(() =>
      root.render(
        <OpenDropdown>
          <MenuCheckboxItem checked={false} onCheckedChange={onCheckedChange} data-testid="check">
            Wrap
          </MenuCheckboxItem>
        </OpenDropdown>
      )
    );
    const row = q("check")!;
    act(() => row.focus());
    act(() => {
      row.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    });
    expect(onCheckedChange).toHaveBeenCalledWith(true);
  });

  it("ticks only the chosen radio row, and draws no check box there", () => {
    act(() =>
      root.render(
        <OpenDropdown>
          <MenuRadioGroup value="b">
            <MenuRadioItem value="a" data-testid="a">
              <MenuItemIndicator data-testid="tick-a">✓</MenuItemIndicator>A
            </MenuRadioItem>
            <MenuRadioItem value="b" data-testid="b">
              <MenuItemIndicator data-testid="tick-b">✓</MenuItemIndicator>B
            </MenuRadioItem>
          </MenuRadioGroup>
        </OpenDropdown>
      )
    );
    expect(q("b")!.getAttribute("aria-checked")).toBe("true");
    expect(q("tick-b")!.classList.contains("ui-menu__indicator")).toBe(true);
    expect(q("tick-a")).toBeNull();
    expect(document.querySelector(".ui-menu__check")).toBeNull();
  });

  it("gives a command row the check box's empty column (MenuCheckSlot)", () => {
    act(() =>
      root.render(
        <OpenDropdown>
          <MenuItem icon={<MenuCheckSlot />} data-testid="cmd">
            Run
          </MenuItem>
        </OpenDropdown>
      )
    );
    const slot = q("cmd")!.querySelector(".ui-menu__check")!;
    expect(slot.getAttribute("aria-hidden")).toBe("true");
    expect(slot.childElementCount).toBe(0);
  });

  it("renders a submenu trigger with the sub-trigger skin and chevron", () => {
    act(() =>
      root.render(
        <OpenDropdown>
          <MenuSub>
            <MenuSubTrigger data-testid="sub">Move to</MenuSubTrigger>
            <MenuSubContent>
              <MenuItem>Window 2</MenuItem>
            </MenuSubContent>
          </MenuSub>
        </OpenDropdown>
      )
    );
    const sub = q("sub")!;
    expect(sub.classList.contains("ui-menu__item")).toBe(true);
    expect(sub.classList.contains("ui-menu__sub-trigger")).toBe(true);
    expect(sub.querySelector(".ui-menu__sub-arrow")).not.toBeNull();
  });

  it("renders the same parts inside a context menu", () => {
    act(() =>
      root.render(
        <ContextMenuRoot>
          <ContextMenuTrigger asChild>
            <div data-testid="area">area</div>
          </ContextMenuTrigger>
          <ContextMenuContent data-testid="ctx">
            <MenuItem danger data-testid="ctx-del">
              Delete
            </MenuItem>
            <MenuSeparator />
          </ContextMenuContent>
        </ContextMenuRoot>
      )
    );
    act(() => {
      q("area")!.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 })
      );
    });
    expect(q("ctx")!.classList.contains("ui-menu__content")).toBe(true);
    expect(q("ctx-del")!.classList.contains("ui-menu__item--danger")).toBe(true);
  });

  describe("context menu opened by a right-press (#4915)", () => {
    /**
     * macOS (and GTK) fire `contextmenu` on the right button's *press*, so the
     * release of that same press lands while the menu is already open. Radix
     * treats a pointerup on an item without a pointerdown on it as a
     * press-drag-release selection — on a terminal that silently picked the
     * first item, Paste, so right-click looked like it pasted.
     */
    function renderContextMenu(onPaste: () => void, onCopy: () => void) {
      act(() =>
        root.render(
          <ContextMenuRoot>
            <ContextMenuTrigger asChild>
              <div data-testid="area">area</div>
            </ContextMenuTrigger>
            <ContextMenuContent data-testid="ctx">
              <MenuItem data-testid="paste" onSelect={onPaste}>
                Paste
              </MenuItem>
              <MenuItem data-testid="copy" onSelect={onCopy}>
                Copy all
              </MenuItem>
            </ContextMenuContent>
          </ContextMenuRoot>
        )
      );
      act(() => {
        q("area")!.dispatchEvent(
          new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 2 })
        );
        q("area")!.dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            button: 2,
            clientX: 5,
            clientY: 5,
          })
        );
      });
    }

    const pointer = (type: string, el: HTMLElement, button = 0) =>
      act(() => {
        el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button }));
      });

    it("does not select an item when the opening press is released over it", () => {
      const onPaste = vi.fn();
      renderContextMenu(onPaste, vi.fn());
      expect(q("ctx")).not.toBeNull();

      pointer("pointerup", q("paste")!, 2);

      expect(onPaste).not.toHaveBeenCalled();
      expect(q("ctx")).not.toBeNull();
    });

    it("still selects an item on a real click after the opening release", () => {
      const onCopy = vi.fn();
      renderContextMenu(vi.fn(), onCopy);
      pointer("pointerup", q("paste")!, 2);

      pointer("pointerdown", q("copy")!);
      pointer("pointerup", q("copy")!);
      act(() => q("copy")!.click());

      expect(onCopy).toHaveBeenCalledTimes(1);
    });
  });

  it("throws a clear error when a part is used outside a menu content", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => act(() => root.render(<MenuItem>orphan</MenuItem>))).toThrow(
      /inside a ContextMenuContent or DropdownMenuContent/
    );
    err.mockRestore();
  });

  it("has no a11y violations when open", async () => {
    act(() =>
      root.render(
        <OpenDropdown>
          <MenuLabel>Edit</MenuLabel>
          <MenuItem icon={<svg aria-hidden="true" />} shortcut="⌘R">
            Rename
          </MenuItem>
          <MenuSeparator />
          <MenuItem danger>Delete</MenuItem>
        </OpenDropdown>
      )
    );
    expect(await checkA11y()).toHaveNoViolations();
  });
});
