/**
 * The startup recovery dialog (#8571, #9370): a file saved by a newer
 * termiHub, a corrupt file reset with a backup, a store unavailable until
 * restart, and newer plus reset at once, at the minimum window in dark, light
 * and both high-contrast themes. The shots land in
 * `test-results/screens/recovery-dialog/`, with `index.json` beside them: what
 * the user has to understand in each.
 */

import { mkdirSync, writeFileSync } from "node:fs";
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
const DIR = join(SCREENS, "recovery-dialog");
const VIEWPORT = { width: 800, height: 600 };
const THEMES = ["dark", "light", "high-contrast-dark", "high-contrast-light"];
const id = (testId: string) => `[data-testid="${testId}"]`;
const DIALOG = id("recovery-dialog");

const NEWER = {
  fileName: "connections.json",
  message:
    "Saved by a newer termiHub (data format v3; this version reads up to v2). It was not " +
    "changed. Until you update, its contents are not shown and nothing is saved over it.",
  details: "connections.json was written by a newer version of termiHub (schema v3)",
  kind: "newerVersion",
};
const CORRUPT = {
  fileName: "settings.json",
  message:
    "settings.json was corrupt and has been reset to defaults. " +
    "The original was backed up as settings.json.bak.",
  details: "expected value at line 1 column 1",
  kind: "reset",
  backupPath: "/home/me/.config/termihub/settings.json.bak",
};
const UNAVAILABLE = {
  fileName: "tunnels.json",
  message:
    "Could not initialize tunnel storage. Tunnels are unavailable until the app is restarted.",
  details: "Permission denied (os error 13)",
  kind: "unavailableUntilRestart",
};

const STATES = {
  newer:
    "An older termiHub opened data a newer one saved: is my data safe, why is the sidebar " +
    "empty, and how do I get the newer version?",
  corrupt: "A corrupt file was reset to defaults: what was done, and where is the backup?",
  unavailable: "A feature could not start: what is off, and how do I get it back?",
  both: "Both at once: which file is merely too new, and which one was reset?",
} as const;
type State = keyof typeof STATES;

const WARNINGS: Record<State, unknown[]> = {
  newer: [NEWER],
  corrupt: [CORRUPT],
  unavailable: [UNAVAILABLE],
  both: [NEWER, CORRUPT],
};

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

async function boot(page: Page, theme: string, warnings: unknown[]): Promise<void> {
  await page.addInitScript((w) => {
    window.__VISUAL_SCENARIO__ = { populated: false, answers: { get_recovery_warnings: w } };
  }, warnings);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
  await page.locator(DIALOG).waitFor();
}

for (const theme of THEMES) {
  test.describe(`recovery dialog ${theme}`, () => {
    test.use({ viewport: VIEWPORT, timezoneId: "UTC", locale: "en-US" });

    async function shot(page: Page, state: State): Promise<void> {
      await page.mouse.move(2, VIEWPORT.height / 2);
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          )
      );
      const path = join(DIR, `${state}--${VIEWPORT.width}x${VIEWPORT.height}--${theme}.png`);
      await page.screenshot({ path });
      await test.info().attach(state, { path, contentType: "image/png" });
      const issues = await page.evaluate(auditLayout, {
        root: DIALOG,
        styledClasses: STYLED_CLASSES,
      });
      expect.soft(issues, state).toEqual([]);
      const box = (await page.locator(DIALOG).boundingBox())!;
      expect.soft(box.x, state).toBeGreaterThanOrEqual(0);
      expect.soft(box.x + box.width, state).toBeLessThanOrEqual(VIEWPORT.width);
      expect.soft(box.y + box.height, state).toBeLessThanOrEqual(VIEWPORT.height);
    }

    test("newer data: warning, nothing repaired, get the latest version", async ({ page }) => {
      await boot(page, theme, WARNINGS.newer);
      const dialog = page.locator(DIALOG);
      await expect(dialog).toContainText("This termiHub is older than your data");
      await expect(dialog).toContainText("Nothing was changed or lost");
      await expect(dialog).not.toContainText("corrupt");
      await expect(dialog).not.toContainText("backup");
      await expect(page.locator(id("recovery-dialog-icon-warning"))).toBeVisible();
      await expect(page.locator(id("recovery-dialog-icon-failure"))).toHaveCount(0);
      await expect(page.locator(id("recovery-dialog-get-latest"))).toHaveText(
        "Get the latest version"
      );
      await expect(page.locator(id("recovery-dialog-show-folder"))).toBeVisible();
      await shot(page, "newer");
      // The one way forward: the manual update check, its result in Settings ▸
      // Updates, the one home of Updates (#9373), never a dialog.
      await page.locator(id("recovery-dialog-get-latest")).click();
      await expect(dialog).toHaveCount(0);
      await expect(
        page.locator(`.settings-panel:not(.settings-panel--hidden) ${id("update-settings")}`)
      ).toBeVisible();
      await expect(page.locator(id("overlay-view"))).toHaveCount(0);
    });

    test("corrupt file reset, with its backup and folder", async ({ page }) => {
      await boot(page, theme, WARNINGS.corrupt);
      const dialog = page.locator(DIALOG);
      await expect(dialog).toContainText("Configuration recovery");
      // The lead says what the row says (#9370), never "repaired" over a reset.
      await expect(page.locator(id("recovery-dialog-recovered-lead"))).toContainText(
        "reset to defaults"
      );
      await expect(dialog).not.toContainText("repaired");
      await expect(page.locator(id("recovery-dialog-backup-path"))).toContainText(
        "/home/me/.config/termihub/settings.json.bak"
      );
      await expect(page.locator(id("recovery-dialog-show-folder"))).toBeVisible();
      await expect(page.locator(id("recovery-dialog-icon-failure"))).toBeVisible();
      await expect(page.locator(id("recovery-dialog-get-latest"))).toHaveCount(0);
      await expect(page.locator(id("recovery-dialog-restart"))).toHaveCount(0);
      await shot(page, "corrupt");
    });

    test("a store unavailable until restart offers Restart", async ({ page }) => {
      await boot(page, theme, WARNINGS.unavailable);
      const dialog = page.locator(DIALOG);
      await expect(page.locator(id("recovery-dialog-recovered-lead"))).toContainText(
        "unavailable until termiHub restarts"
      );
      await expect(dialog).not.toContainText("repaired");
      await expect(dialog).not.toContainText("backup");
      await expect(page.locator(id("recovery-dialog-restart"))).toHaveText("Restart termiHub");
      await expect(page.locator(id("recovery-dialog-show-folder"))).toHaveCount(0);
      await shot(page, "unavailable");
    });

    test("both kinds under their own headings", async ({ page }) => {
      await boot(page, theme, WARNINGS.both);
      const newer = page.locator(id("recovery-dialog-newer"));
      await expect(newer).toContainText("Saved by a newer termiHub");
      await expect(page.locator(id("recovery-dialog-recovered"))).toContainText(
        "Reset to defaults"
      );
      await expect(newer).not.toContainText("corrupt");
      // The summary is said once, not again in the row under it (#9370).
      await expect(newer).not.toContainText(NEWER.message);
      await shot(page, "both");
    });
  });
}
