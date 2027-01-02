/**
 * The safety copy a restore saves first, and the notice after the restart that offers
 * to undo it (#6811), at the minimum window and the usual one, in dark and light. The
 * shots land in `test-results/screens/restore-safety/`, with `index.json` beside them:
 * what the user has to decide in each.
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
const DIR = join(SCREENS, "restore-safety");
const WINDOWS = [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
];
const THEMES = ["dark", "light"];
const id = (testId: string) => `[data-testid="${testId}"]`;
const STAMP = "2026-12-07T12:00:00Z";
const NOTICE = id("restore-safety-notice");
/** The one undo-restore confirm, asked by the notice and by Backup & restore (#8049). */
const UNDO_DIALOG = "undo-restore-dialog";
const UNDO_BUTTONS = ["Cancel", "Undo and restart"];

const STATES = {
  restored:
    "After the restart: the restore is done; can I go back, and until when? One sentence, Keep or Undo restore.",
  "delete-confirm":
    "Delete safety copy was chosen on Backup & restore: does it say that Undo restore is no longer possible?",
  "undo-confirm":
    "Undo restore was chosen on the notice: what exactly happens now? The same question as on Backup & restore.",
  undone: "After undoing: is my previous setup back?",
  "preview-replace": "Before restoring with Replace: is my current setup safe?",
  "preview-no-copy": "The safety copy is turned off: the restore cannot be undone.",
  kept: "Days later, the notice is closed: can I still undo that restore, and until when?",
  "kept-undo-confirm":
    "Undo that restore was chosen on Backup & restore: what happens now? The same question as on the notice.",
} as const;
type State = keyof typeof STATES;

const RECORD = {
  id: "6f1c9d2e-0000-4000-8000-000000006811",
  fileName: "termihub-before-restore-2026-12-07-120000-6f1c9d2e.json",
  createdAt: STAMP,
  source: "termihub-backup-old-laptop-2026-11-30.json",
  sections: ["Connections", "Settings", "Host keys"],
  credentials: true,
};
const restoreNotice = (kind: "restored" | "undone") => ({
  kind,
  record: RECORD,
  folder: "/Users/me/Library/Application Support/termiHub/restore-safety",
  path: `/Users/me/Library/Application Support/termiHub/restore-safety/${RECORD.fileName}`,
  expiresAt: "2027-01-06T12:00:00Z",
});
const SETTINGS_SECTION = {
  id: "settings",
  label: "Settings",
  status: "ok",
  message: null,
  schemaVersion: 1,
  supportedVersion: 1,
  supportsMerge: false,
  itemCount: 0,
  currentCount: 0,
  newCount: 0,
  conflictCount: 0,
  conflictNames: [],
  unchangedCount: 0,
  conflictsKeepExisting: false,
  notes: [],
};

test.beforeAll(() => {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(
    join(DIR, "index.json"),
    `${JSON.stringify(
      Object.entries(STATES).map(([name, situation]) => ({
        name,
        situation,
        screenshots: WINDOWS.flatMap((w) =>
          THEMES.map((theme) => `${name}--${w.width}x${w.height}--${theme}.png`)
        ),
      })),
      null,
      2
    )}\n`
  );
});

async function boot(page: Page, theme: string, scenario: VisualScenario): Promise<void> {
  await page.clock.setFixedTime("2026-12-07T18:00:00Z");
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
}

for (const viewport of WINDOWS) {
  for (const theme of THEMES) {
    test.describe(`restore safety ${viewport.width}x${viewport.height} ${theme}`, () => {
      test.use({ viewport, timezoneId: "UTC", locale: "en-US" });

      async function shot(page: Page, state: State, root: string): Promise<void> {
        await parkPointer(page);
        await page.evaluate(
          () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
            )
        );
        const path = join(DIR, `${state}--${viewport.width}x${viewport.height}--${theme}.png`);
        await page.screenshot({ path });
        await test.info().attach(state, { path, contentType: "image/png" });
        const issues = await page.evaluate(auditLayout, { root, styledClasses: STYLED_CLASSES });
        expect.soft(issues, state).toEqual([]);
        const box = (await page.locator(root).first().boundingBox())!;
        expect.soft(box.x, state).toBeGreaterThanOrEqual(0);
        expect.soft(box.x + box.width, state).toBeLessThanOrEqual(viewport.width);
        expect.soft(box.y + box.height, state).toBeLessThanOrEqual(viewport.height);
      }

      test("kept safety copy on Backup & restore, then delete it", async ({ page }) => {
        // Show and Delete safety copy live on Backup & restore, not on the notice (#8043).
        await boot(page, theme, {
          answers: { get_kept_restore_safety_copy: restoreNotice("restored") },
        });
        await page.evaluate(() => {
          void window.__visual.store.getState().openSettingsTab({ category: "backup" as never });
        });
        const row = page.locator(id("backup-kept-safety-copy"));
        await row.waitFor();
        await expect(page.locator(id("backup-kept-safety-copy-show"))).toBeVisible();
        await page.locator(id("backup-kept-safety-copy-delete")).click();
        const dialog = page.locator(id("backup-kept-delete-dialog"));
        await expect(dialog).toContainText("You can no longer undo this restore");
        await shot(page, "delete-confirm", id("backup-kept-delete-dialog"));
        await page.locator(id("backup-kept-delete-cancel")).click();
        await expect(dialog).toHaveCount(0);
        await expect(row).toBeVisible();
      });

      test("restored, then undo", async ({ page }) => {
        await boot(page, theme, {
          answers: { get_restore_safety_notice: restoreNotice("restored") },
        });
        await page.locator(NOTICE).waitFor();
        await expect(page.locator(id("restore-safety-message"))).toHaveText(
          "Restored connections, settings and host keys from " +
            "termihub-backup-old-laptop-2026-11-30.json. You can undo this until Jan 6, 2027."
        );
        await expect(page.locator(`${NOTICE} button`)).toHaveText(["Keep", "Undo restore"]);
        await shot(page, "restored", NOTICE);
        await page.locator(id("restore-safety-undo")).click();
        // The one shared undo-restore confirm, also asked on Backup & restore (#8049).
        const dialog = page.locator(id(UNDO_DIALOG));
        await expect(dialog).toContainText("Undo restore?");
        await expect(dialog).toContainText("restarts termiHub");
        await expect(dialog.locator(".ui-btn")).toHaveText(UNDO_BUTTONS);
        await shot(page, "undo-confirm", id(UNDO_DIALOG));
        await page.locator(id("undo-restore-cancel")).click();
        await expect(dialog).toHaveCount(0);
        await expect(page.locator(NOTICE)).toBeVisible();
      });

      test("kept safety copy on Backup & restore, then undo", async ({ page }) => {
        await boot(page, theme, {
          answers: { get_kept_restore_safety_copy: restoreNotice("restored") },
        });
        await page.evaluate(() => {
          void window.__visual.store.getState().openSettingsTab({ category: "backup" as never });
        });
        const row = page.locator(id("backup-kept-safety-copy"));
        await row.waitFor();
        await expect(row).toContainText("termihub-backup-old-laptop-2026-11-30.json");
        await expect(row).toContainText("kept until Jan 6, 2027");
        // The shared settings row (#8704): a label, the hint, then the actions, Delete as a link.
        await expect(row.locator(".settings-form__label")).toHaveText("Safety copy");
        await expect(row.locator(".settings-form__field-actions .ui-btn")).toHaveText([
          "Undo that restore…",
          "Show",
          "Delete…",
        ]);
        await expect(page.locator(id("backup-kept-safety-copy-delete"))).toHaveClass(
          /ui-btn--link/
        );
        await shot(page, "kept", id("backup-kept-safety-copy"));
        await page.locator(id("backup-kept-safety-copy-undo")).click();
        const dialog = page.locator(id(UNDO_DIALOG));
        await expect(dialog).toContainText("Undo restore?");
        await expect(dialog).toContainText("restarts termiHub");
        await expect(dialog.locator(".ui-btn")).toHaveText(UNDO_BUTTONS);
        await shot(page, "kept-undo-confirm", id(UNDO_DIALOG));
        await page.locator(id("undo-restore-cancel")).click();
        await expect(dialog).toHaveCount(0);
        await expect(row).toBeVisible();
      });

      test("undone", async ({ page }) => {
        await boot(page, theme, {
          answers: { get_restore_safety_notice: restoreNotice("undone") },
        });
        await page.locator(NOTICE).waitFor();
        await shot(page, "undone", NOTICE);
      });

      test("preview with Replace", async ({ page }) => {
        await boot(page, theme, {
          openFile: { path: "/tmp/backup.json", text: "{}" },
          answers: {
            read_backup_header: {
              createdAt: STAMP,
              appVersion: "0.1.0",
              encrypted: true,
              needsPassphrase: false,
            },
            preview_backup_restore: {
              createdAt: STAMP,
              appVersion: "0.1.0",
              encrypted: true,
              sections: [SETTINGS_SECTION],
              credentials: null,
              switchedOff: [],
            },
          },
        });
        await page.evaluate(() => {
          void window.__visual.store.getState().openSettingsTab({ category: "backup" as never });
        });
        await page.locator(".settings-panel:not(.settings-panel--hidden)").waitFor();
        await page.locator(id("backup-restore-btn")).click();
        await page.locator(id("backup-restore-choose-file")).click();
        await page.locator(id("backup-restore-preview")).click();
        await page.locator(id("backup-restore-include-settings")).click();
        await page.locator(id("backup-restore-replace-warning")).scrollIntoViewIfNeeded();
        await shot(page, "preview-replace", '[role="dialog"]');
        await page.locator(id("backup-restore-safety-copy")).click();
        await expect(page.locator(id("backup-restore-replace-warning"))).toContainText(
          "cannot be undone"
        );
        await shot(page, "preview-no-copy", '[role="dialog"]');
      });
    });
  }
}
