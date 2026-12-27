import { act } from "react";
import { flushAsync } from "./flushAsync";

/**
 * Helpers for an Open connections monitor row's shared "…" menu (#9353): open
 * it, open its `Refresh: 2 s ▸` submenu, and find an item in the open menu.
 */

/** Open the "…" menu of the row whose button has the test id `testId`. */
export async function openRowMenuByTestId(testId: string): Promise<HTMLElement> {
  const button = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  if (!button) throw new Error(`no row-menu button ${testId}`);
  act(() => {
    button.dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 })
    );
  });
  await flushAsync();
  return button;
}

/** Open a system monitor row's "…" menu. */
export function openMonitorRowMenu(key: string): Promise<HTMLElement> {
  return openRowMenuByTestId(`monitor-more-${key}`);
}

/** Open the refresh submenu of a system monitor row's open "…" menu. */
export async function openMonitorRefreshSubmenu(key: string): Promise<void> {
  const trigger = document.querySelector<HTMLElement>(`[data-testid="monitor-interval-${key}"]`);
  if (!trigger) throw new Error(`no refresh submenu row for ${key}`);
  act(() => {
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  });
  await flushAsync();
}

/** The open menu's item with this test id, if any. */
export function openMenuItem(testId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[role="menu"] [data-testid="${testId}"]`);
}

/** Choose the open menu's item with this test id. */
export async function chooseOpenMenuItem(testId: string): Promise<void> {
  const item = openMenuItem(testId);
  if (!item) throw new Error(`no open menu item ${testId}`);
  await act(async () => {
    item.click();
  });
  await flushAsync();
}
