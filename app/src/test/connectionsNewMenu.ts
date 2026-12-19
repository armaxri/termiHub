/**
 * Test helper for the Connections toolbar's menus: "New ▾" (#5848; New
 * connection and New folder) and the one "…" (the tree tools and "Import or
 * export…", #8178). Their entries only render while the menu is open (Radix
 * portals them into `document.body`).
 */
import { act } from "react";

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/** Open a toolbar menu by its trigger's and content's test ids (no-op when open). */
async function openToolbarMenu(triggerId: string, contentId: string): Promise<void> {
  const menu = `[data-testid="${contentId}"]`;
  if (document.querySelector(menu)) return;
  const trigger = document.querySelector<HTMLButtonElement>(`[data-testid="${triggerId}"]`);
  if (!trigger) throw new Error(`no "${triggerId}" menu trigger in the Connections toolbar`);
  await act(async () => {
    trigger.focus();
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true })
    );
  });
  for (let i = 0; i < 20 && !document.querySelector(menu); i++) {
    await act(async () => {
      await Promise.resolve();
      await nextFrame();
    });
  }
}

/** Open the Connections toolbar's "New ▾" menu (no-op when it is already open). */
export function openConnectionsNewMenu(): Promise<void> {
  return openToolbarMenu("connection-list-new-menu", "connection-list-new-menu-content");
}

/** Open the Connections toolbar's one "…" menu (no-op when it is already open). */
export function openConnectionsMoreMenu(): Promise<void> {
  return openToolbarMenu("connection-list-tree-menu", "connection-list-tree-menu-content");
}

/** Open the "New ▾" menu and pick the entry with test id `testId`. */
export async function pickConnectionsNewMenuItem(testId: string): Promise<void> {
  await openConnectionsNewMenu();
  await pickOpenItem(testId);
}

/** Open the "…" menu and pick the entry with test id `testId`. */
export async function pickConnectionsMoreMenuItem(testId: string): Promise<void> {
  await openConnectionsMoreMenu();
  await pickOpenItem(testId);
}

/** Pick the entry with test id `testId` of the open menu. */
async function pickOpenItem(testId: string): Promise<void> {
  const item = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  if (!item) throw new Error(`no "${testId}" entry in the open menu`);
  await act(async () => {
    item.focus();
    item.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true })
    );
  });
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await Promise.resolve();
      await nextFrame();
    });
  }
}
