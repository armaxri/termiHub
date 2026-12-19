/**
 * Click a width-responsive toolbar action wherever it sits: inline while the
 * labels fit, otherwise in the toolbar's one "…" menu (#4824, #8160). The
 * action keeps its `data-testid` in both forms.
 */

import type { Page } from "@playwright/test";

/** Run `testId`'s action, opening the "…" (`overflowTestId`) when it folded. */
export async function clickToolbarAction(
  page: Page,
  testId: string,
  overflowTestId: string
): Promise<void> {
  // Two frames: the toolbar's ResizeObserver has settled its layout.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
  const inline = page.locator(`[data-testid="${testId}"]`);
  if ((await inline.count()) === 0) {
    await page.locator(`[data-testid="${overflowTestId}"]`).click();
    await page.locator(`[role="menu"] [data-testid="${testId}"]`).click();
    return;
  }
  await inline.click();
}
