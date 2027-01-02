/**
 * #10128: the master-password store locks itself after the auto-lock timeout,
 * and now says so. The status-bar chip reads "Passwords unlocked" / "Passwords
 * locked" with the key glyph the keychain chip uses, and a click opens its menu
 * (Lock now or Unlock…, the auto-lock timeout, Password settings…) instead of
 * locking. After an idle lock the menu and the unlock dialog name it: "Saved
 * passwords locked after 15 minutes without use."
 * After Forgot master password reset the store (#10167) there is no master
 * password yet: the chip says "Passwords not set up" with the attention mark,
 * and its menu offers only the setup.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts passwordsLockChip --workers=1`.
 * The shots land in `test-results/screens/passwords-lock-chip/`, named
 * `<state>--<window>--<theme>.png`, with `index.json` beside them.
 */

import { expect, test } from "./visualTest";

import {
  boot,
  CAPTURE_THEMES,
  CAPTURE_WINDOWS,
  CaptureSet,
  clickStatusItem,
  id,
  store,
} from "./captureKit";
import { parkPointer } from "./parkPointer";
import type { VisualScenario } from "./harness/mockBackend";

const STATES = {
  "unlocked-menu":
    "Saved passwords are unlocked: what does the chip mean, when do they lock, and how do I lock now?",
  "locked-idle-menu": "I came back from a break: why are my saved passwords locked?",
  "unlock-after-idle": "A connect asks for the master password again: why is it back?",
  "not-set-up-menu":
    "I reset my saved passwords: does the status bar still claim they are unlocked, and how do I set up a new master password?",
} as const;

const CAPTURES = new CaptureSet("passwords-lock-chip", STATES);

const UNLOCKED: VisualScenario = {
  credentialStore: { mode: "master_password", status: "unlocked" },
};
const LOCKED: VisualScenario = {
  credentialStore: { mode: "master_password", status: "locked" },
};

// After a reset (#10167): master-password mode with no store file yet.
const NOT_SET_UP: VisualScenario = {
  credentialStore: { mode: "master_password", status: "unavailable" },
};

const CHIP = "credential-store-indicator";
const MENU = id("credential-store-menu");

test.beforeAll(() => CAPTURES.writeIndex());

for (const win of CAPTURE_WINDOWS) {
  for (const theme of CAPTURE_THEMES) {
    test.describe(`passwords lock chip at ${win.width}x${win.height}, ${theme}`, () => {
      test.use({ viewport: win });

      test("an unlocked store's chip opens its menu", async ({ page }) => {
        await boot(page, UNLOCKED, theme);
        const chip = page.locator(id(CHIP));
        await expect(chip).toContainText("Passwords unlocked");
        await expect(chip.locator('[data-icon="key-round"]')).toHaveCount(1);
        await clickStatusItem(page, CHIP);
        await expect(page.locator(MENU)).toBeVisible();
        await expect(page.locator(id("credential-store-menu-lock"))).toHaveText("Lock now");
        await expect(page.locator(id("credential-store-menu-auto-lock"))).toHaveText(
          "Auto-lock: after 15 minutes without use"
        );
        // The click opened the menu and locked nothing.
        await expect(chip).toHaveAttribute("data-state", "unlocked");
        await parkPointer(page);
        await CAPTURES.shoot(page, "unlocked-menu", win, theme, MENU);
      });

      test("after an idle lock the menu says why", async ({ page }) => {
        await boot(page, LOCKED, theme);
        await store(page, "setCredentialLockReason", "idle");
        await expect(page.locator(id(CHIP))).toContainText("Passwords locked");
        await clickStatusItem(page, CHIP);
        await expect(page.locator(id("credential-store-menu-lock-reason"))).toHaveText(
          "Locked after 15 minutes without use"
        );
        await expect(page.locator(id("credential-store-menu-unlock"))).toHaveText("Unlock…");
        await parkPointer(page);
        await CAPTURES.shoot(page, "locked-idle-menu", win, theme, MENU);
      });

      test("after a reset the chip says passwords are not set up", async ({ page }) => {
        await boot(page, NOT_SET_UP, theme);
        const chip = page.locator(id(CHIP));
        await expect(chip).toContainText("Passwords not set up");
        await expect(chip).toHaveAttribute("data-state", "not-set-up");
        await expect(page.locator(id("credential-store-indicator-dot"))).toHaveCount(1);
        await clickStatusItem(page, CHIP);
        await expect(page.locator(id("credential-store-menu-set-up"))).toHaveText(
          "Set up master password…"
        );
        await expect(page.locator(id("credential-store-menu-lock"))).toHaveCount(0);
        await parkPointer(page);
        await CAPTURES.shoot(page, "not-set-up-menu", win, theme, MENU);
      });

      test("the unlock dialog after an idle lock says why it is back", async ({ page }) => {
        await boot(page, LOCKED, theme);
        await store(page, "setCredentialLockReason", "idle");
        await store(page, "setUnlockDialogOpen", true);
        const dialog = page.getByRole("dialog");
        await dialog.waitFor();
        await expect(page.locator(id("unlock-dialog-lock-reason"))).toHaveText(
          "Saved passwords locked after 15 minutes without use."
        );
        await expect(page.locator(id("unlock-dialog-description"))).toHaveText(
          "termiHub has saved passwords that are encrypted with your master password."
        );
        await parkPointer(page);
        await CAPTURES.shoot(page, "unlock-after-idle", win, theme, "[role=dialog]");
      });
    });
  }
}
