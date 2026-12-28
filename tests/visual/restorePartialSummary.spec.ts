/**
 * The partial-restore summary (#8555), in the rendered app: when some restored
 * tabs could not reconnect at startup, the summary is a warning that stays on
 * screen, names the failed tab and offers to reconnect it. A workspace launch
 * names the workspace and says its tabs opened (#9799).
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts restorePartialSummary --workers=1`.
 */

import { join } from "node:path";

import { expect, test } from "@playwright/test";

import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const id = (testId: string) => `[data-testid="${testId}"]`;

test.use({ viewport: { width: 1280, height: 800 }, timezoneId: "UTC", locale: "en-US" });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(
    (s) => {
      window.__VISUAL_SCENARIO__ = s;
    },
    { populated: true }
  );
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
});

test("a partial restore stays as a warning naming the failed tab", async ({ page }) => {
  // The summary the restore cohort raises once every restored tab settled:
  // two of three connected, "prod-db" did not and can be retried.
  await page.evaluate(async () => {
    const { raiseRestoreSummary } = await import("/app/src/store/restoreHelpers.ts");
    raiseRestoreSummary(
      { total: 3, restored: 2, failed: 1 },
      {
        retryTabIds: ["tab-prod-db"],
        onReconnect: () => {},
        failedTabs: [{ title: "prod-db", reason: "Connection refused" }],
        onShow: () => {},
      }
    );
  });

  const summary = page.locator(id("restore-partial-summary"));
  await expect(summary).toBeVisible();
  await expect(summary).toHaveAttribute("data-type", "warning");
  await expect(summary).toContainText("Restored 2 of 3 tabs — 1 could not reconnect");
  await expect(summary).toContainText("“prod-db”");
  await expect(summary.locator(id("restore-summary-reconnect"))).toBeVisible();
  // An info toast went away after about 4 s; the warning stays until dismissed.
  await page.waitForTimeout(6000);
  await expect(summary).toBeVisible();

  await page.screenshot({ path: join(SCREENS, "restore-partial-summary", "retryable.png") });
});

test("with nothing to retry it offers Show tab and still names every tab", async ({ page }) => {
  await page.evaluate(async () => {
    const { raiseRestoreSummary } = await import("/app/src/store/restoreHelpers.ts");
    raiseRestoreSummary(
      { total: 6, restored: 2, failed: 4 },
      {
        retryTabIds: [],
        onReconnect: () => {},
        failedTabs: [
          { title: "edge agent", reason: "Agent not reachable" },
          { title: "lab agent", reason: "Agent not reachable" },
          { title: "build agent" },
          { title: "qa agent" },
        ],
        onShow: () => {},
      }
    );
  });

  const summary = page.locator(id("restore-partial-summary"));
  await expect(summary).toHaveAttribute("data-type", "warning");
  await expect(summary).toContainText("“edge agent”, “lab agent” and 2 more");
  await expect(summary.locator(id("restore-summary-show"))).toBeVisible();
  await expect(summary.locator(id("restore-summary-reconnect"))).toHaveCount(0);
  const details = summary.locator(id("restore-partial-summary-details"));
  await details.getByText("Details").click();
  await expect(details).toContainText("“edge agent”: Agent not reachable");
  await expect(details).toContainText("“qa agent”");
  await page.waitForTimeout(6000);
  await expect(summary).toBeVisible();

  await page.screenshot({ path: join(SCREENS, "restore-partial-summary", "show-tab.png") });
});

test("a partial workspace launch names the workspace and says couldn't connect", async ({
  page,
}) => {
  // The summary a launch of "Prod" raises: four of five tabs opened.
  await page.evaluate(async () => {
    const { raiseRestoreSummary } = await import("/app/src/store/restoreHelpers.ts");
    raiseRestoreSummary(
      { total: 5, restored: 4, failed: 1, kind: "launch", name: "Prod" },
      {
        retryTabIds: ["tab-prod-db"],
        onReconnect: () => {},
        failedTabs: [{ title: "prod-db", reason: "Connection refused" }],
        onShow: () => {},
      }
    );
  });

  const summary = page.locator(id("restore-partial-summary"));
  await expect(summary).toHaveAttribute("data-type", "warning");
  await expect(summary).toContainText("Opened 4 of 5 tabs of “Prod” — 1 couldn't connect");
  await expect(summary).toContainText("“prod-db”");
  await expect(summary.locator(id("restore-summary-reconnect"))).toBeVisible();

  await page.screenshot({ path: join(SCREENS, "restore-partial-summary", "launch.png") });
});
