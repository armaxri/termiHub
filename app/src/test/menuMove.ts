import { act } from "react";
import { flushAsync } from "./flushAsync";

/** Dispatch a keydown on `el`, inside `act`. */
function key(el: Element, init: KeyboardEventInit): void {
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
  });
}

/** The element with this test id inside an open menu, or an error. */
function menuItem(testId: string): HTMLElement {
  const el = document.querySelector<HTMLElement>(`[role="menu"] [data-testid="${testId}"]`);
  if (!el) throw new Error(`no open menu item ${testId}`);
  return el;
}

/**
 * Move a row into a folder from its row menu with the keyboard (#10020), as a
 * user does: focus the row, Shift+F10 opens its menu, ArrowRight on "Move to
 * folder" opens the submenu, Enter on the folder moves it. Waits for the move
 * to settle.
 *
 * @param row - The row (its tree item / option) to open the menu on.
 * @param submenuTestId - The Move to folder trigger's test id (`testIdPrefix`).
 * @param folderId - The target folder's id (its item is `<prefix>-<id>`).
 */
export async function moveToFolderByKeys(
  row: HTMLElement,
  submenuTestId: string,
  folderId: string
): Promise<void> {
  act(() => row.focus());
  key(row, { key: "F10", shiftKey: true });
  const trigger = menuItem(submenuTestId);
  act(() => trigger.focus());
  key(trigger, { key: "ArrowRight" });
  const target = menuItem(`${submenuTestId}-${folderId}`);
  act(() => target.focus());
  key(target, { key: "Enter" });
  await flushAsync();
  await flushAsync();
}
