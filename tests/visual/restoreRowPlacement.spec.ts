/**
 * The restore preview row (#6732), in the rendered app at the minimum window
 * and the usual one: each part's Merge/Replace select sits on the line of its
 * name, and the paragraphs that explain the part come below that line, not
 * between the name and the select.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts restoreRowPlacement`.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const STAMP = "2026-12-07T09:08:01Z";
const id = (testId: string) => `[data-testid="${testId}"]`;

const section = (sectionId: string, label: string, extra: Record<string, unknown> = {}) => ({
  id: sectionId,
  label,
  status: "ok",
  message: null,
  schemaVersion: 1,
  supportedVersion: 1,
  supportsMerge: true,
  itemCount: 1,
  currentCount: 1,
  newCount: 0,
  conflictCount: 0,
  conflictNames: [],
  unchangedCount: 1,
  conflictsKeepExisting: false,
  notes: [],
  ...extra,
});

/** The product run's backup (#6732): Settings carries two long notes. */
const PREVIEW = {
  createdAt: STAMP,
  appVersion: "0.1.0",
  encrypted: false,
  sections: [
    section("connections", "Connections"),
    section("settings", "Settings", {
      supportsMerge: false,
      notes: [
        "What may run on this computer stays as it is: experimental features, " +
          "JavaScript plugins, running local programs, the allowed programs and script " +
          "files, and confirmed workspace commands.",
        "Not restored: 2 confirmed workspace commands. You confirm each one again on " +
          "this computer before it runs.",
      ],
    }),
    // Empty in the backup: named in one line under the list (#7956).
    section("tunnels", "Tunnels", { itemCount: 0, unchangedCount: 0 }),
    section("macros", "Macros", { itemCount: 0, unchangedCount: 0 }),
  ],
  credentials: null,
  switchedOff: [],
};

async function openPreview(page: Page): Promise<void> {
  await page.addInitScript(
    (s) => {
      window.__VISUAL_SCENARIO__ = s;
    },
    {
      populated: true,
      openFile: { path: "/tmp/termihub-backup.json", text: "{}" },
      answers: {
        read_backup_header: {
          createdAt: STAMP,
          appVersion: "0.1.0",
          encrypted: false,
          needsPassphrase: false,
        },
        preview_backup_restore: PREVIEW,
      },
    }
  );
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate(() => {
    void window.__visual.store.getState().openSettingsTab({ category: "backup" as never });
  });
  await page.locator(id("backup-restore-btn")).click();
  await page.locator(id("backup-restore-choose-file")).click();
  await page.locator(id("backup-restore-preview")).click();
  await page.locator(id("backup-restore-section-settings")).waitFor();
}

for (const viewport of [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
]) {
  const size = `${viewport.width}x${viewport.height}`;

  test.describe(`restore row placement at ${size}`, () => {
    test.use({ viewport, timezoneId: "UTC", locale: "en-US" });

    test("the Merge/Replace select sits on its name's line, the notes below", async ({ page }) => {
      await openPreview(page);
      // Settings is replace-only and starts unticked (#5824): tick it.
      await page.locator(id("backup-restore-include-settings")).click();
      const row = page.locator(id("backup-restore-section-settings"));
      const select = row.locator(id("backup-restore-mode-settings"));
      await select.scrollIntoViewIfNeeded();
      const name = (await row.locator(".backup-restore__name").boundingBox())!;
      const sel = (await select.boundingBox())!;
      // The select's box spans the name's line.
      expect(sel.y).toBeLessThanOrEqual(name.y + name.height);
      expect(sel.y + sel.height).toBeGreaterThanOrEqual(name.y);
      const notes = row.locator(id("backup-restore-note-settings"));
      await expect(notes).toHaveCount(2);
      for (const note of await notes.all()) {
        const box = (await note.boundingBox())!;
        expect(box.y).toBeGreaterThanOrEqual(sel.y + sel.height);
      }
      // The empty kinds are named, and Replace is explained once (#7956).
      await expect(page.locator(id("backup-restore-empty-sections"))).toHaveText(
        "Empty in this backup: tunnels, macros."
      );
      await expect(row).not.toContainText("Replaces");
      await expect(page.getByText(/overwrites your current/)).toHaveCount(1);
      await page.screenshot({
        path: join(SCREENS, "restore-row-placement", `replace--${size}.png`),
      });
    });
  });
}
