/**
 * Data a newer termiHub saved, after the recovery dialog is closed (#9368): the
 * empty window says the connections are locked instead of showing the
 * first-run welcome, offers no import, and leads back to the dialog. The
 * Connections sidebar shows the same state. The shots land in
 * `test-results/screens/locked-store/`, with `index.json` beside them: what the
 * user has to understand.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";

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
const DIR = join(SCREENS, "locked-store");
const VIEWPORT = { width: 1024, height: 700 };
const THEMES = ["dark", "light", "high-contrast-dark", "high-contrast-light"];
const id = (testId: string) => `[data-testid="${testId}"]`;

const NEWER = {
  fileName: "connections.json",
  message:
    "Saved by a newer termiHub (data format v3; this version reads up to v2). It was not " +
    "changed. Until you update, its contents are not shown and nothing is saved over it.",
  details: "connections.json was written by a newer version of termiHub (schema v3)",
  kind: "newerVersion",
};

const SITUATION =
  "The recovery dialog was closed: why are my connections gone, can I import them again, " +
  "and how do I get them back?";

test.beforeAll(() => {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(
    join(DIR, "index.json"),
    `${JSON.stringify(
      [
        {
          name: "connections-locked",
          situation: SITUATION,
          screenshots: THEMES.map(
            (theme) => `connections-locked--${VIEWPORT.width}x${VIEWPORT.height}--${theme}.png`
          ),
        },
      ],
      null,
      2
    )}\n`
  );
});

async function boot(page: Page, theme: string): Promise<void> {
  // A computer with saved PuTTY sessions: the welcome would offer to import them.
  await page.addInitScript(
    (w) => {
      window.__VISUAL_SCENARIO__ = {
        populated: false,
        puttyImport: true,
        answers: { get_recovery_warnings: w },
      };
    },
    [NEWER]
  );
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
  await page.locator(id("recovery-dialog")).waitFor();
}

for (const theme of THEMES) {
  test.describe(`locked store ${theme}`, () => {
    test.use({ viewport: VIEWPORT, timezoneId: "UTC", locale: "en-US" });

    test("closed recovery dialog: connections locked, no welcome or import", async ({ page }) => {
      await boot(page, theme);
      await page.locator(id("recovery-dialog-close")).click();
      await expect(page.locator(id("recovery-dialog"))).toHaveCount(0);

      const card = page.locator(id("empty-window-locked"));
      await expect(card).toContainText("Your connections were saved by a newer termiHub");
      await expect(card).toContainText("nothing is saved over them");
      await expect(page.locator(id("empty-window-locked-get-latest"))).toHaveText(
        "Get the latest version"
      );
      await expect(page.locator(id("empty-window-new-connection"))).toHaveCount(0);
      await expect(page.locator(id("empty-window-import"))).toHaveCount(0);
      await expect(page.locator(id("empty-window-restore"))).toHaveCount(0);
      await expect(page.locator(id("connections-locked"))).toBeVisible();
      await expect(page.locator(id("connections-empty-new-connection"))).toHaveCount(0);

      await parkPointer(page);
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          )
      );
      const path = join(
        DIR,
        `connections-locked--${VIEWPORT.width}x${VIEWPORT.height}--${theme}.png`
      );
      await page.screenshot({ path, animations: "disabled" });
      await test.info().attach("connections-locked", { path, contentType: "image/png" });
      for (const root of [id("empty-window-locked"), id("connections-locked")]) {
        const issues = await page.evaluate(auditLayout, { root, styledClasses: STYLED_CLASSES });
        expect.soft(issues, root).toEqual([]);
      }

      // The dialog can be reopened from the state.
      await page.locator(id("empty-window-locked-details")).click();
      await expect(page.locator(id("recovery-dialog"))).toBeVisible();
    });
  });
}
