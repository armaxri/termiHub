/**
 * Closing a tab attached to a background session (#10158), at the minimum
 * window and the usual one:
 *
 * - By default the tab closes at once, and the reopen toast names the agent
 *   the session keeps running on, with Reattach and "Show in sidebar".
 * - With Settings ▸ Safety prompts ▸ "Ask before closing a background session
 *   tab" on, it asks first in the shared close dialog (not the destructive
 *   red), with "Don't ask again".
 *
 * Screenshots land in `test-results/screens/background-tab-close/`.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts backgroundTabClose --workers=1`.
 */

import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";
import { parkPointer } from "./parkPointer";

declare global {
  interface Window {
    /** What the harness exposes (see harness/boot.ts). */
    __visual: VisualHandle;
  }
}

const SHOTS = join(SCREENS, "background-tab-close");
const id = (testId: string) => `[data-testid="${testId}"]`;

const SIZES = [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
] as const;

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(page: Page, scenario: VisualScenario): Promise<void> {
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, scenario);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await settle(page);
}

/** Open a tab on the lab agent's background session "Nightly build" and close it by its X. */
async function closeBackgroundTab(page: Page): Promise<void> {
  const tabId = await page.evaluate(
    () =>
      window.__visual.store
        .getState()
        .addTab(
          "Nightly build",
          "remote-session",
          { type: "remote-session", config: { agentId: "agent-lab", sessionType: "shell" } },
          { persistentConnectionId: "agent-lab:nightly" }
        ) as string
  );
  await settle(page);
  await page.locator(id(`tab-close-${tabId}`)).click();
  await parkPointer(page);
}

for (const size of SIZES) {
  const tag = `${size.width}x${size.height}`;

  test.describe(`background tab close ${tag}`, () => {
    test.use({ viewport: size });

    test("closes at once and offers Reattach and Show in sidebar", async ({ page }) => {
      await boot(page, { terminal: true });
      await closeBackgroundTab(page);

      await expect(page.locator(id("confirm-session-close-dialog"))).toHaveCount(0);
      const toast = page.locator(id("background-tab-closed-toast"));
      await toast.waitFor();
      await expect(toast).toContainText(
        "“Nightly build” keeps running on Raspberry Pi in the lab behind the office firewall"
      );
      await expect(toast.locator(id("background-tab-closed-reattach"))).toHaveText("Reattach");
      await expect(toast.locator(id("background-tab-closed-show"))).toHaveText("Show in sidebar");
      await settle(page);
      await page.screenshot({ path: join(SHOTS, `toast--${tag}.png`) });
    });

    test("asks in the shared close dialog once opted in", async ({ page }) => {
      await boot(page, {
        terminal: true,
        settingsOverrides: { confirmCloseBackgroundTab: true },
      });
      await closeBackgroundTab(page);

      const dialog = page.locator(id("confirm-session-close-dialog"));
      await dialog.waitFor();
      await expect(dialog).toContainText(
        "Closing “Nightly build” only closes the tab. The session keeps running on Raspberry Pi in the lab behind the office firewall."
      );
      await expect(dialog).toContainText("Don't ask again");
      await expect(page.locator(id("confirm-dialog-confirm"))).toHaveClass(/ui-btn--primary/);
      await settle(page);
      await page.screenshot({ path: join(SHOTS, `confirm--${tag}.png`) });
    });
  });
}
