/**
 * Size the sidebar in the visual specs (#6908). The minimum comes from the
 * sidebar's own resize handle: other separators (panel splits, sidebar
 * sections) also carry `aria-valuemin`, so "the first separator" is not the
 * sidebar's. This module must not register tests.
 */

import type { Locator, Page } from "@playwright/test";

import type { VisualHandle } from "./harness/visualHandle";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

/** The sidebar's resize handle (and only that separator). */
export function sidebarResizeHandle(page: Page): Locator {
  return page.locator('[role=separator][aria-label="Resize sidebar"]');
}

/** The sidebar's minimum width, read from its resize handle's `aria-valuemin`. */
export async function sidebarMinWidth(page: Page): Promise<number> {
  const min = Number(await sidebarResizeHandle(page).getAttribute("aria-valuemin"));
  if (!Number.isFinite(min) || min <= 0) {
    throw new Error(`sidebar resize handle has no usable aria-valuemin (got ${min})`);
  }
  return min;
}

/** Set the sidebar to `width` pixels through the store. */
export async function setSidebarWidth(page: Page, width: number): Promise<void> {
  await page.evaluate(
    (w) =>
      (
        window.__visual.store.getState() as unknown as { setSidebarWidth(w: number): void }
      ).setSidebarWidth(w),
    width
  );
}

/** Set the sidebar to its minimum width; returns that width. */
export async function sizeSidebarToMin(page: Page): Promise<number> {
  const min = await sidebarMinWidth(page);
  await setSidebarWidth(page, min);
  return min;
}
