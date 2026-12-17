import { act } from "react";
import { expect } from "vitest";

/**
 * Test helpers for the one row menu (#7908): every saved-item row opens the
 * same menu by right-click, by its "…" button and by Shift+F10.
 */

/** The open menu's entries in order: item texts, and "---" for a separator. */
export function openMenuEntries(): string[] {
  const menus = document.querySelectorAll<HTMLElement>('[role="menu"]');
  const menu = menus[menus.length - 1];
  if (!menu) return [];
  return Array.from(
    menu.querySelectorAll<HTMLElement>('[role="menuitem"], [role="separator"]')
  ).map((el) => (el.getAttribute("role") === "separator" ? "---" : (el.textContent ?? "").trim()));
}

/** Dispatch a keydown on `el`. */
export function keyDown(el: Element, key: string, init: KeyboardEventInit = {}): void {
  act(() => {
    el.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init })
    );
  });
}

/** Close every open menu. */
export function closeMenus(): void {
  for (let i = 0; i < 3; i++) {
    const menu = document.querySelector<HTMLElement>('[role="menu"]');
    if (!menu) return;
    keyDown(menu, "Escape");
  }
}

/**
 * The row's "…" button: inside the row, or beside the row button in its row
 * wrapper (a tree row's button cannot hold another, #7966).
 */
export function moreButtonOf(row: Element): HTMLElement {
  const button =
    row.querySelector<HTMLElement>("[data-row-menu-button]") ??
    row.closest(".ui-row-reveal")?.querySelector<HTMLElement>("[data-row-menu-button]");
  if (!button) throw new Error("the row has no row-menu … button");
  return button;
}

/** Open the row's right-click menu. */
export function rightClick(row: Element): void {
  act(() => {
    row.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })
    );
  });
}

/** Open the row's menu by right-click and return its entries. */
export function entriesByRightClick(row: Element): string[] {
  rightClick(row);
  const entries = openMenuEntries();
  closeMenus();
  return entries;
}

/** Open the row's "…" menu. */
export function openMoreMenu(row: Element): void {
  const button = moreButtonOf(row);
  act(() => {
    button.dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 })
    );
  });
}

/** Open the row's menu by its "…" button and return its entries. */
export function entriesByMoreButton(row: Element): string[] {
  openMoreMenu(row);
  const entries = openMenuEntries();
  closeMenus();
  return entries;
}

/** Focus the row and press a key on it. */
export function pressOnRow(row: HTMLElement, key: string, init: KeyboardEventInit = {}): void {
  act(() => {
    row.focus();
  });
  keyDown(row, key, init);
}

/** Open the row's menu with Shift+F10 and return its entries. */
export function entriesByShiftF10(row: HTMLElement): string[] {
  pressOnRow(row, "F10", { shiftKey: true });
  const entries = openMenuEntries();
  closeMenus();
  return entries;
}

/** Choose the open menu's item with this test id. */
export function chooseMenuItem(testId: string): void {
  const item = document.querySelector<HTMLElement>(`[role="menu"] [data-testid="${testId}"]`);
  if (!item) throw new Error(`no open menu item ${testId}`);
  act(() => {
    item.click();
  });
}

/** Set a React-controlled field's value, as typing does. */
export function typeIn(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** The inline rename field, when a row shows one. */
export function renameField(): HTMLInputElement | null {
  return document.querySelector<HTMLInputElement>("[data-inline-rename] input");
}

/**
 * Assert the row's three ways into its menu show the same entries, and that
 * a delete, where there is one, is last, after a separator. Returns them.
 */
export function expectOneRowMenu(row: HTMLElement): string[] {
  const byRightClick = entriesByRightClick(row);
  expect(byRightClick.length, "right-click opens a menu").toBeGreaterThan(0);
  expect(entriesByMoreButton(row), "… shows the right-click items").toEqual(byRightClick);
  expect(entriesByShiftF10(row), "Shift+F10 shows the right-click items").toEqual(byRightClick);
  // The delete item, in each list's words (#7967): an uninstall, a removal.
  const del = byRightClick.findIndex((e) => /^(Delete|Uninstall|Remove from history)/.test(e));
  if (del >= 0) {
    expect(del, "Delete… is last").toBe(byRightClick.length - 1);
    expect(byRightClick[del - 1], "a separator comes before Delete…").toBe("---");
  }
  return byRightClick;
}
