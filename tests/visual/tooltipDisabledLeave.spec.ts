/**
 * An off button's tooltip closes as soon as the pointer leaves it (#10090).
 *
 * The transfer view's copy arrow is off with no remote connection open, and
 * its tooltip says why. Radix keeps a tooltip open past the trigger's leave
 * while the pointer may be crossing to it, and closes it only on a later move
 * outside that path. A pointer that jumped away in one move sent none, so the
 * reason stayed on screen until another tooltip opened.
 */

import type { Page } from "@playwright/test";
import { expect, test } from "./visualTest";

import type { VisualHandle } from "./harness/visualHandle";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const tid = (page: Page, id: string) => page.locator(`[data-testid="${id}"]`);

async function openEmptyTransferView(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { __VISUAL_SCENARIO__: unknown }).__VISUAL_SCENARIO__ = {
      populated: false,
      builtinTypes: true,
    };
  });
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.evaluate(() => {
    const state = window.__visual.store.getState() as unknown as {
      openTransferViewTab(meta: { remoteTabId: string | null }): void;
    };
    state.openTransferViewTab({ remoteTabId: null });
  });
  await tid(page, "transfer-view").waitFor();
}

test.use({ viewport: { width: 1100, height: 720 } });

test("an off button's tooltip closes when the pointer jumps away (#10090)", async ({ page }) => {
  await openEmptyTransferView(page);
  const arrow = tid(page, "transfer-view-copy-to-remote");
  await expect(arrow).toHaveAttribute("aria-disabled", "true");
  const tooltip = page.locator(".ui-tooltip__content");

  await arrow.hover();
  await expect(tooltip).toContainText("Open a remote connection first");

  // One move, onto the middle of the status bar, where nothing opens a tooltip.
  const bar = (await tid(page, "status-bar").boundingBox())!;
  await page.mouse.move(bar.x + bar.width / 2, bar.y + bar.height / 2);
  await expect(tooltip).toHaveCount(0);
});

test("an off button still says why on keyboard focus (#10090)", async ({ page }) => {
  await openEmptyTransferView(page);
  const arrow = tid(page, "transfer-view-copy-to-remote");
  await arrow.focus();
  await expect(page.locator(".ui-tooltip__content")).toContainText(
    "Open a remote connection first"
  );
});
