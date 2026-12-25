/**
 * After a crash (#8573), in the rendered app at 800x600 in dark, light and both
 * high-contrast themes:
 *
 * - the next-start crash notice says termiHub quit unexpectedly and what
 *   became of the tabs (here: Always mode, three tabs reopened);
 * - the crash report viewer is titled with the crash's date and names the
 *   build above the raw text, and Report a problem and Export diagnostics draw
 *   their one meaning glyph;
 * - Settings ▸ General lists the crash reports by date and version, with
 *   "View report".
 *
 * Screenshots land in `test-results/screens/crash-recovery/`.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts tests/visual/crashRecovery.spec.ts --workers=1`.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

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
const DIR = join(SCREENS, "crash-recovery");
const THEMES = ["dark", "light", "high-contrast-dark", "high-contrast-light"];
const id = (testId: string) => `[data-testid="${testId}"]`;
const SETTINGS_PANEL = ".settings-panel:not(.settings-panel--hidden)";

const NAME = "crash-20261224T180211Z-4242.txt";
const REPORT = [
  "termiHub crash report",
  "=====================",
  "app:       termihub",
  "version:   0.1.0",
  "commit:    1a2b3c4d5e6f",
  "os:        linux (unix, x86_64)",
  "time:      2026-12-24T18:02:11Z",
  "thread:    main",
  "location:  src/terminal/manager.rs:212:9",
  "",
  "message:",
  "called `Option::unwrap()` on a `None` value",
  "",
  "backtrace:",
  "(not captured)",
].join("\n");

test.use({ viewport: { width: 800, height: 600 }, timezoneId: "UTC", locale: "en-US" });

async function settle(page: Page): Promise<void> {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(page: Page, theme: string): Promise<void> {
  await page.addInitScript(
    (s) => {
      window.__VISUAL_SCENARIO__ = s;
    },
    {
      populated: true,
      answers: {
        get_crash_report_notice: { name: NAME, path: `/logs/crash-reports/${NAME}`, total: 1 },
        list_crash_reports: [{ name: NAME, size: REPORT.length }],
        read_crash_report: REPORT,
      },
    }
  );
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate((t) => {
    window.__visual.applyTheme(t);
    window.__visual.startupRestore.setState({ outcome: { kind: "reopened", tabCount: 3 } });
  }, theme);
}

async function audit(page: Page, root: string): Promise<void> {
  const issues = await page.evaluate(auditLayout, { root, styledClasses: STYLED_CLASSES });
  expect.soft(issues, JSON.stringify(issues, null, 2)).toEqual([]);
}

for (const theme of THEMES) {
  test.describe(`crash recovery 800x600 ${theme}`, () => {
    test("the crash notice says what happened to the tabs", async ({ page }) => {
      await boot(page, theme);
      const notice = page.locator(id("crash-report-notice"));
      await expect(notice).toBeVisible();
      await expect(notice).toContainText("termiHub quit unexpectedly last time.");
      await expect(page.locator(id("crash-report-notice-tabs"))).toHaveText(
        "Your 3 tabs were reopened; shells started fresh."
      );
      await expect(notice).toContainText("Nothing was sent anywhere.");
      await settle(page);
      await audit(page, id("crash-report-notice"));
      await page.screenshot({ path: join(DIR, `notice--${theme}.png`) });
    });

    test("the viewer names the date and the build", async ({ page }) => {
      await boot(page, theme);
      await page.locator(id("crash-report-notice-view")).click();
      const viewer = page.locator(id("crash-report-viewer"));
      await expect(viewer).toBeVisible();
      await expect(viewer).toContainText("Crash report — Dec 24, 2026, 6:02 PM");
      await expect(page.locator(id("crash-report-viewer-build"))).toHaveText(
        "Version 0.1.0 · build 1a2b3c4d5 · linux (unix, x86_64)"
      );
      await expect(page.locator(`${id("crash-report-viewer-report")} svg.lucide-bug`)).toHaveCount(
        1
      );
      await expect(
        page.locator(`${id("crash-report-viewer-export")} svg.lucide-file-archive`)
      ).toHaveCount(1);
      await settle(page);
      await audit(page, id("crash-report-viewer"));
      await page.screenshot({ path: join(DIR, `viewer--${theme}.png`) });
    });

    test("Settings lists the reports by date and version", async ({ page }) => {
      await boot(page, theme);
      await page.evaluate(() => {
        void window.__visual.store.getState().openSettingsTab({ category: "general" });
      });
      await page.locator(SETTINGS_PANEL).waitFor();
      const list = page.locator(id("settings-crash-reports"));
      await list.scrollIntoViewIfNeeded();
      await expect(page.locator(id(`settings-crash-report-time-${NAME}`))).toHaveText(
        "Dec 24, 2026, 6:02 PM · Version 0.1.0"
      );
      await expect(list).toContainText(NAME);
      await expect(page.locator(id(`settings-crash-report-view-${NAME}`))).toHaveText(
        "View report"
      );
      await settle(page);
      await audit(page, id("settings-crash-reports"));
      await list.screenshot({ path: join(DIR, `general-list--${theme}.png`) });
    });
  });
}
