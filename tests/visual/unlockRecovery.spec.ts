/**
 * #10129: the unlock dialog's other ways in. With biometric unlock turned on
 * it offers Touch ID first (the OS prompt opens on its own) and lands in the
 * master-password field when that prompt is cancelled (#8649). "Forgot master
 * password?" asks before it starts over, names the kept file, and its result
 * leads to setting up a new master password, where the kept passwords can be
 * restored later (#9017).
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts unlockRecovery --workers=1`.
 * The shots land in `test-results/screens/unlock-recovery/`, named
 * `<state>--<window>--<theme>.png`, with `index.json` beside them.
 */

import { expect, test, type Page } from "./visualTest";

import type { OsAuthInfo } from "../../app/src/types/credential";
import { boot, CAPTURE_THEMES, CAPTURE_WINDOWS, CaptureSet, id, store } from "./captureKit";
import { parkPointer } from "./parkPointer";
import type { VisualScenario } from "./harness/mockBackend";

const STATES = {
  "unlock-biometric": "Touch ID is asking: is it clear the password field is the other way in?",
  "unlock-biometric-cancelled":
    "I cancelled Touch ID: can I type the master password at once, or try Touch ID again?",
  "unlock-forgot-confirm":
    "I forgot the master password: what does starting over remove, and what is kept?",
  "unlock-forgot-done": "I started over: where did the old passwords go, and what is next?",
  "unlock-forgot-set-up":
    "Setting up again: where do I set the new master password, and get the old passwords back?",
} as const;

const CAPTURES = new CaptureSet("unlock-recovery", STATES);

const DIALOG = "[role=dialog]";
const BACKUP = "/home/visual/.config/termihub/credentials.enc.reset-20270102T091500Z";

const TOUCH_ID: OsAuthInfo = {
  exportReauth: { available: true, methodLabel: "Touch ID", reason: null },
  biometricUnlock: {
    supported: true,
    enabled: true,
    methodLabel: "Touch ID",
    reason: null,
    protection: null,
    osEnforcedAvailable: false,
  },
};

const LOCKED = { mode: "master_password", status: "locked" } as const;

/** Touch ID turned on; the OS prompt stays up until the spec says otherwise. */
const BIOMETRIC_WAITING: VisualScenario = {
  credentialStore: LOCKED,
  answers: { get_os_auth_info: TOUCH_ID },
  pending: ["unlock_credential_store_biometric"],
};

/** Touch ID turned on; the user cancels the OS prompt. */
const BIOMETRIC_CANCELLED: VisualScenario = {
  credentialStore: LOCKED,
  answers: { get_os_auth_info: TOUCH_ID },
  rejects: {
    unlock_credential_store_biometric: { kind: "cancelled", message: "Cancelled by the user" },
  },
};

/** A locked store whose reset keeps the old file, as the backend does (#7669). */
const FORGOT: VisualScenario = {
  credentialStore: LOCKED,
  answers: {
    reset_credential_store: { backupPath: BACKUP },
    list_credential_reset_backups: [
      { name: "credentials.enc.reset-20270102T091500Z", resetAt: "2027-01-02T09:15:00Z" },
    ],
  },
};

async function openUnlock(page: Page, scenario: VisualScenario, theme: string): Promise<void> {
  await boot(page, scenario, theme);
  await store(page, "setUnlockDialogOpen", true);
  await page.locator(DIALOG).waitFor();
}

test.beforeAll(() => CAPTURES.writeIndex());

for (const win of CAPTURE_WINDOWS) {
  for (const theme of CAPTURE_THEMES) {
    test.describe(`unlock recovery at ${win.width}x${win.height}, ${theme}`, () => {
      test.use({ viewport: win });

      test("Touch ID is offered first and waits for the OS prompt", async ({ page }) => {
        await openUnlock(page, BIOMETRIC_WAITING, theme);
        const biometric = page.locator(id("unlock-dialog-biometric"));
        await expect(biometric).toHaveText("Waiting for Touch ID…");
        await expect(page.locator(id("unlock-dialog-input"))).toBeVisible();
        await parkPointer(page);
        await CAPTURES.shoot(page, "unlock-biometric", win, theme, DIALOG);
      });

      test("a cancelled Touch ID prompt lands in the password field", async ({ page }) => {
        await openUnlock(page, BIOMETRIC_CANCELLED, theme);
        const biometric = page.locator(id("unlock-dialog-biometric"));
        await expect(biometric).toHaveText("Unlock with Touch ID");
        await expect(page.locator(id("unlock-dialog-input"))).toBeFocused();
        // Cancelling is a choice, not an error (#8649).
        await expect(page.locator(id("unlock-dialog-error"))).toHaveCount(0);
        await parkPointer(page);
        await CAPTURES.shoot(page, "unlock-biometric-cancelled", win, theme, DIALOG);
      });

      test("Forgot master password asks first and leads to setting up again", async ({ page }) => {
        await openUnlock(page, FORGOT, theme);
        await page.locator(id("unlock-dialog-forgot")).click();
        const confirm = page.locator(id("unlock-dialog-reset-confirm"));
        await expect(confirm).toContainText("credentials.enc.reset-…");
        await parkPointer(page);
        await CAPTURES.shoot(
          page,
          "unlock-forgot-confirm",
          win,
          theme,
          id("unlock-dialog-reset-confirm")
        );

        await page.getByRole("button", { name: "Remove all saved passwords" }).click();
        // The backend reports the store with no file after the reset.
        await page.evaluate(() =>
          window.__visual.emit("credential-store-status-changed", {
            mode: "master_password",
            status: "unavailable",
            storageChosen: true,
          })
        );
        await expect(page.locator(DIALOG)).toHaveCount(0);
        const setUp = page.locator(id("unlock-dialog-reset-set-up"));
        await expect(setUp).toBeVisible();
        await expect(page.locator("[data-sonner-toast]")).toContainText(BACKUP);
        await parkPointer(page);
        await CAPTURES.shoot(page, "unlock-forgot-done", win, theme, "[data-sonner-toast]");

        await setUp.click();
        const restore = page.locator(id("reset-backup-restore"));
        await restore.waitFor();
        await restore.scrollIntoViewIfNeeded();
        // Restoring waits for the new master password (#9017).
        await expect(page.locator(id("reset-backup-restore-blocked"))).toBeVisible();
        await parkPointer(page);
        await CAPTURES.shoot(
          page,
          "unlock-forgot-set-up",
          win,
          theme,
          ".settings-panel:not(.settings-panel--hidden)"
        );
      });
    });
  }
}
