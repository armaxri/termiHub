/**
 * #8577: Settings ▸ Backup & restore says when the last backup was made (or
 * that there never was one), and a failure in the Restore backup dialog is the
 * one failure line every surface uses: `InlineStatus` with the failure glyph.
 * At the minimum window in dark, light and high contrast. The shots land in
 * `test-results/screens/backup-status/`, with `index.json`: what the user wants
 * to know in each.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { auditLayout } from "./layoutAudit";
import { SCREENS } from "./surfaces";
import { styledPrimitiveClasses } from "./uiClasses";
import { parkPointer } from "./parkPointer";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const STYLED_CLASSES = styledPrimitiveClasses();
const DIR = join(SCREENS, "backup-status");
const VIEWPORT = { width: 800, height: 600 };
const THEMES = ["dark", "light", "high-contrast-dark", "high-contrast-light"];
const id = (testId: string) => `[data-testid="${testId}"]`;
const FILE = "termihub-backup-2026-12-20-093000.json";

const STATES = {
  "backed-up": "Is my setup protected? When was the last backup, and which file is it?",
  never: "I never backed up: does the page say so?",
  "restore-error":
    "The passphrase was wrong: is the failure plain, with the same failure mark as everywhere else?",
} as const;
type State = keyof typeof STATES;

test.beforeAll(() => {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(
    join(DIR, "index.json"),
    `${JSON.stringify(
      Object.entries(STATES).map(([name, situation]) => ({
        name,
        situation,
        screenshots: THEMES.map(
          (theme) => `${name}--${VIEWPORT.width}x${VIEWPORT.height}--${theme}.png`
        ),
      })),
      null,
      2
    )}\n`
  );
});

async function openBackupPage(page: Page, theme: string, scenario: VisualScenario): Promise<void> {
  await page.addInitScript(
    (s) => {
      window.__VISUAL_SCENARIO__ = s;
    },
    { populated: true, ...scenario }
  );
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
  await page.evaluate(() => {
    void window.__visual.store.getState().openSettingsTab({ category: "backup" as never });
  });
  await page.locator(id("backup-restore-settings")).waitFor();
}

for (const theme of THEMES) {
  test.describe(`backup status ${theme}`, () => {
    test.use({ viewport: VIEWPORT, timezoneId: "UTC", locale: "en-US" });

    async function shot(page: Page, state: State, root: string): Promise<void> {
      await parkPointer(page);
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          )
      );
      const path = join(DIR, `${state}--${VIEWPORT.width}x${VIEWPORT.height}--${theme}.png`);
      await page.screenshot({ path });
      await test.info().attach(state, { path, contentType: "image/png" });
      const issues = await page.evaluate(auditLayout, { root, styledClasses: STYLED_CLASSES });
      expect.soft(issues, state).toEqual([]);
    }

    test("the Backup row says when the last backup was made", async ({ page }) => {
      await openBackupPage(page, theme, {
        settingsOverrides: { lastBackup: { time: "2026-12-20T09:30:00Z", fileName: FILE } },
      });
      await expect(page.locator(id("backup-last"))).toHaveText(
        `Last backup: Dec 20, 2026, 9:30 AM · ${FILE}`
      );
      await shot(page, "backed-up", id("backup-restore-settings"));
    });

    test("the Backup row says when there never was a backup", async ({ page }) => {
      await openBackupPage(page, theme, {});
      await expect(page.locator(id("backup-last"))).toHaveText("Never backed up");
      await shot(page, "never", id("backup-restore-settings"));
    });

    test("a failed restore preview shows the failure line", async ({ page }) => {
      await openBackupPage(page, theme, {
        openFile: { path: "/tmp/backup.json", text: "{}" },
        backupHeader: {
          createdAt: "2026-12-20T09:30:00Z",
          appVersion: "0.1.0",
          encrypted: true,
          needsPassphrase: true,
        },
        rejects: {
          preview_backup_restore: {
            kind: "wrongPassphrase",
            message: "Wrong passphrase. Check it and try again.",
          },
        },
      });
      await page.locator(id("backup-restore-btn")).click();
      await page.locator(id("backup-restore-choose-file")).click();
      await page.locator(id("backup-restore-passphrase")).fill("not the passphrase");
      await page.locator(id("backup-restore-preview")).click();
      const error = page.locator(id("backup-restore-error"));
      await expect(error).toHaveText("Wrong passphrase. Check it and try again.");
      await expect(error).toHaveAttribute("data-kind", "error");
      await expect(error.locator("svg.ui-inline-status__icon")).toHaveClass(/octagon/);
      await shot(page, "restore-error", '[role="dialog"]');
    });
  });
}
