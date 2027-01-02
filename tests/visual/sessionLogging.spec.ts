/**
 * Session logging in the rendered app (#8816, #8817), at the minimum window
 * and the usual one: the start notice with Show in folder, the logging mark on
 * a tab that is not shown, a transcript that starts failing reported while
 * the user stays on another tab, the failed chip, and the stop notice.
 *
 * Screenshots land in the usual screens/ folder for human review.
 */

import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";

import type { VisualHandle } from "./harness/visualHandle";
import { auditLayout } from "./layoutAudit";
import { SCREENS } from "./surfaces";
import { styledPrimitiveClasses } from "./uiClasses";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const STYLED_CLASSES = styledPrimitiveClasses();
const id = (testId: string) => `[data-testid="${testId}"]`;

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** Open the app with one connected terminal. */
async function boot(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.__VISUAL_SCENARIO__ = { populated: true, terminal: true };
  });
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  if ((await page.locator(".xterm").count()) === 0) {
    await page.locator(id("terminal-view-new-terminal")).click();
  }
  await page.locator(".xterm").first().waitFor();
}

/** Start logging the active terminal from the "…" menu. */
async function startLogging(page: Page): Promise<void> {
  await expect(async () => {
    if ((await page.locator(id("terminal-view-toggle-logging")).count()) === 0) {
      await page.locator(id("terminal-view-more-actions")).click();
    }
    await page.locator(id("terminal-view-toggle-logging")).click({ timeout: 1000 });
    await page.locator(id("terminal-view-active-logging")).waitFor({ timeout: 1000 });
  }).toPass();
}

for (const viewport of [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
]) {
  const size = `${viewport.width}x${viewport.height}`;

  test.describe(`session logging at ${size}`, () => {
    test.use({ viewport });

    async function shot(page: Page, name: string): Promise<void> {
      await settle(page);
      const path = join(SCREENS, "session-logging", `${name}-${size}.png`);
      await page.screenshot({ path });
      await test.info().attach(`${name} (${size})`, { path, contentType: "image/png" });
    }

    /** Audit `root`, check that it fits the window, and screenshot it. */
    async function check(page: Page, name: string, root: string): Promise<void> {
      await shot(page, name);
      const issues = await page.evaluate(auditLayout, { root, styledClasses: STYLED_CLASSES });
      expect.soft(issues, name).toEqual([]);
      const box = (await page.locator(root).boundingBox())!;
      expect.soft(box.x).toBeGreaterThanOrEqual(0);
      expect.soft(box.y).toBeGreaterThanOrEqual(0);
      expect.soft(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      expect.soft(box.y + box.height).toBeLessThanOrEqual(viewport.height);
    }

    test.describe("a write failure", () => {
      // The "write-failed" shot shows the log's failure toast on purpose (#10070).
      test.use({ failureToastInShots: true });

      test("names the transcript, marks a background tab and reports a failure", async ({
        page,
      }) => {
        await boot(page);
        await startLogging(page);
        const started = page.locator(id("session-log-started"));
        await expect(started).toContainText("Local Shell-20261225-120000.log");
        await expect(page.locator(id("session-log-started-show"))).toBeVisible();
        await check(page, "started", id("session-log-started"));
        await expect(page.locator(id("terminal-view-active-logging"))).toHaveText("Stop logging");

        // A second terminal takes the view: the logging one keeps its mark.
        await page.locator(id("terminal-view-new-terminal")).click();
        await expect(page.locator(".xterm")).toHaveCount(2);
        const badge = page.locator("[data-testid^=tab-logging-badge-]");
        await expect(badge).toHaveCount(1);
        await expect(badge).toBeVisible();
        await expect(page.locator(id("terminal-view-active-logging"))).toHaveCount(0);
        await check(page, "background-tab", ".tab-bar");

        // The disk fills while the user stays on the other tab: reported anyway.
        await page.evaluate(() => {
          window.__VISUAL_SCENARIO__!.sessionLogWriteError = "No space left on device";
        });
        await expect(page.locator(id("session-log-write-failed"))).toBeVisible({ timeout: 10000 });
        await expect(badge).toHaveClass(/tab__logging-badge--failing/);
        await shot(page, "write-failed");

        // Back on the logging tab, the chip says writes fail.
        await badge.locator("xpath=ancestor::*[@role='tab'][1]").click();
        const chip = page.locator(id("terminal-view-active-logging"));
        await expect(chip).toHaveText("Stop logging (writes failing)");
        await check(page, "failed-chip", id("terminal-view-active-states"));

        // Stopping names the saved transcript with Open and Show in folder.
        await chip.click();
        await expect(page.locator(id("session-log-saved"))).toBeVisible();
        await expect(page.locator(id("session-log-saved-open"))).toBeVisible();
        // Show in folder is the link, not the decline slot (#9110).
        await expect(page.locator(id("session-log-saved-show"))).toHaveClass(/th-toast__link/);
        await expect(page.locator(id("session-log-saved")).locator("[data-cancel]")).toHaveCount(0);
        await expect(badge).toHaveCount(0);
        await check(page, "saved", id("session-log-saved"));
      });
    });

    test("opens the transcripts folder from Settings", async ({ page }) => {
      await boot(page);
      await page.evaluate(() => {
        const state = window.__visual.store.getState() as unknown as {
          openSettingsTab(target: { category: string }): void;
        };
        state.openSettingsTab({ category: "terminal" });
      });
      const row = page.locator(id("settings-session-transcripts"));
      await row.scrollIntoViewIfNeeded();
      await expect(page.locator(id("settings-open-transcripts-folder"))).toHaveText(
        "Open transcripts folder"
      );
      await check(page, "settings", id("settings-session-transcripts"));
    });
  });
}
