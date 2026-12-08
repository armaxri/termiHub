/**
 * #6900: the help route, in the rendered app at the minimum window and the
 * usual one, in dark and light:
 *
 * - the gear menu ends with a Help group (Keyboard shortcuts, Documentation,
 *   Release notes for the installed version, Report a problem, About);
 * - About shows the first-run product sentence, the copy button beside Build,
 *   Check for updates and the help buttons;
 * - Report a problem shows what it would prefill before anything is opened.
 *
 * Screenshots land in the usual screens/ folder for human review.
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
const id = (testId: string) => `[data-testid="${testId}"]`;

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(page: Page, theme: string): Promise<void> {
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
}

async function openGearMenu(page: Page): Promise<void> {
  await page.locator(id("activity-bar-settings")).click();
  await page.locator(id("settings-menu-help-label")).waitFor();
  await settle(page);
}

async function audit(page: Page, root: string, name: string): Promise<void> {
  const issues = await page.evaluate(auditLayout, { root, styledClasses: STYLED_CLASSES });
  expect.soft(issues, name).toEqual([]);
}

for (const viewport of [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
]) {
  const size = `${viewport.width}x${viewport.height}`;

  for (const theme of ["dark", "light"]) {
    test.describe(`help route at ${size}, ${theme}`, () => {
      test.use({ viewport });
      const shot = (name: string) => join(SCREENS, "help-route", `${name}-${size}-${theme}.png`);

      test("the gear menu ends with a Help group", async ({ page }) => {
        await boot(page, theme);
        await openGearMenu(page);
        const menu = page.locator("[role=menu]");
        await expect(menu).toContainText("Help");
        // The harness runs a development build: its notes are the release list.
        await expect(page.locator(id("settings-menu-release-notes"))).toHaveText(/Release notes/);
        await expect(page.locator(id("settings-menu-report-problem"))).toBeVisible();
        await page.screenshot({ path: shot("gear-menu") });
      });

      test("About offers copy, updates and the help buttons", async ({ page }) => {
        await boot(page, theme);
        await openGearMenu(page);
        await page.locator(id("settings-menu-about")).click();
        const about = page.locator(id("about-settings"));
        await about.waitFor();
        await expect(page.locator(id("about-description"))).toHaveText(
          "termiHub keeps your SSH, serial, Telnet and local shell sessions in one place."
        );
        await expect(page.locator(id("about-copy-build-info"))).toBeVisible();
        await expect(page.locator(id("about-check-updates"))).toBeVisible();
        await expect(page.locator(id("about-help-actions"))).toContainText("Report a problem");
        await settle(page);
        await audit(page, id("overlay-view"), "about");
        await page.locator(id("overlay-view")).screenshot({ path: shot("about") });
      });

      test("Report a problem shows what it would prefill", async ({ page }) => {
        await boot(page, theme);
        await openGearMenu(page);
        await page.locator(id("settings-menu-report-problem")).click();
        const dialog = page.locator(id("report-problem-dialog"));
        await dialog.waitFor();
        await expect(page.locator(id("report-problem-preview"))).toContainText(
          "termiHub v0.1.0 [DEV] (visual)"
        );
        await expect(page.locator(id("report-problem-preview"))).toContainText("OS: ");
        await settle(page);
        await audit(page, id("report-problem-dialog"), "report-problem");
        await dialog.screenshot({ path: shot("report-problem") });
      });
    });
  }
}
