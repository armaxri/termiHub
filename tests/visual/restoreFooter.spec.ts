/**
 * Backup & restore after the #8117 review, at the minimum window and the usual
 * one, in dark and light. The shots land in `test-results/screens/restore-footer/`,
 * with `index.json` beside them: what the user has to see or decide in each.
 *
 * - The restore preview's footer stays one row with a note at its left ("Credentials
 *   will not be restored."): Back and "Restore and restart" side by side, the note
 *   wrapping in the room they leave (the shared `ui-modal__foot-note`). Back takes
 *   Cancel's place past the file step, as in Back up (#8701).
 * - A toast raised while the dialog is open never covers the dialog's buttons (the
 *   shared toast layer keeps clear of an open dialog and its footer).
 * - A saved backup shows in place under "Back up…", with Reveal, and no toast lands
 *   over the page.
 *
 * jsdom has no layout, so the unit tests cannot see a wrapped footer or an overlap;
 * the boxes are asserted here, so a regression fails and not only in a screenshot.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";
import { parkPointer } from "./parkPointer";

// This spec shows a failure toast on purpose: it shows a failure toast beside an open dialog (#10070).
test.use({ failureToastInShots: true });

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const DIR = join(SCREENS, "restore-footer");
const WINDOWS = [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
];
const THEMES = ["dark", "light"];
const id = (testId: string) => `[data-testid="${testId}"]`;
const STAMP = "2026-12-07T12:00:00Z";
const DIALOG = '[role="dialog"]';
const FOOT = `${DIALOG} .ui-modal__foot`;

const STATES = {
  "storage-off":
    "Restoring while credential storage is off: the footer says 'Credentials will not be " +
    "restored.' at its left, and Back and 'Restore and restart' sit side by side on one row.",
  "toast-over-dialog":
    "A connect failed while the restore preview is open: the error toast keeps clear of the " +
    "dialog's Back and 'Restore and restart'.",
  saved:
    "A backup was just saved: the result, 'Backup saved to …', shows under Back up… with a " +
    "button to reveal the file, and no toast covers the page.",
} as const;
type State = keyof typeof STATES;

const SECTION = {
  status: "ok",
  message: null,
  schemaVersion: 1,
  supportedVersion: 1,
  conflictNames: [],
  conflictsKeepExisting: false,
  notes: [],
};
/** One new connection, so the section starts ticked and the restore restarts (#8701). */
const CONNECTIONS = {
  ...SECTION,
  id: "connections",
  label: "Connections",
  supportsMerge: true,
  itemCount: 2,
  currentCount: 1,
  newCount: 1,
  conflictCount: 0,
  unchangedCount: 1,
};
const SETTINGS = {
  ...SECTION,
  id: "settings",
  label: "Settings",
  supportsMerge: false,
  itemCount: 0,
  currentCount: 0,
  newCount: 0,
  conflictCount: 0,
  unchangedCount: 0,
};

/** A backup with credentials, read while credential storage is off (#8117, R-010). */
const RESTORE_ANSWERS = {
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
    sections: [CONNECTIONS, SETTINGS],
    credentials: {
      available: false,
      unavailableReason: "Passwords aren't saved.",
      preview: null,
    },
    switchedOff: [],
  },
};

const BACKUP_FILE = "/Users/me/Backups/termihub-backup-2026-12-07.json";
/** One section on this machine, exported and saved without a hitch. */
const EXPORT_ANSWERS = {
  list_backup_sections: [
    {
      id: "connections",
      label: "Connections",
      description: "Saved connections and folders",
      containsSecrets: false,
      requiresEncryption: false,
      present: true,
      itemCount: 3,
    },
  ],
  export_backup: { json: "{}", sections: ["connections"], credentialCount: null, warnings: [] },
  "plugin:dialog|save": BACKUP_FILE,
  save_backup_file: null,
};

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const intersects = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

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
  await page.evaluate(() => {
    void window.__visual.store.getState().openSettingsTab({ category: "backup" as never });
  });
  await page.locator(".settings-panel:not(.settings-panel--hidden)").waitFor();
}

async function openRestorePreview(page: Page): Promise<void> {
  await page.locator(id("backup-restore-btn")).click();
  await page.locator(id("backup-restore-choose-file")).click();
  await page.locator(id("backup-restore-preview")).click();
  await page.locator(id("backup-restore-credentials-skipped")).waitFor();
}

/** The open dialog's footer buttons, with their boxes. */
async function footerButtons(page: Page): Promise<{ text: string; box: Box }[]> {
  const buttons = page.locator(`${FOOT} button`);
  const out: { text: string; box: Box }[] = [];
  for (let i = 0; i < (await buttons.count()); i++) {
    const button = buttons.nth(i);
    out.push({ text: (await button.innerText()).trim(), box: (await button.boundingBox())! });
  }
  return out;
}

for (const viewport of WINDOWS) {
  for (const theme of THEMES) {
    test.describe(`restore footer ${viewport.width}x${viewport.height} ${theme}`, () => {
      test.use({ viewport, timezoneId: "UTC", locale: "en-US" });

      async function shot(page: Page, state: State): Promise<void> {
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
      }

      test("the restore footer stays one row beside its note", async ({ page }) => {
        await boot(page, theme, {
          openFile: { path: "/tmp/backup.json", text: "{}" },
          answers: RESTORE_ANSWERS,
        });
        await openRestorePreview(page);
        await shot(page, "storage-off");

        const buttons = await footerButtons(page);
        expect(buttons.map((b) => b.text)).toEqual(["Back", "Restore and restart"]);
        const [back, restore] = buttons;
        // One row: both buttons share a line, Restore to the right of Back.
        expect(Math.abs(back.box.y - restore.box.y)).toBeLessThanOrEqual(1);
        expect(restore.box.x).toBeGreaterThan(back.box.x + back.box.width);
        // The note sits at the left of that row, never above or below it.
        const note = (await page.locator(`${FOOT} .ui-modal__foot-note`).boundingBox())!;
        expect(note.x + note.width).toBeLessThanOrEqual(back.box.x);
        expect(note.y).toBeLessThan(back.box.y + back.box.height);
        expect(note.y + note.height).toBeGreaterThan(back.box.y);
        // Everything inside the dialog.
        const dialog = (await page.locator(DIALOG).boundingBox())!;
        expect(restore.box.x + restore.box.width).toBeLessThanOrEqual(dialog.x + dialog.width);
      });

      test("a toast keeps clear of the open dialog's buttons", async ({ page }) => {
        await boot(page, theme, {
          openFile: { path: "/tmp/backup.json", text: "{}" },
          answers: RESTORE_ANSWERS,
        });
        await openRestorePreview(page);
        await page.evaluate(async () => {
          const { toast } = await import("/app/src/components/ui/Toast/toast.ts");
          toast.error("Could not connect to “prod-db”", {
            description: "Connection refused by 10.0.4.12:22. Is the SSH server running?",
            duration: Infinity,
            testId: "visual-toast-error",
            action: { label: "Retry", onClick: () => {} },
          });
        });
        const toastEl = page.locator(id("visual-toast-error"));
        await toastEl.waitFor();
        // Let the enter motion and the keep-clear layout settle.
        await page.waitForTimeout(600);
        await shot(page, "toast-over-dialog");

        const toastBox = (await toastEl.boundingBox())!;
        for (const button of await footerButtons(page)) {
          expect(intersects(toastBox, button.box), `toast over ${button.text}`).toBe(false);
        }
      });

      test("a saved backup shows in place, not in a toast", async ({ page }) => {
        await boot(page, theme, { answers: EXPORT_ANSWERS });
        await page.locator(id("backup-export-btn")).click();
        await page.locator(id("backup-export-next")).click();
        await page.locator(id("backup-export-passphrase")).fill("correct horse battery staple 42");
        await page.locator(id("backup-export-confirm")).fill("correct horse battery staple 42");
        await page.locator(id("backup-export-submit")).click();
        await expect(page.locator(DIALOG)).toHaveCount(0);

        const status = page.locator(id("backup-saved-status"));
        await expect(status).toContainText("Backup saved to termihub-backup-2026-12-07.json");
        await expect(page.locator(id("backup-saved-reveal"))).toBeVisible();
        await page.waitForTimeout(600);
        await shot(page, "saved");
        await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
        // The line sits under Back up…, inside the window.
        const line = (await status.boundingBox())!;
        const backUp = (await page.locator(id("backup-export-btn")).boundingBox())!;
        expect(line.y).toBeGreaterThan(backUp.y);
        expect(line.x + line.width).toBeLessThanOrEqual(viewport.width);
      });
    });
  }
}
